use super::*;
use crate::mituan::tests::pool;
use std::{fs, sync::Arc};
use AppType::*;

#[test]
fn isolated_sync() {
    let Ok(case) = std::env::var("MITUAN_SYNC_CASE") else {
        let cases="all direct route stack failures protection partial changed change-model restore extra defer legacy race private expired";
        for case in cases.split_whitespace() {
            let home = tempfile::tempdir().unwrap();
            let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
            cmd.args([
                "--exact",
                "mituan::first_login::sync_cards::tests::isolated_sync",
                "--nocapture",
            ])
            .current_dir(home.path())
            .env("MITUAN_SYNC_CASE", case)
            .env("HOME", home.path())
            .env("CFFIXED_USER_HOME", home.path())
            .env("CC_SWITCH_TEST_HOME", home.path())
            .env("XDG_CONFIG_HOME", home.path().join(".config"));
            for k in "QODERCN_CONFIG_DIR QODER_CONFIG_DIR MAVIS_DATA_DIR MINIMAX_DATA_DIR WORKBUDDY_CONFIG_DIR WORKBUDDY_AI_CONFIG_DIR KIMI_CODE_HOME DSH_HOME CODEX_HOME CLAUDE_CONFIG_DIR OPENCODE_CONFIG".split_whitespace() {cmd.env_remove(k);}
            let result = cmd.output().unwrap();
            assert!(
                result.status.success()
                    && String::from_utf8_lossy(&result.stdout).contains("ok. 1 passed"),
                "{case}: {}",
                String::from_utf8_lossy(&result.stderr)
            );
            println!("sync {case} ok");
        }
        return;
    };
    assert_eq!(
        crate::config::get_home_dir().canonicalize().unwrap(),
        std::env::current_dir().unwrap().canonicalize().unwrap()
    );
    let rt = tokio::runtime::Runtime::new().unwrap();
    let s = AppState::new(Arc::new(crate::Database::init().unwrap()));
    s.db.init_default_official_providers().unwrap();
    let dual = || vec![pool(true), pool(false)];
    let invoke = |installed: &[AppType], pools: Vec<PoolView>, key: &str| {
        let mut calls = Vec::new();
        let selected = targets(&s, |a| installed.contains(a), Run::Sync);
        let r = rt
            .block_on(load(&s, Run::Sync, selected, 4, pools, |id, _, _| {
                assert!(!calls.contains(&id));
                calls.push(id.clone());
                async move {
                    if key == "failed" && id == "17" {
                        return Err(mituan_account::ApiError::Network("secret-example".into()));
                    }
                    let mut p = pool(id == "17");
                    if key == "model" {
                        p.allowed_models.insert(0, "gpt-new".into());
                    }
                    Ok((
                        p,
                        Secret::new(format!(
                            "{}-{id}",
                            if key == "model" { "first" } else { key }
                        )),
                    ))
                }
            }))
            .unwrap();
        let mut v = json!({});
        r.attach(&mut v);
        assert!(!v.to_string().contains("sk-") && !v.to_string().contains("secret-example"));
        assert!(
            s.db.get_setting(USED).unwrap().is_none() && s.db.get_setting(SEEN).unwrap().is_none()
        );
        if matches!(case.as_str(), "partial" | "direct") {
            println!("response {case} {key} {v}");
        }
        (v["auto_setup"].take(), calls.len())
    };
    let id = |a: &AppType, g: bool| make_card(a, 4, &pool(g), &Secret::new("x")).unwrap().id;
    let row = |a: &AppType, g: bool| s.db.get_provider_by_id(&id(a, g), a).unwrap();
    let selection = |a: &AppType| current::provider_for(&s.db, a, Purpose::Direct).unwrap();
    let home = crate::config::get_home_dir();
    let qoder =
        crate::qoder_config::data_dir(crate::qoder_config::current_edition()).join("settings.json");
    match case.as_str() {
        "legacy" => {
            let apps = [Claude, Codex, OpenCode];
            invoke(&apps, dual(), "first");
            for a in &apps {
                if a != &OpenCode {
                    ProviderService::switch(&s, a.clone(), &id(a, true)).unwrap();
                }
                extended::release(&s, &id(a, true)).unwrap();
            }
            let mut p = pool(true);
            p.allowed_models.insert(0, "gpt-new".into());
            let (r, _) = invoke(&apps, vec![p], "model");
            assert_eq!(r["updated"].as_array().unwrap().len(), 3, "{r}");
        }
        "expired" => {
            let selected = targets(&s, |a| a == &Claude, Run::Sync);
            let error = rt
                .block_on(load(
                    &s,
                    Run::Sync,
                    selected,
                    4,
                    dual(),
                    |id, _, _| async move {
                        if id == "17" {
                            Ok((pool(true), Secret::new("placeholder")))
                        } else {
                            Err(mituan_account::ApiError::SessionChanged)
                        }
                    },
                ))
                .unwrap_err();
            assert_eq!(error, AccountError::SessionChanged);
            assert!(row(&Claude, true).is_none());
        }
        "private" => {
            invoke(&[Agy], dual(), "first");
            let profile =
                crate::agy_config::key_profile_dir(&id(&Agy, true)).join("config/config.json");
            assert!(profile.starts_with(&home));
            fs::create_dir_all(profile.parent().unwrap()).unwrap();
            fs::write(&profile, "{}").unwrap();
            let (r, _) = invoke(&[Agy], dual(), "next");
            assert!(r["skipped"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["code"] == "PRIVATE_PROFILE"));
            assert_eq!(fs::read_to_string(&profile).unwrap(), "{}");
        }
        "race" => {
            assert_eq!(
                rt.block_on(run_account(
                    &s,
                    &mut DesktopAuth::default(),
                    &Client::new("http://127.0.0.1", "http://127.0.0.1"),
                    "add",
                    json!({})
                )),
                Err(AccountError::InvalidRequest)
            );
            invoke(&[Claude], dual(), "first");
            let mut plan = Plan::prepare(&s, 4, &[Claude], &dual());
            ProviderService::switch(&s, Claude, &id(&Claude, true)).unwrap();
            for p in dual() {
                plan.supply(4, &p, &p, &Secret::new("changed"));
            }
            let r = plan.finish(&s);
            assert!(r.updated.is_empty());
            assert!(r.skipped.iter().any(|v| v["code"] == "MODE_UNSETTLED"));
            assert_eq!(
                card_key(&row(&Claude, true).unwrap().settings_config).unwrap(),
                "sk-first-17"
            );
        }
        "all" => {
            assert_eq!(invoke(&[], dual(), "empty").1, 0);
            let (r, n) = invoke(&CARD_TOOLS, dual(), "first");
            assert_eq!(n, 2);
            assert_eq!(r["updated"].as_array().unwrap().len(), 25, "{r}");
            assert_eq!(selection(&GrokBuild), None);
            assert!(!crate::grok_config::get_grok_config_path().exists());
            assert!(qoder.starts_with(&home));
            let doc: Value = serde_json::from_slice(&fs::read(&qoder).unwrap()).unwrap();
            assert!(doc.pointer("/model/name").is_none());
            let (r, n) = invoke(&CARD_TOOLS, dual(), "first");
            assert_eq!(n, 2);
            assert_eq!(r["updated"].as_array().unwrap().len(), 25, "{r}");
            for entry in r["updated"].as_array().unwrap() {
                assert_eq!(entry["status"], "unchanged", "{entry}")
            }
            assert_eq!(r["restart_tools"], json!([]));
            let (r, _) = invoke(&CARD_TOOLS, dual(), "next");
            assert_eq!(r["updated"].as_array().unwrap().len(), 25, "{r}");
            for a in CARD_TOOLS {
                assert_eq!(
                    card_key(&row(&a, true).unwrap().settings_config).as_deref(),
                    Some("sk-next-17"),
                    "{a:?}"
                );
            }
            rt.block_on(cleanup(&s, 4)).unwrap();
            for a in CARD_TOOLS {
                assert!(row(&a, true).is_none() && (a == Gemini || row(&a, false).is_none()));
            }
        }
        "direct" | "route" | "stack" => {
            let mut g = rt.block_on(s.db.get_global_proxy_config()).unwrap();
            g.listen_port = std::net::TcpListener::bind("127.0.0.1:0")
                .unwrap()
                .local_addr()
                .unwrap()
                .port();
            rt.block_on(s.db.update_global_proxy_config(g)).unwrap();
            let tools = [Claude, Codex];
            invoke(&tools, dual(), "first");
            for a in &tools {
                let live = id(a, true);
                ProviderService::switch(&s, a.clone(), &live).unwrap();
                if case != "direct" {
                    rt.block_on(controller::enter_with_route(
                        &s,
                        a,
                        case == "stack",
                        Some(&live),
                    ))
                    .unwrap();
                    if case == "stack" {
                        rt.block_on(controller::set_stack_member(&s, a, &id(a, false), true))
                            .unwrap();
                    }
                }
            }
            let (r, _) = invoke(&tools, dual(), "reissued");
            assert_eq!(r["updated"].as_array().unwrap().len(), 4, "{r}");
            assert_eq!(r["restart_tools"].as_array().unwrap().len(), 2);
            for a in &tools {
                assert_eq!(selection(a), Some(id(a, true)));
                assert_eq!(current::is_proxy(a), case != "direct");
                assert_eq!(
                    current::provider_for(&s.db, a, Purpose::InUse).unwrap(),
                    Some(id(a, true))
                );
                assert_eq!(
                    crate::mode::stack::is_member(a, &id(a, false)).unwrap(),
                    case == "stack"
                );
                let p = row(a, true).unwrap();
                assert_eq!(
                    card_key(&p.settings_config).as_deref(),
                    Some("sk-reissued-17")
                );
                if case == "direct" {
                    assert!(intact(a, &p))
                } else {
                    assert!(s.proxy_service.live_has_proxy_placeholder(a))
                }
            }
            rt.block_on(cleanup(&s, 4)).unwrap();
        }
        "extra" => {
            let tools = [Gemini, GrokBuild, Agy];
            for a in &tools {
                let mut mine = make_card(a, 4, &pool(true), &Secret::new("mine")).unwrap();
                mine.name = "mine".into();
                mine.id = "mine".into();
                save(&s, a.clone(), mine).unwrap();
                ProviderService::switch(&s, a.clone(), "mine").unwrap();
            }
            invoke(&tools, dual(), "first");
            for a in &tools {
                ProviderService::switch(&s, a.clone(), &id(a, true)).unwrap();
            }
            let (r, _) = invoke(&tools, dual(), "next");
            assert_eq!(r["restart_tools"].as_array().unwrap().len(), 3, "{r}");
            rt.block_on(cleanup(&s, 4)).unwrap();
            for a in &tools {
                assert_eq!(selection(a).as_deref(), Some("mine"));
            }
        }
        "defer" => {
            invoke(&[Claude], dual(), "first");
            ProviderService::switch(&s, Claude, &id(&Claude, true)).unwrap();
            let path = DeviceStore::for_device().state_path();
            fs::write(&path, "bad").unwrap();
            let (r, n) = invoke(&[Claude], dual(), "next");
            assert_eq!(n, 0);
            assert_eq!(fs::read_to_string(&path).unwrap(), "bad");
            assert!(r["skipped"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["code"] == "MODE_UNSETTLED"));
        }
        "change-model" | "restore" => {
            let tools = [Claude, Codex];
            invoke(&tools, dual(), "first");
            for a in &tools {
                ProviderService::switch(&s, a.clone(), &id(a, true)).unwrap();
            }
            if case == "restore" {
                s.db.conn.lock().unwrap().execute_batch("CREATE TRIGGER fail_second BEFORE INSERT ON settings WHEN NEW.key LIKE 'mituan.prepared.%-claude-gpt-17' AND NEW.value != (SELECT value FROM settings WHERE key=NEW.key) BEGIN SELECT RAISE(ABORT,'failed'); END;").unwrap();
                let (r, _) = invoke(&tools, dual(), "next");
                assert_eq!(r["updated"].as_array().unwrap().len(), 2, "{r}");
                for g in [true, false] {
                    assert!(card_key(&row(&Claude, g).unwrap().settings_config)
                        .unwrap()
                        .starts_with("sk-first-"))
                }
                assert!(intact(&Claude, &row(&Claude, true).unwrap()));
                assert!(intact(&Codex, &row(&Codex, true).unwrap()));
            } else {
                let mut p = pool(true);
                p.allowed_models.insert(0, "gpt-new".into());
                let (r, _) = invoke(&tools, vec![p], "model");
                assert_eq!(r["restart_tools"].as_array().unwrap().len(), 2, "{r}");
                for path in [
                    crate::config::get_claude_settings_path(),
                    crate::codex_config::get_codex_config_path(),
                ] {
                    assert!(fs::read_to_string(path).unwrap().contains("gpt-new"));
                }
            }
        }
        "failures" => {
            s.db.conn.lock().unwrap().execute_batch("CREATE TRIGGER reject_one BEFORE INSERT ON providers WHEN NEW.app_type IN ('claude','qoder') AND NEW.id LIKE '%-claude-27' BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
            let (r, n) = invoke(&[Claude, Qoder, Codex], dual(), "fail");
            assert_eq!(n, 2);
            assert_eq!(r["updated"].as_array().unwrap().len(), 2, "{r}");
            for a in [Claude, Qoder] {
                assert!(row(&a, true).is_none() && (a == Gemini || row(&a, false).is_none()));
            }
            assert!(!qoder.exists());
            assert!(row(&Codex, true).is_some());
        }
        "protection" => {
            let mut paused = pool(false);
            paused.status = "paused";
            paused.authorized = false;
            invoke(&[Claude], dual(), "first");
            let (r, n) = invoke(&[Claude], vec![paused], "new");
            assert_eq!(n, 0);
            for code in ["POOL_PAUSED", "POOL_MISSING"] {
                assert!(r["skipped"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|v| v["code"] == code))
            }
            assert_eq!(
                card_key(&row(&Claude, false).unwrap().settings_config).unwrap(),
                "sk-first-27"
            );
            let mut mine = row(&Claude, true).unwrap();
            mine.id = "mine".into();
            s.db.save_provider(&Claude, &mine).unwrap();
            let (r, n) = invoke(&[Claude], vec![pool(true)], "new");
            assert_eq!(n, 0);
            assert_eq!(r["conflicts"][0]["code"], "CARD_CONFLICT");
        }
        "partial" => {
            let (r, n) = invoke(&[Gemini, Claude, Qoder], dual(), "failed");
            assert_eq!(n, 2);
            assert!(r["skipped"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["cause"] == "NETWORK" && v["retryable"] == true));
            assert!(
                row(&Gemini, true).is_none()
                    && row(&Claude, false).is_some()
                    && row(&Qoder, false).is_some()
            );
        }
        "changed" => {
            invoke(&[Claude, Qoder], dual(), "first");
            ProviderService::switch(&s, Claude, &id(&Claude, true)).unwrap();
            for file in [&qoder, &crate::config::get_claude_settings_path()] {
                let text = fs::read_to_string(file).unwrap();
                assert!(text.contains("sk-first-17"));
                fs::write(file, text.replace("sk-first-17", "sk-member")).unwrap();
            }
            let (r, n) = invoke(&[Claude, Qoder], vec![pool(true)], "new");
            assert_eq!(n, 0);
            assert_eq!(r["conflicts"].as_array().unwrap().len(), 2);
            for file in [&qoder, &crate::config::get_claude_settings_path()] {
                assert!(fs::read_to_string(file).unwrap().contains("sk-member"));
            }
        }
        _ => unreachable!(),
    }
}

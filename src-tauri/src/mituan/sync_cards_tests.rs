use super::*;
use crate::mituan::tests::pool;
use std::{fs, sync::Arc};
use AppType::*;

#[test]
fn disabled_app_has_its_own_non_retryable_reason() {
    let state = AppState::new(Arc::new(crate::Database::memory().unwrap()));
    let _scope = crate::scope::enable_only_for_test(&[Kimi]);
    let result = Plan::prepare(&state, 4, &[Claude], &[pool(true)]);
    assert!(result.empty());
    let skipped = result.summary.skipped;
    assert_eq!(skipped.len(), CARD_TOOLS.len());
    for row in skipped {
        if row["app"] == "kimi" {
            assert_eq!(row["code"], "NOT_INSTALLED");
        } else {
            assert_eq!(row["code"], "APP_DISABLED");
            assert_eq!(row["reason"], DISABLED);
            assert_eq!(row["retryable"], false);
        }
    }
}

#[test]
fn isolated_sync() {
    let Ok(case) = std::env::var("MITUAN_SYNC_CASE") else {
        let cases="pick listed unlisted edit-key edit-url grok-other all direct route stack failures protection partial changed change-model restore extra defer legacy race private expired readback readback-key readback-model readback-edit-key readback-edit-url readback-edit-limit readback-grok-desktop";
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
    let choices = || {
        let mut p = pool(true);
        if case == "listed" {
            p.allowed_models.push("gpt-6.1-sol".into());
        }
        p
    };
    let run_cards = |run: Run, installed: &[AppType], pools: Vec<PoolView>, key: &str| {
        let mut calls = Vec::new();
        let selected = targets(&s, |a| installed.contains(a), run);
        let r = rt
            .block_on(load(&s, run, selected, 4, pools, |id, _, _| {
                assert!(!calls.contains(&id));
                calls.push(id.clone());
                async move {
                    if key == "failed" && id == "17" {
                        return Err(mituan_account::ApiError::Network("secret-example".into()));
                    }
                    let mut p = if id == "17" { choices() } else { pool(false) };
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
        assert!(if case.starts_with("readback") {
            s.db.get_setting(USED).unwrap().is_some() && s.db.get_setting(SEEN).unwrap().is_some()
        } else {
            s.db.get_setting(USED).unwrap().is_none() && s.db.get_setting(SEEN).unwrap().is_none()
        });
        if matches!(case.as_str(), "partial" | "direct" | "pick") {
            println!("response {case} {key} {v}");
        }
        (v["auto_setup"].take(), calls.len())
    };
    let invoke =
        |installed: &[AppType], pools, key: &str| run_cards(Run::Sync, installed, pools, key);
    let id = |a: &AppType, g: bool| make_card(a, 4, &pool(g), &Secret::new("x")).unwrap().id;
    let row = |a: &AppType, g: bool| s.db.get_provider_by_id(&id(a, g), a).unwrap();
    let selection = |a: &AppType| current::provider_for(&s.db, a, Purpose::Direct).unwrap();
    let home = crate::config::get_home_dir();
    let qoder =
        crate::qoder_config::data_dir(crate::qoder_config::current_edition()).join("settings.json");
    let seed_originals = |tools: &[AppType]| {
        for a in tools {
            let mut mine = make_card(a, 4, &pool(true), &Secret::new("mine")).unwrap();
            mine.name = "mine".into();
            mine.id = "mine".into();
            save(&s, a.clone(), mine).unwrap();
            ProviderService::switch(&s, a.clone(), "mine").unwrap();
        }
    };
    match case.as_str() {
        "pick" | "listed" | "unlisted" | "edit-key" | "edit-url" => {
            let tools = [Claude, Codex, Gemini, GrokBuild, Agy];
            seed_originals(&tools[2..]);
            let plan = || vec![choices()];
            invoke(&tools, plan(), "first");
            let paths = [
                crate::config::get_claude_settings_path(),
                crate::codex_config::get_codex_config_path(),
                crate::gemini_config::get_gemini_env_path(),
                crate::grok_config::get_grok_config_path(),
                crate::agy_config::gateway_config_path(),
            ];
            for a in &tools {
                ProviderService::switch(&s, a.clone(), &id(a, true)).unwrap();
            }
            let pick = "gpt-6.1-sol";
            let json_pick = |path, pointer: &str| {
                let mut value: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
                if pointer.is_empty() {
                    value["model"] = json!(pick);
                } else {
                    *value.pointer_mut(pointer).unwrap() = json!(pick);
                }
                fs::write(path, serde_json::to_vec(&value).unwrap()).unwrap();
            };
            json_pick(paths[0].clone(), "");
            json_pick(
                crate::gemini_config::get_gemini_settings_path(),
                "/model/name",
            );
            json_pick(paths[4].clone(), "/models/defaultModelId");
            for (file, field) in [(&paths[1], "model"), (&paths[3], "default")] {
                let mut doc = fs::read_to_string(file)
                    .unwrap()
                    .parse::<toml_edit::DocumentMut>()
                    .unwrap();
                if field == "model" {
                    doc[field] = toml_edit::value(pick);
                    doc["model_reasoning_effort"] = toml_edit::value("low");
                } else {
                    doc["models"][field] = toml_edit::value(pick);
                }
                fs::write(file, doc.to_string()).unwrap();
            }
            if case.starts_with("edit-") {
                let replace = if case == "edit-key" {
                    "sk-first-17"
                } else {
                    API
                };
                for file in &paths {
                    let raw = fs::read_to_string(file).unwrap();
                    assert!(raw.contains(replace));
                    fs::write(file, raw.replace(replace, "https://member.invalid")).unwrap();
                }
            }
            let snapshot = || {
                paths
                    .iter()
                    .map(|p| fs::read(p).unwrap())
                    .collect::<Vec<_>>()
            };
            let before = snapshot();
            if case == "listed" {
                let (report, _) = invoke(&tools, plan(), "first");
                assert_eq!(report["restart_tools"], json!([]));
                assert_eq!(report["conflicts"], json!([]));
                assert_eq!(snapshot(), before);
            }
            let key = if case == "unlisted" {
                "first"
            } else {
                "reissued"
            };
            let (report, calls) = invoke(&tools, plan(), key);
            if !case.starts_with("edit-") {
                assert_eq!(report["conflicts"], json!([]));
                assert_eq!(calls, 1);
                for (a, file) in tools.iter().zip(&paths) {
                    let p = row(a, true).unwrap();
                    assert_eq!(selection(a), Some(p.id.clone()));
                    assert!(intact(a, &p), "{a:?}");
                    let text = fs::read_to_string(file).unwrap();
                    assert!(
                        text.contains(&format!("sk-{key}-17"))
                            && (key == "first" || !text.contains("sk-first-17")),
                        "{a:?}"
                    );
                    assert!(report["restart_tools"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(a.as_str())));
                    let item = report["updated"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|v| v["app"] == a.as_str())
                        .unwrap();
                    assert_eq!(item["reason"], "模型已恢复为 gpt-6.3-astra", "{a:?}");
                    assert_eq!(item["model_restored"], true);
                }
                // Direct saves of the same third-party card keep the user’s effort, not the model.
                let doc = fs::read_to_string(&paths[1])
                    .unwrap()
                    .parse::<toml::Table>()
                    .unwrap();
                assert_eq!(doc["model"].as_str(), Some("gpt-6.3-astra"));
                assert_eq!(doc["model_reasoning_effort"].as_str(), Some("low"));
            } else {
                assert_eq!(calls, 0);
                assert_eq!(report["conflicts"].as_array().unwrap().len(), tools.len());
                assert!(report["conflicts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|v| v["code"] == "CARD_CONFLICT"
                        && v["reason"].as_str().unwrap().contains(
                            "在工具页切到自己的卡片，再到米团账号点「同步全部卡片」。同步成功后，请回到工具页切回米团卡片。"
                        )));
                assert_eq!(snapshot(), before);
            }
        }
        "readback-grok-desktop" => {
            use crate::grok_desktop_usage as usage;
            use crate::services::grokbuild_desktop_account as desktop;
            let byok = home.join(".grok/build-desktop/byok.json");
            fs::create_dir_all(byok.parent().unwrap()).unwrap();
            fs::write(&byok, "{}").unwrap();
            let hooks = home.join(".cursor/hooks.json");
            fs::create_dir_all(hooks.parent().unwrap()).unwrap();
            let upstream = json!({
                "command": "'/home/u/.cc-switch/hooks/cc-switch-grok-desktop-usage.sh'",
                "timeout": 3, "hooks": []
            });
            let original = json!({"version": 1, "hooks": {"stop": [upstream]}});
            fs::write(&hooks, original.to_string()).unwrap();
            let read = || serde_json::from_slice::<Value>(&fs::read(&hooks).unwrap()).unwrap();
            usage::reconcile_logged();
            let installed = read();
            let stop = installed["hooks"]["stop"].as_array().unwrap();
            assert_eq!(stop.len(), 2);
            assert_eq!(stop[0], upstream);
            let script = home
                .join(".mituan-switch/hooks/mituan-switch-grok-desktop-usage")
                .with_extension(if cfg!(windows) { "ps1" } else { "sh" });
            let contents = fs::read(&script).unwrap();
            assert!(stop[1]["command"]
                .as_str()
                .unwrap()
                .contains("mituan-switch-grok-desktop-usage"));
            let mut stale = installed.clone();
            stale["hooks"]["stop"][1]["timeout"] = json!(99);
            fs::write(&hooks, stale.to_string()).unwrap();
            fs::write(&script, "outdated").unwrap();
            usage::reconcile_logged();
            assert_eq!(read(), installed);
            assert_eq!(fs::read(&script).unwrap(), contents);

            let accounts = desktop::GrokBuildDesktopAccountManager::new(home.join(".mituan-switch"));
            assert!(begin_login(&s).unwrap());
            for (run, key) in [(Run::Login, "first"), (Run::Sync, "next")] {
                assert_eq!(run_cards(run, &[GrokBuild], dual(), key).1, 2);
                assert_eq!(selection(&GrokBuild), Some(id(&GrokBuild, true)));
                for g in [true, false] {
                    let card = row(&GrokBuild, g).unwrap();
                    assert!(card_key(&card.settings_config)
                        .unwrap()
                        .starts_with(&format!("sk-{key}-")));
                    assert!(json!(card.meta).get("grokDesktopSync").is_none());
                    assert!(!desktop::follows_card(&card));
                    assert!(desktop::sync_after_switch(&card, &accounts).is_none());
                    assert_eq!(fs::read_to_string(&byok).unwrap(), "{}");
                }
            }
            rt.block_on(cleanup(&s, 4)).unwrap();
            assert_eq!(read(), installed);
            let _off = crate::scope::disable_features_for_test(&[crate::scope::Feature::Usage]);
            usage::reconcile_logged();
            assert_eq!(read(), original);
            assert!(!script.exists());
        }
        "readback"
        | "readback-key"
        | "readback-model"
        | "readback-edit-key"
        | "readback-edit-url"
        | "readback-edit-limit" => {
            use crate::{dsh_config as dsh, zcode_config as zcode};
            use sha2::{Digest, Sha256};
            let tools = [Dsh, ZCode];
            assert!(begin_login(&s).unwrap());
            assert_eq!(run_cards(Run::Login, &tools, dual(), "first").1, 2);
            let read_back = || {
                ProviderService::list(&s, Dsh).unwrap();
                crate::services::provider::import_zcode_providers_from_live(&s).unwrap();
            };
            read_back();
            for a in &tools {
                for g in [true, false] {
                    let p = row(a, g).unwrap();
                    let model = &pool(g).allowed_models[0];
                    assert_eq!(p.settings_config["models"][model]["limit"], json!({}));
                }
            }
            let member_edit = case.starts_with("readback-edit-");
            if member_edit {
                for a in &tools {
                    let mut p = row(a, true).unwrap();
                    let cfg = &mut p.settings_config;
                    match case.as_str() {
                        "readback-edit-key" => cfg["options"]["apiKey"] = json!("sk-member"),
                        "readback-edit-url" => {
                            cfg["options"]["baseURL"] = json!("https://member.invalid/v1")
                        }
                        "readback-edit-limit" => {
                            cfg["models"]["gpt-6.3-astra"]["limit"]["context"] = json!(32768)
                        }
                        _ => unreachable!(),
                    }
                    if *a == Dsh {
                        dsh::set_provider(&p.id, p.settings_config).unwrap();
                    } else {
                        zcode::set_provider(&p.id, p.settings_config).unwrap();
                    }
                }
                read_back();
            }
            let snapshot = || {
                let files = dsh::target_paths()
                    .into_iter()
                    .chain([
                        dsh::credentials_path(),
                        zcode::get_zcode_provider_config_path(),
                    ])
                    .map(|f| {
                        assert!(f.starts_with(&home));
                        let state = f.exists().then(|| {
                            (
                                Sha256::digest(fs::read(&f).unwrap()),
                                fs::metadata(&f).unwrap().modified().unwrap(),
                            )
                        });
                        (f, state)
                    })
                    .collect::<Vec<_>>();
                let writes: i64 =
                    s.db.conn
                        .lock()
                        .unwrap()
                        .query_row("SELECT total_changes()", [], |r| r.get(0))
                        .unwrap();
                (files, writes)
            };
            let before = snapshot();
            let (pools, key) = match case.as_str() {
                "readback-key" => (dual(), "next"),
                "readback-model" => {
                    let mut p = pool(true);
                    p.allowed_models.insert(0, "gpt-new".into());
                    (vec![p], "model")
                }
                _ => (dual(), "first"),
            };
            let (report, _) = invoke(&tools, pools, key);
            println!("{case}: {}", report);
            let updated = report["updated"].as_array().unwrap();
            assert_eq!(
                updated.len(),
                if member_edit || key == "model" { 2 } else { 4 },
                "{report}"
            );
            assert_eq!(
                report["conflicts"].as_array().unwrap().len(),
                if member_edit { 2 } else { 0 }
            );
            assert!(report["conflicts"]
                .as_array()
                .unwrap()
                .iter()
                .all(|v| v["code"] == "CARD_CONFLICT" && v["plan_id"] == "17"));
            if matches!(key, "next" | "model") {
                assert_eq!(report["restart_tools"], json!(["dsh", "zcode"]));
                assert!(updated.iter().all(|v| v["status"] == "updated"));
                for a in &tools {
                    for g in [true, false] {
                        let p = row(a, g).unwrap();
                        let live = if *a == Dsh {
                            dsh::get_providers().unwrap()[&p.id].clone()
                        } else {
                            zcode::get_providers().unwrap()[&p.id].clone()
                        };
                        for cfg in [&live, &p.settings_config] {
                            let expected = format!(
                                "sk-{}-{}",
                                if key == "next" { "next" } else { "first" },
                                if g { 17 } else { 27 }
                            );
                            assert_eq!(contains_key(cfg), Some(expected.as_str()));
                            assert_eq!(cfg["models"].get("gpt-new").is_some(), key == "model" && g);
                            assert!(cfg["models"].get(&pool(g).allowed_models[0]).is_some());
                        }
                    }
                }
            } else {
                assert_eq!(report["restart_tools"], json!([]));
                assert!(updated
                    .iter()
                    .all(|v| v["code"] == "UP_TO_DATE" && v["restart_required"] == false));
                assert_eq!(snapshot(), before);
                println!("No change in database write count, file SHA-256 or mtime");
            }
        }
        "grok-other" => {
            let a = GrokBuild;
            let tools = std::slice::from_ref(&a);
            seed_originals(tools);
            invoke(tools, vec![pool(true)], "first");
            ProviderService::switch(&s, a.clone(), &id(&a, true)).unwrap();
            let path = crate::grok_config::get_grok_config_path();
            let mut doc = fs::read_to_string(&path)
                .unwrap()
                .parse::<toml_edit::DocumentMut>()
                .unwrap();
            doc["models"]["default"] = toml_edit::value("other");
            doc["model"]["other"] = toml_edit::Item::Table(toml_edit::Table::new());
            doc["model"]["other"]["base_url"] = toml_edit::value("https://member.invalid");
            doc["model"]["other"]["api_key"] = toml_edit::value("member");
            let before = doc.to_string();
            fs::write(&path, &before).unwrap();
            let (r, calls) = invoke(tools, vec![pool(true)], "reissued");
            assert_eq!(calls, 0);
            assert_eq!(r["conflicts"][0]["code"], "CARD_CONFLICT");
            assert_eq!(fs::read_to_string(&path).unwrap(), before);
        }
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
            seed_originals(&tools);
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

#[test]
fn readback_aliases_must_be_exact() {
    for app in [Dsh, ZCode] {
        let new = make_card(&app, 4, &pool(true), &Secret::new("first")).unwrap();
        let mut read = new.clone();
        let cfg = &mut read.settings_config;
        cfg["models"]["gpt-6.3-astra"]["limit"] = json!({});
        cfg["options"]["headers"] = json!({});
        if app == Dsh {
            cfg["baseURL"] = cfg["options"]["baseURL"].clone();
            cfg["displayName"] = cfg["name"].clone();
            cfg["models"]["gpt-6.3-astra"]["id"] = json!("gpt-6.3-astra");
        }
        assert!(additive::settings_match(&app, &read, &new));
        for (path, value) in [
            ("/options/headers", json!({"X-Test":"custom"})),
            ("/models/gpt-6.3-astra/limit", json!({"output":42})),
            ("/options/baseURL", json!("https://example.invalid")),
            ("/options/apiKey", json!("changed")),
            ("/kind", json!("other")),
            ("/models/gpt-6.3-astra/id", json!("other")),
            ("/displayName", json!("other")),
            ("/baseURL", json!("https://example.invalid")),
            ("/enabled", json!(false)),
        ] {
            let mut edited = read.clone();
            if let Some(v) = edited.settings_config.pointer_mut(path) {
                *v = value;
                assert!(
                    !additive::settings_match(&app, &edited, &new),
                    "{app} {path}"
                );
            }
        }
        read.settings_config["apiKeyEnv"] = json!("OTHER_REF");
        assert!(!additive::settings_match(&app, &read, &new));
    }
}

use super::*;
use crate::mituan::tests::pool;
use std::sync::Arc;

fn cards(app: &AppType) -> Vec<Provider> {
    let pools = [pool(false), pool(true)];
    ordered(app, &pools)
        .unwrap()
        .iter()
        .map(|p| make_card(app, 4, p, &Secret::new(format!("fixture-{}", p.pool_type))).unwrap())
        .collect()
}

#[test]
fn defaults_fallback_only_on_missing_entitlement() {
    for a in APPS {
        assert!(cards(&a)[0]
            .id
            .contains(if matches!(a, AppType::Mcode | AppType::WorkBuddy) {
                "-claude-"
            } else {
                "-gpt-"
            }));
        for g in [false, true] {
            let mut p = [pool(g), pool(!g)];
            p[0].authorized = false;
            assert_eq!(ordered(&a, &p).unwrap()[0].pool_type, p[1].pool_type);
            p[0].authorized = true;
            p[0].allowed_models.clear();
            assert!(ordered(&a, &p).is_err());
            assert!(ordered(&a, &[pool(g), pool(g)]).is_err());
        }
    }
}

#[test]
fn isolated_native_cards() {
    let Some(case) = std::env::var_os("MITUAN_NATIVE_CASE") else {
        for case in [
            "existing",
            "same_models",
            "fresh",
            "collision",
            "add_failure",
            "delete_failure",
            "external",
            "external_rules",
            "refresh",
            "foreign",
            "changed",
            "selection",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
            cmd.args([
                "mituan::additive::tests::isolated_native_cards",
                "--exact",
                "--nocapture",
            ])
            .env("MITUAN_NATIVE_CASE", case)
            .env("HOME", dir.path())
            .env("CC_SWITCH_TEST_HOME", dir.path())
            .env("XDG_CONFIG_HOME", dir.path().join(".config"))
            .current_dir(dir.path());
            for key in [
                "QODERCN_CONFIG_DIR",
                "QODER_CONFIG_DIR",
                "MAVIS_DATA_DIR",
                "MINIMAX_DATA_DIR",
            ] {
                cmd.env_remove(key);
            }
            let out = cmd.output().unwrap();
            assert!(
                out.status.success(),
                "{case}: {} {}",
                String::from_utf8_lossy(&out.stderr),
                String::from_utf8_lossy(&out.stdout)
            );
            println!("native {case} ok");
        }
        return;
    };
    let case = case.to_str().unwrap();
    let s = AppState::new(Arc::new(crate::Database::init().unwrap()));
    let rt = tokio::runtime::Runtime::new().unwrap();
    let mut changes = vec![];
    let mut original = vec![];
    for a in [AppType::Qoder, AppType::Mcode, AppType::ZCode] {
        let p = path(&a);
        assert!(p.starts_with(crate::config::get_home_dir()));
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        let member = match a {
            AppType::Qoder => {
                json!({"model":{"name":"local/mine","keep":true},"providers":{"local":{"models":[{"model":"mine"}]}}})
            }
            AppType::Mcode => {
                json!({"model":"local/mine","custom_provider":{"local":{"api":"openai-responses","models":{"mine":{}}}}})
            }
            _ => {
                json!({"config":{"providerOrder":["new-provider"],"defaultModel":"mine","providerConfigRules":{"providerRules":[{"providerId":"new-provider","config":{"personalModelIds":["mine"]}}]}}})
            }
        };
        let member = if case == "same_models" {
            let mut same_models = cards(&a)[0].clone();
            same_models.id = "local".into();
            same_models.name = "Member".into();
            same_models.settings_config =
                json!({"name":"Member","models":{"gpt-6.3-astra":{},"MiniMax-M4":{}}});
            s.db.save_provider(&a, &same_models).unwrap();
            match a {
                AppType::Qoder => {
                    json!({"model":{"name":"local/gpt-6.3-astra"},"providers":{"local":{"displayName":"Member","models":[{"model":"gpt-6.3-astra"},{"model":"MiniMax-M4"}]}}})
                }
                AppType::Mcode => {
                    json!({"defaultModel":"custom_provider:local/MiniMax-M4","provider":{"minimax":{"name":"MiniMax","models":{"MiniMax-M4":{}}}},"custom_provider":{"local":{"name":"Member","api":"openai-responses","models":{"gpt-6.3-astra":{},"MiniMax-M4":{}}}}})
                }
                _ => {
                    json!({"config":{"providerOrder":["local"],"defaultModelSelection":{"providerId":"local","modelId":"gpt-6.3-astra"},"modelConfigRules":{"providerModelRules":[],"manualProviderModelRules":[{"providerId":"local","modelId":"MiniMax-M4","config":{"keep":true}}]},"providerConfigRules":{"providerRules":[{"providerId":"local","providerName":"Member","config":{"personalModelIds":["gpt-6.3-astra","MiniMax-M4"]}}]}}})
                }
            }
        } else {
            member
        };
        if case != "fresh" {
            fs::write(&p, member.to_string()).unwrap();
        }
        original.push((a.clone(), contents(&p).unwrap(), member));
        let rows = cards(&a);
        if case == "foreign" {
            let member = Provider::with_id(rows[0].id.clone(), "member".into(), json!({}), None);
            s.db.save_provider(&a, &member).unwrap();
            assert!(Batch::preflight(&s, &a, &rows).is_err());
            rt.block_on(super::super::cleanup(&s, 4)).unwrap();
            assert!(s.db.provider_exists(&member.id, &a).unwrap());
            continue;
        }
        if case == "collision" {
            for (id, name, expected) in [
                (rows[0].id.to_uppercase(), "local".into(), &rows[0].id),
                ("local".into(), format!(" {} ", rows[1].name), &rows[1].name),
            ] {
                let conflict = match a {
                    AppType::Qoder => json!({"providers":{(id):{"displayName": name}}}),
                    AppType::Mcode => json!({"custom_provider":{(id):{"name": name}}}),
                    _ => {
                        json!({"config":{"providerConfigRules":{"providerRules":[{"providerId":id,"providerName":name,"config":{}}]}}})
                    }
                };
                fs::write(&p, conflict.to_string()).unwrap();
                let message = Batch::preflight(&s, &a, &rows).err().unwrap();
                assert!(message.contains(expected) && message.contains("请"));
            }
            fs::write(&p, json!({"selected":"local/gpt-6.3-astra","entry":{"name":rows[0].name}, "misc":rows[0].id}).to_string()).unwrap();
            assert!(Batch::preflight(&s, &a, &rows).is_ok());
            fs::write(&p, "{bad").unwrap();
            assert!(Batch::preflight(&s, &a, &rows).is_err());
            fs::write(&p, "{}").unwrap();
            s.db.save_provider(
                &a,
                &Provider::with_id("member".to_string(), rows[0].name.clone(), json!({}), None),
            )
            .unwrap();
            assert!(Batch::preflight(&s, &a, &rows).is_err());
            continue;
        }
        changes.push((Batch::preflight(&s, &a, &rows).unwrap(), rows));
    }
    if matches!(case, "collision" | "foreign") {
        return;
    }
    if case == "changed" {
        let file = path(&AppType::ZCode);
        fs::write(&file, "{}").unwrap();
        assert!(commit(&s, changes, false).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "{}");
        for (a, bytes, _) in original.iter().take(2) {
            assert_eq!(contents(&path(a)).unwrap(), *bytes);
            assert!(s.db.get_all_providers(a).unwrap().is_empty());
        }
        return;
    }
    if case == "add_failure" {
        s.db.conn.lock().unwrap().execute_batch("CREATE TRIGGER fail_second BEFORE INSERT ON providers WHEN NEW.app_type='mcode' BEGIN SELECT RAISE(ABORT, 'fixture'); END;").unwrap();
        assert!(commit(&s, changes, false).is_err());
        for (a, b, _) in original {
            assert_eq!(contents(&path(&a)).unwrap(), b);
            assert!(s.db.get_setting(&slot(&a)).unwrap().is_none());
            assert!(s.db.get_all_providers(&a).unwrap().is_empty());
        }
        return;
    }
    commit(&s, changes, false).unwrap();
    if case == "refresh" {
        for a in [AppType::Qoder, AppType::Mcode, AppType::ZCode] {
            for p in cards(&a) {
                manual(&s, &a, p).unwrap();
            }
        }
    }
    let mut snapshots = vec![];
    for a in [AppType::Qoder, AppType::Mcode, AppType::ZCode] {
        let bytes = contents(&path(&a)).unwrap();
        let doc = document(&a, bytes.as_deref()).unwrap();
        let native = nodes(&a, &doc).unwrap();
        for row in cards(&a) {
            let item = native[row.id.as_str()];
            let g = row.id.contains("-gpt-");
            let protocol = match a {
                AppType::Qoder => &item["protocol"],
                AppType::Mcode => &item["api"],
                _ => &item["config"]["api"]["type"],
            };
            assert_eq!(
                protocol,
                if g {
                    "openai-responses"
                } else if a == AppType::Qoder {
                    "anthropic"
                } else {
                    "anthropic-messages"
                }
            );
            let model = if g { "gpt-6.3-astra" } else { "MiniMax-M4" };
            assert!(match a {
                AppType::Qoder => item["models"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|m| m["model"] == model),
                AppType::Mcode => item["models"].get(model).is_some(),
                _ => item["config"]["personalModelIds"]
                    .as_array()
                    .unwrap()
                    .contains(&json!(model)),
            });
            assert!(s.db.provider_exists(&row.id, &a).unwrap());
        }
        assert!(!s
            .db
            .get_setting(&slot(&a))
            .unwrap()
            .unwrap()
            .contains("fixture"));
        if a == AppType::Qoder {
            assert_eq!(
                doc["model"]["name"],
                if case == "fresh" {
                    "mituan-device-4-qoder-gpt-17/gpt-6.3-astra"
                } else if case == "same_models" {
                    "local/gpt-6.3-astra"
                } else {
                    "local/mine"
                }
            );
        }
        if case == "same_models" {
            let member = &original.iter().find(|(app, _, _)| *app == a).unwrap().2;
            assert_eq!(doc["defaultModel"], member["defaultModel"]);
            assert_eq!(
                doc["config"]["defaultModelSelection"],
                member["config"]["defaultModelSelection"]
            );
            assert_eq!(native["local"], nodes(&a, member).unwrap()["local"]);
        }
        snapshots.push((a, bytes));
    }
    if case == "selection" {
        qoder_models::set_model(qoder::current_edition(), "auto").unwrap();
        original[0].2["model"]["name"] = json!("auto");
    }
    if case == "external" || case == "external_rules" {
        for (a, bytes) in &snapshots {
            let p = path(a);
            let row = cards(a)
                .into_iter()
                .find(|p| p.id.contains("-gpt-"))
                .unwrap();
            let raw = bytes.as_ref().unwrap();
            let edited = if case == "external" {
                String::from_utf8(raw.clone())
                    .unwrap()
                    .replace("sk-fixture-gpt", "member-replaced")
            } else if *a == AppType::ZCode {
                let mut doc = document(a, Some(raw)).unwrap();
                doc["config"]["modelConfigRules"]["manualProviderModelRules"] = json!([{"providerId":row.id,"modelId":"gpt-6.3-astra","config":{"context":1234}}]);
                doc.to_string()
            } else {
                continue;
            };
            assert_ne!(edited.as_bytes(), raw);
            fs::write(&p, &edited).unwrap();
            assert!(manual(&s, a, row).is_err());
            assert!(rt.block_on(super::super::cleanup(&s, 4)).is_err());
            assert_eq!(fs::read_to_string(&p).unwrap(), edited);
            fs::write(&p, raw).unwrap();
            for (other, original) in &snapshots {
                assert_eq!(&contents(&path(other)).unwrap(), original);
            }
        }
    }
    if case == "delete_failure" {
        s.db.conn.lock().unwrap().execute_batch("CREATE TRIGGER refuse BEFORE DELETE ON providers WHEN OLD.app_type='zcode' BEGIN SELECT RAISE(ABORT, 'fixture'); END;").unwrap();
        assert!(rt.block_on(super::super::cleanup(&s, 4)).is_err());
        for (a, b) in snapshots {
            assert_eq!(contents(&path(&a)).unwrap(), b);
            for row in cards(&a) {
                assert!(s.db.provider_exists(&row.id, &a).unwrap());
            }
        }
        s.db.conn
            .lock()
            .unwrap()
            .execute_batch("DROP TRIGGER refuse")
            .unwrap();
    }
    rt.block_on(super::super::cleanup(&s, 4)).unwrap();
    for (a, _, member) in original {
        let doc = document(&a, contents(&path(&a)).unwrap().as_deref()).unwrap();
        assert!(!doc.to_string().contains("mituan-device"));
        assert!(!doc.to_string().contains("fixture"));
        if case != "fresh" {
            for (key, val) in nodes(&a, &member).unwrap() {
                assert_eq!(nodes(&a, &doc).unwrap()[key], val);
            }
            assert_eq!(doc["model"], member["model"]);
            if case == "same_models" {
                assert!(s.db.provider_exists("local", &a).unwrap());
                assert_eq!(doc["defaultModel"], member["defaultModel"]);
                assert_eq!(doc["provider"], member["provider"]);
                assert_eq!(
                    doc["config"]["defaultModelSelection"],
                    member["config"]["defaultModelSelection"]
                );
                assert_eq!(
                    doc["config"]["modelConfigRules"],
                    member["config"]["modelConfigRules"]
                );
                assert_eq!(
                    doc["config"]["providerOrder"],
                    member["config"]["providerOrder"]
                );
            }
            assert_eq!(
                doc["config"]["defaultModel"],
                member["config"]["defaultModel"]
            );
        } else if a == AppType::Qoder {
            assert!(doc.get("model").is_none())
        }
        assert!(s.db.get_setting(&slot(&a)).unwrap().is_none());
        for row in cards(&a) {
            assert!(!s.db.provider_exists(&row.id, &a).unwrap());
        }
    }
}

#[test]
fn seven_tools_in_private_home() {
    if std::env::var_os("MITUAN_SEVEN_TEST").is_none() {
        let tmp = tempfile::tempdir().unwrap();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "mituan::additive::tests::seven_tools_in_private_home",
                "--nocapture",
            ])
            .current_dir(tmp.path())
            .env("MITUAN_SEVEN_TEST", "1")
            .env("HOME", tmp.path())
            .env("CC_SWITCH_TEST_HOME", tmp.path())
            .env("CFFIXED_USER_HOME", tmp.path())
            .env("XDG_CONFIG_HOME", tmp.path().join(".config"))
            .env_remove("WORKBUDDY_CONFIG_DIR")
            .env_remove("WORKBUDDY_AI_CONFIG_DIR")
            .env_remove("KIMI_CODE_HOME")
            .env_remove("DSH_HOME")
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let log = String::from_utf8_lossy(&result.stderr);
        assert!(log.contains(
            r#"[MITUAN] Kimi capability fallback protocol=openai-responses model="unknown-gpt""#
        ));
        assert!(log.contains(r#"[MITUAN] Kimi capability fallback protocol=anthropic-messages model="unknown-messages""#));
        assert!(!log.contains("do-not-log"));
        return;
    }
    // Only this test's child process installs a logger.
    struct FallbackLog;
    impl log::Log for FallbackLog {
        fn enabled(&self, _: &log::Metadata) -> bool {
            true
        }
        fn log(&self, record: &log::Record) {
            let message = record.args().to_string();
            if message.starts_with("[MITUAN] Kimi capability fallback") {
                eprintln!("{message}");
            }
        }
        fn flush(&self) {}
    }
    log::set_logger(&FallbackLog).unwrap();
    log::set_max_level(log::LevelFilter::Warn);
    let _ = config(
        &AppType::Kimi,
        true,
        "test",
        "do-not-log",
        &["unknown-gpt".into()],
        "card",
    );
    let _ = kimi_model(false, "card", "unknown-messages");
    use crate::{dsh_config as dsh, kimi_config as kimi, workbuddy_config as wb};
    use AppType::*;
    let home = crate::config::get_home_dir();
    assert_eq!(
        home.canonicalize().unwrap(),
        std::env::current_dir().unwrap().canonicalize().unwrap()
    );
    let s = AppState::new(Arc::new(crate::Database::init().unwrap()));
    let rt = tokio::runtime::Runtime::new().unwrap();
    let write = |p: PathBuf, v: &str| {
        assert!(p.starts_with(&home));
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, v).unwrap();
    };
    let local= "default_model = 'daily'\n[providers.mine]\ntype='anthropic'\napi_key='local-test'\n[models.daily]\nprovider='mine'\nmodel='MiniMax-M4'\nmax_context_size=4000\n";
    write(path(&Kimi), local);
    let my_wb = r#"{"models":[{"id":"mine","vendor":"other","apiKey":"local-test"}],"availableModels":["mine"],"selected":"mine"}"#;
    write(
        path(&WorkBuddy),
        r#"{"models":[{"id":"MiniMax-M4","vendor":"other"}]}"#,
    );
    assert!(Batch::preflight(&s, &WorkBuddy, &cards(&WorkBuddy))
        .err()
        .unwrap()
        .contains("MiniMax-M4"));
    assert_eq!(
        check_work_models(&s, 4, "27", &["mine".into(), "MiniMax-M4".into()]),
        Err(AccountError::WorkBuddyModelConflict { index: 1 })
    );
    write(path(&WorkBuddy), my_wb);
    let patch="- id: llm-pi-ai\n  config:\n    providers:\n      member:\n        displayName: Original\n        apiKeyEnv: LOCAL\n        models: []\n    defaultModel: original\n";
    for profile in ["desktop", "web", "acp", "headless"] {
        write(dsh::profile_path(profile), patch);
    }
    let creds = "version: 1\nrefs:\n  LOCAL: local-test\nrecords: {}\n";
    write(path(&Dsh), creds);
    let batch = || {
        [Kimi, WorkBuddy, Dsh]
            .into_iter()
            .map(|a| {
                let c = cards(&a);
                (Batch::preflight(&s, &a, &c).unwrap(), c)
            })
            .collect()
    };
    s.db.conn.lock().unwrap().execute_batch("CREATE TRIGGER late_failure BEFORE INSERT ON providers WHEN NEW.app_type='dsh' AND NEW.id LIKE '%-claude-27' BEGIN SELECT RAISE(ABORT, 'stop'); END;").unwrap();
    assert!(commit(&s, batch(), false).is_err());
    for f in dsh::target_paths() {
        assert_eq!(fs::read_to_string(f).unwrap(), patch)
    }
    for (app, data) in [(Dsh, creds), (WorkBuddy, my_wb), (Kimi, local)] {
        assert_eq!(fs::read_to_string(path(&app)).unwrap(), data);
        assert!(s.db.get_all_providers(&app).unwrap().is_empty());
        assert!(s.db.get_setting(&slot(&app)).unwrap().is_none());
    }
    s.db.conn
        .lock()
        .unwrap()
        .execute_batch("DROP TRIGGER late_failure")
        .unwrap();
    commit(&s, batch(), false).unwrap();
    let k = kimi::read(&path(&Kimi)).unwrap();
    let mapped = &k["models"][format!("{}/MiniMax-M4", cards(&Kimi)[1].id)];
    assert_eq!(mapped["adaptive_thinking"], true);
    assert!(mapped["capabilities"]
        .as_array()
        .unwrap()
        .contains(&json!("always_thinking")));
    assert_eq!(k["default_model"], "daily");
    for a in [Dsh, WorkBuddy, Kimi] {
        let rows = cards(&a);
        assert_eq!(s.db.get_all_providers(&a).unwrap().len(), 2);
        for card in &rows {
            assert!(s.db.provider_exists(&card.id, &a).unwrap());
            manual(&s, &a, card.clone()).unwrap();
        }
        let data = fs::read_to_string(path(&a)).unwrap();
        write(
            path(&a),
            &data.replace("sk-fixture-gpt", "sk-member-change"),
        );
        assert!(manual(
            &s,
            &a,
            rows.iter()
                .find(|c| c.id.contains("-gpt-"))
                .unwrap()
                .clone()
        )
        .is_err());
        assert!(cleanup(&s, 4).is_err());
        assert!(fs::read_to_string(path(&a))
            .unwrap()
            .contains("sk-member-change"));
        write(path(&a), &data);
    }
    for f in dsh::target_paths() {
        let text = fs::read_to_string(&f).unwrap();
        assert!(
            text.contains("defaultModel: original")
                && text.contains("mituan-device-4-dsh-gpt-17")
                && text.contains("mituan-device-4-dsh-claude-27")
        );
    }
    let kb = fs::read_to_string(path(&Kimi)).unwrap();
    let alias = "mituan-device-4-kimi-claude-27/MiniMax-M4";
    let mut doc = kb.parse::<toml_edit::DocumentMut>().unwrap();
    doc["default_model"] = toml_edit::value(alias);
    write(path(&Kimi), &doc.to_string());
    assert!(kimi::current_provider().unwrap().starts_with("mituan-"));
    assert!(wb::model_owners()
        .unwrap()
        .iter()
        .any(|x| x.id == "MiniMax-M4"));
    for app in extended::PASSIVE {
        let defaults = ordered(&app, &[pool(false), pool(true)])
            .unwrap()
            .into_iter()
            .map(|p| p.pool_type)
            .collect::<Vec<_>>();
        assert_eq!(
            defaults[0],
            if app == ClaudeDesktop {
                "claude"
            } else {
                "gpt"
            }
        );
        for g in [false, true] {
            let card = make_card(&app, 4, &pool(g), &Secret::new("fixture-ext"));
            if app == Gemini && !g {
                assert!(card.is_err());
                continue;
            }
            let row = card.unwrap();
            assert_eq!(
                card_key(&row.settings_config).as_deref(),
                Some("sk-fixture-ext")
            );
            if app == ClaudeDesktop {
                for r in crate::claude_desktop_config::DEFAULT_PROXY_ROUTES {
                    let mapped = crate::claude_desktop_config::map_proxy_request_model(
                        json!({"model":r.route_id}),
                        &row,
                    )
                    .unwrap();
                    assert_eq!(mapped["model"], pool(g).allowed_models[0]);
                }
            }
            if app == Agy {
                assert_eq!(row.settings_config["gateway"]["wireProtocol"], "openai")
            }
            if app == GrokBuild && !g {
                assert!(row.notes.as_deref().unwrap().contains("仅路由"));
            }
            let id = row.id.clone();
            save(&s, app.clone(), row).unwrap();
            assert!(!current::is_proxy(&app));
            assert!(!current::provider_for(&s.db, &app, Purpose::Direct)
                .unwrap()
                .is_some_and(|x| x == id));
            if app == ClaudeDesktop || (app == GrokBuild && !g) {
                assert!(ProviderService::switch(&s, app.clone(), &id).is_err());
            }
        }
    }
    let mut edited = cards(&Gemini).remove(0);
    let saved =
        s.db.get_provider_by_id(&edited.id, &Gemini)
            .unwrap()
            .unwrap();
    edited.name = "changed".into();
    s.db.save_provider(&Gemini, &edited).unwrap();
    assert!(rt.block_on(super::super::cleanup(&s, 4)).is_err());
    s.db.save_provider(&Gemini, &saved).unwrap();
    for app in [Gemini, Agy, GrokBuild] {
        let mut own = make_card(&app, 4, &pool(true), &Secret::new("own-key")).unwrap();
        own.name = "member".into();
        own.id = "own-card".into();
        save(&s, app.clone(), own).unwrap();
        ProviderService::switch(&s, app.clone(), "own-card").unwrap();
        let row = make_card(&app, 4, &pool(true), &Secret::new("fixture-ext")).unwrap();
        ProviderService::switch(&s, app.clone(), &row.id).unwrap();
        assert!(extended::matches_live(&app, &row).unwrap(), "{app:?}");
        let config = match app {
            Gemini => crate::gemini_config::get_gemini_env_path(),
            Agy => crate::agy_config::gateway_config_path(),
            _ => crate::grok_config::get_grok_config_path(),
        };
        let current = fs::read_to_string(&config).unwrap();
        let modified = current.replace("sk-fixture-ext", "edited-by-user");
        assert_ne!(current, modified);
        write(config.clone(), &modified);
        assert!(rt.block_on(super::super::cleanup(&s, 4)).is_err());
        assert_eq!(fs::read_to_string(&config).unwrap(), modified);
        write(config, &current);
    }
    let agy = cards(&Agy).remove(0);
    let profile = crate::agy_config::prepare_launch(
        &agy.id,
        &s.db
            .get_provider_by_id(&agy.id, &Agy)
            .unwrap()
            .unwrap()
            .settings_config,
    )
    .unwrap()
    .gemini_dir
    .unwrap()
    .join("config/config.json");
    let mut extra: Value = serde_json::from_slice(&fs::read(&profile).unwrap()).unwrap();
    extra["member"] = json!(true);
    write(profile.clone(), &extra.to_string());
    rt.block_on(super::super::cleanup(&s, 4)).unwrap();
    let cleared: Value = serde_json::from_slice(&fs::read(profile).unwrap()).unwrap();
    assert_eq!(cleared["member"], true);
    assert!(cleared.get("gateway").is_none() && cleared.get("models").is_none());
    for app in [Gemini, Agy, GrokBuild] {
        let live = ProviderService::read_live_settings(app).unwrap();
        assert_eq!(card_key(&live).as_deref(), Some("sk-own-key"));
    }
    assert_eq!(
        kimi::read(&path(&Kimi)).unwrap(),
        toml::from_str::<Value>(local).unwrap()
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(path(&WorkBuddy)).unwrap()).unwrap(),
        serde_json::from_str::<Value>(my_wb).unwrap()
    );
    assert_eq!(
        serde_yaml::from_slice::<Value>(&fs::read(path(&Dsh)).unwrap()).unwrap(),
        serde_yaml::from_str::<Value>(creds).unwrap()
    );
    for p in dsh::target_paths() {
        assert_eq!(
            dsh::entries(&fs::read_to_string(p).unwrap()).unwrap(),
            dsh::entries(patch).unwrap()
        );
    }
    for app in [Kimi, WorkBuddy, Dsh] {
        fs::remove_file(path(&app)).unwrap();
    }
    for f in dsh::target_paths() {
        fs::remove_file(f).unwrap();
    }
    commit(&s, batch(), false).unwrap();
    assert_eq!(
        kimi::current_provider().unwrap(),
        "mituan-device-4-kimi-gpt-17"
    );
    assert_eq!(
        check_work_models(&s, 4, "27", &["MiniMax-M4".into()]),
        Ok(())
    );
    assert!(check_work_models(&s, 4, "123", &["MiniMax-M4".into()]).is_err());
    cleanup(&s, 4).unwrap();
    assert!(kimi::read(&path(&Kimi))
        .unwrap()
        .get("default_model")
        .is_none());
    for app in CARD_TOOLS {
        assert!(!s
            .db
            .get_all_providers(&app)
            .unwrap()
            .keys()
            .any(|id| reserved(id)));
    }
}

#[test]
fn kimi_cards_use_protocol_scoped_capabilities() {
    let model = |gpt, name: &str| {
        let c = config(
            &AppType::Kimi,
            gpt,
            "test",
            "fixture",
            &[name.into()],
            "card",
        );
        c["models"][format!("card/{name}")].clone()
    };
    let m = model(false, "MiniMax-M4");
    let always = json!(["tool_use", "image_in", "thinking", "always_thinking"]);
    assert_eq!(m["capabilities"], always);
    assert_eq!(m["adaptive_thinking"], true);
    assert_eq!(m["default_effort"], "medium");
    assert_eq!(m["max_context_size"], 1_000_000);
    assert!(m.get("off_effort").is_none());
    let g = model(true, "gpt-6.3-astra");
    assert_eq!(g["capabilities"], always);
    assert!(g.get("adaptive_thinking").is_none());
    assert!(g.get("max_output_size").is_none());
    assert_eq!(g["max_context_size"], 272_000);
    let optional = model(true, "gpt-6-sol");
    assert_eq!(
        optional["capabilities"],
        json!(["tool_use", "image_in", "thinking"])
    );
    assert_eq!(optional["off_effort"], "none");
    for id in ["MiniMax-M2.7", "MiniMax-M2.5-highspeed"] {
        let older = model(false, id);
        assert_eq!(older["capabilities"], json!(["tool_use", "thinking"]));
        assert!(older.get("adaptive_thinking").is_none());
        assert!(older.get("off_effort").is_none());
    }
    // A known entry without reasoning stays authoritative. Cross-protocol ids are misses.
    assert_eq!(
        model(true, "gpt-4.1")["capabilities"],
        json!(["tool_use", "image_in"])
    );
    for (gpt, name) in [
        (true, "MiniMax-M4"),
        (false, "gpt-6.3-astra"),
        (true, "new-gpt"),
        (false, "new-messages"),
    ] {
        let unknown = model(gpt, name);
        assert_eq!(unknown["capabilities"], json!(["tool_use", "thinking"]));
        assert_eq!(unknown["max_context_size"], 131072);
        for field in [
            "adaptive_thinking",
            "off_effort",
            "default_effort",
            "max_output_size",
        ] {
            assert!(unknown.get(field).is_none());
        }
        assert_eq!(unknown["provider"], "card");
        assert_eq!(unknown["model"], name);
    }
}

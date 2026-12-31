use super::*;
use crate::Database;
use std::sync::Arc;

#[test]
fn tray_brands_all_nine_languages_including_brazilian_portuguese() {
    use crate::{settings::LANGUAGES, tray::TrayTexts};

    assert_eq!(LANGUAGES.len(), 9);
    assert!(LANGUAGES.contains(&"pt-BR"));
    for &lang in LANGUAGES {
        let text = TrayTexts::from_language(lang);
        for label in [
            text.show_main,
            text.quit,
            text.quit_stops_routing,
            text.problem_more,
            text.tooltip_problem,
        ] {
            assert!(label.contains("Mituan Switch"), "{lang}: {label}");
            assert!(!label.contains("CC Switch"), "{lang}: {label}");
        }
    }
    assert_eq!(
        gate::menu(&TrayTexts::from_language("pt-BR")),
        [("show_main", "Abrir Mituan Switch"), ("quit", "Sair")]
    );
}

#[test]
#[serial_test::serial]
fn damaged_database_restores_only_from_mituan_and_keeps_original_files() {
    use std::fs;

    let home = crate::test_support::TestHome::new();
    let dir = home.path().join(".mituan-switch");
    assert_eq!(crate::config::get_app_config_dir(), dir);
    let live = dir.join("cc-switch.db");
    let db = Database::init().unwrap();
    db.set_setting("mituan.announcements.last_notified_id", "17").unwrap();
    let good = db.backup_database_file().unwrap().unwrap();
    assert_eq!(good.parent().unwrap(), dir.join("backups"));
    db.checkpoint_wal().unwrap();
    drop(db);

    // A valid snapshot in the other application's directory is not ours.
    let other = home.path().join(".cc-switch/backups/other.db");
    fs::create_dir_all(other.parent().unwrap()).unwrap();
    fs::copy(&good, &other).unwrap();
    let bad = b"not a sqlite database";
    fs::write(&live, bad).unwrap();
    let error = Database::init().err().expect("damaged database");
    assert!(Database::is_damaged_file_error(&error.to_string()));
    let filename = good.file_name().unwrap().to_str().unwrap();
    fs::write(&good, bad).unwrap();
    assert!(Database::latest_usable_backup().is_none());
    assert!(Database::replace_damaged_db_with_backup(filename).is_err());
    assert_eq!(fs::read(&live).unwrap(), bad);

    fs::copy(&other, &good).unwrap();
    fs::write(dir.join("backups/damaged.db"), bad).unwrap();
    let chosen = Database::latest_usable_backup().unwrap();
    assert_eq!(chosen.filename, filename);
    fs::write(live.with_extension("db-wal"), b"old wal").unwrap();
    let kept = Database::replace_damaged_db_with_backup(&chosen.filename).unwrap();
    assert_eq!(kept.parent().unwrap(), dir);
    assert_ne!(kept, live);
    assert_eq!(fs::read(&kept).unwrap(), bad);
    assert_eq!(fs::read(kept.with_extension("db-wal")).unwrap(), b"old wal");
    assert_eq!(fs::read(other).unwrap(), fs::read(good).unwrap());
    let db = Database::init().unwrap();
    assert_eq!(
        db.get_setting("mituan.announcements.last_notified_id")
            .unwrap()
            .as_deref(),
        Some("17")
    );
}

#[test]
fn usage_export_names_and_workbook_identify_mituan() {
    use crate::services::usage_export::{export_usage_data, UsageExportSpec};
    use chrono::{Local, TimeZone};
    use std::io::Read;

    let now = Local.with_ymd_and_hms(2026, 12, 18, 12, 0, 0).unwrap();
    let mut xlsx = UsageExportSpec::new("xlsx", "filtered", None).unwrap();
    xlsx.filters.start_date = Some(now.timestamp());
    xlsx.filters.end_date = Some(now.timestamp());
    let csv = UsageExportSpec::new("csv", "all", None).unwrap();
    assert_eq!(
        xlsx.default_file_name(now),
        "Mituan-Switch-Usage-20261218-20261218.xlsx"
    );
    assert_eq!(
        csv.default_file_name(now),
        "Mituan-Switch-Request-Logs-All-20261218.csv"
    );

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(xlsx.default_file_name(now));
    export_usage_data(&Database::memory().unwrap(), &path, &xlsx).unwrap();
    let mut book = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
    let mut info = String::new();
    book.by_name("xl/worksheets/sheet6.xml")
        .unwrap()
        .read_to_string(&mut info)
        .unwrap();
    for (key, value) in [
        ("Application", "Mituan Switch"),
        ("Version", crate::panic_hook::APP_VERSION),
    ] {
        assert!(info.split("</row>").any(|row| {
            row.contains(&format!(">{key}</t>")) && row.contains(&format!(">{value}</t>"))
        }));
    }
    assert!(!info.contains("CC Switch"));
}

pub(super) fn pool(gpt: bool) -> PoolView {
    PoolView {
        plan_id: Some(if gpt { "17" } else { "27" }.into()),
        pool_type: if gpt { "gpt" } else { "claude" },
        title: "pool".into(),
        bundles: vec![],
        status: "active",
        reset_at: 0,
        total_quota: 10,
        used_quota: 2,
        remaining_quota: 8,
        remaining_percent: Some(80.),
        allowed_models: vec![if gpt { "gpt-6.3-astra" } else { "MiniMax-M4" }.into()],
        authorized: true,
    }
}
#[test]
fn cards_have_expected_shape() {
    for app in STANDARD
        .into_iter()
        .chain([AppType::Qoder, AppType::ZCode, AppType::Mcode])
    {
        for g in [false, true] {
            let p = make_card(&app, 7, &pool(g), &Secret::new("sk-only-a-test")).unwrap();
            assert_eq!(
                p.settings_config
                    .to_string()
                    .contains("x-openai-actor-authorization"),
                app == AppType::Codex
            );
            assert_eq!(contains_key(&p.settings_config), Some("sk-only-a-test"));
            assert!(p.id.starts_with("mituan-device-7-"));
            assert_eq!(
                p.icon.as_deref(),
                Some(if g { "openai" } else { "minimax" })
            );
            let mut other = pool(g);
            let display = if g { "GPT" } else { "MiniMax" };
            other.title = format!(" {display} ");
            let same = make_card(&app, 7, &other, &Secret::new("test")).unwrap();
            assert_eq!(same.name, format!("米团 · {display}"));
            assert!(same
                .notes
                .unwrap()
                .starts_with(&format!("{display} 池｜默认模型")));
            other.title = "套餐二".into();
            other.plan_id = Some("37".into());
            let other = make_card(&app, 7, &other, &Secret::new("test")).unwrap();
            assert!(other.name.contains("套餐二") && p.name.contains("pool"));
            assert_ne!(other.name, p.name);
            let fmt = if g && app != AppType::Claude {
                "openai_responses"
            } else {
                "anthropic"
            };
            assert_eq!(p.meta.as_ref().unwrap().api_format.as_deref(), Some(fmt));
            let notes = p.notes.as_deref().unwrap();
            assert!(notes.contains(if g { "GPT 池" } else { "MiniMax 池" }));
            assert!(notes.contains(&pool(g).allowed_models[0]));
            assert_eq!(notes.contains("直连"), g || app != AppType::Codex);
            assert_eq!(notes.contains("路由"), !app.spec().additive);
            assert_eq!(notes.contains("聚合"), !app.spec().additive);
            assert_ne!(
                p.id,
                make_card(&app, 8, &pool(g), &Secret::new("test"))
                    .unwrap()
                    .id
            );
            if app == AppType::Claude {
                assert!(p.meta.unwrap().stack_models.is_some());
                let env = &p.settings_config["env"];
                for name in [
                    "ANTHROPIC_MODEL",
                    "ANTHROPIC_DEFAULT_SONNET_MODEL",
                    "ANTHROPIC_DEFAULT_OPUS_MODEL",
                    "ANTHROPIC_DEFAULT_FABLE_MODEL",
                    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
                    "CLAUDE_CODE_SUBAGENT_MODEL",
                ] {
                    assert_eq!(env[name], pool(g).allowed_models[0], "{name}");
                }
            } else if app == AppType::Codex {
                let doc: toml::Table = p.settings_config["config"]
                    .as_str()
                    .unwrap()
                    .parse()
                    .unwrap();
                assert_eq!(
                    doc["model_providers"]["custom"]
                        .get("supports_websockets")
                        .and_then(|v| v.as_bool()),
                    g.then_some(true)
                );
                let headers = doc["model_providers"]["custom"]["http_headers"]
                    .as_table()
                    .unwrap();
                assert_eq!(headers.len(), 1);
                assert_eq!(
                    headers["x-openai-actor-authorization"].as_str(),
                    Some("mituan-switch")
                );
            }
        }
    }
    let mut denied = pool(true);
    denied.authorized = false;
    assert!(make_card(&AppType::Codex, 4, &denied, &Secret::new("test")).is_err());
    assert!(make_card(&AppType::Gemini, 4, &pool(false), &Secret::new("test")).is_err());
    assert!(upstream_dir(std::path::Path::new("/tmp/.cc-switch")));
}

#[test]
fn isolated_logout() {
    // Use a fresh process for each case so the upstream global settings cache cannot leak.
    let Some(case) = std::env::var_os("MITUAN_LOGOUT_CASE") else {
        for v in [
            "direct", "route", "stack", "fresh", "conflict", "legacy", "disabled",
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["mituan::tests::isolated_logout", "--exact", "--nocapture"])
                .env("MITUAN_LOGOUT_CASE", v)
                .env("CC_SWITCH_TEST_HOME", tmp.path())
                .env("HOME", tmp.path())
                .env("XDG_CONFIG_HOME", tmp.path().join(".config"))
                .current_dir(tmp.path())
                .output()
                .unwrap();
            assert!(
                child.status.success(),
                "{v}: {} {}",
                String::from_utf8_lossy(&child.stderr),
                String::from_utf8_lossy(&child.stdout)
            );
        }
        return;
    };
    assert_eq!(
        crate::config::get_home_dir().canonicalize().unwrap(),
        std::env::current_dir().unwrap().canonicalize().unwrap()
    );
    let case = case.to_str().unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    let s = AppState::new(Arc::new(Database::init().unwrap()));
    secure(&s).unwrap();
    s.db.init_default_official_providers().unwrap();
    let mut g = rt.block_on(s.db.get_global_proxy_config()).unwrap();
    g.listen_port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let proxy_port = g.listen_port;
    rt.block_on(s.db.update_global_proxy_config(g)).unwrap();
    let nonce = format!("sk-test-{}", uuid::Uuid::new_v4());
    let key = Secret::new(&nonce);
    let other = make_card(
        &AppType::Claude,
        41,
        &pool(true),
        &Secret::new("sk-other-account"),
    )
    .unwrap();
    let other_id = other.id.clone();
    save(&s, AppType::Claude, other).unwrap();
    // Ordinary rows for newly visible tools stay outside account cleanup.
    let unmanaged = Provider::with_id("local".into(), "Local".into(), json!({}), None);
    for app in TOOLS.iter().filter(|app| !CARD_TOOLS.contains(app)) {
        s.db.save_provider(app, &unmanaged).unwrap();
    }
    let prior = if case == "legacy" { "default" } else { "prior" };
    let mut legacy_configs = std::collections::HashMap::new();
    for app in STANDARD {
        if case != "fresh" && app != AppType::OpenCode {
            let mut orig = make_card(&app, 99, &pool(true), &Secret::new("sk-original")).unwrap();
            if app == AppType::Codex {
                // The member's original third-party endpoint has no Mituan marker.
                let mut doc = orig.settings_config["config"]
                    .as_str()
                    .unwrap()
                    .parse::<toml_edit::DocumentMut>()
                    .unwrap();
                doc["model_providers"]["custom"]
                    .as_table_mut()
                    .unwrap()
                    .remove("http_headers");
                orig.settings_config["config"] = json!(doc.to_string());
            }
            let mut orig = Provider::with_id(
                prior.into(),
                "My original".into(),
                orig.settings_config,
                None,
            );
            orig.notes = Some("keep".into());
            ProviderService::add_without_switching(&s, app.clone(), orig).unwrap();
            ProviderService::switch(&s, app.clone(), prior).unwrap();
            if case == "legacy" {
                legacy_configs.insert(
                    app.as_str().to_owned(),
                    s.db.get_provider_by_id(prior, &app)
                        .unwrap()
                        .unwrap()
                        .settings_config,
                );
            }
        }
        let first = make_card(&app, 4, &pool(true), &key).unwrap();
        let second = make_card(&app, 4, &pool(false), &key).unwrap();
        let id = first.id.clone();
        let mid = second.id.clone();
        let mut copy = first.clone();
        copy.id = "ordinary".into();
        if case == "fresh" {
            // Simulate refreshing a pre-icon card without changing its id.
            for card in [&first, &second] {
                let mut old = card.clone();
                old.icon = None;
                save(&s, app.clone(), old).unwrap();
                save(&s, app.clone(), card.clone()).unwrap();
                let updated = s.db.get_provider_by_id(&card.id, &app).unwrap().unwrap();
                assert_eq!(updated.icon, card.icon);
            }
        }
        save(&s, app.clone(), first).unwrap();
        assert!(check_manual(&s, &copy, None).is_err());
        save(&s, app.clone(), second).unwrap();
        if app == AppType::Codex {
            assert!(ProviderService::switch(&s, app.clone(), &mid).is_err());
        }
        ProviderService::switch(&s, app.clone(), &id).unwrap();
        if app != AppType::OpenCode && matches!(case, "route" | "stack") {
            rt.block_on(controller::enter_with_route(
                &s,
                &app,
                case == "stack",
                Some(&id),
            ))
            .unwrap();
            if case == "stack" {
                assert!(rt
                    .block_on(controller::set_stack_member(&s, &app, &mid, true))
                    .is_ok())
            }
            if app == AppType::Codex {
                let config =
                    std::fs::read_to_string(crate::codex_config::get_codex_config_path()).unwrap();
                let doc = config.parse::<toml::Table>().unwrap();
                let table = &doc["model_providers"]["custom"];
                let endpoint = url::Url::parse(table["base_url"].as_str().unwrap()).unwrap();
                assert_eq!(endpoint.port(), Some(proxy_port));
                assert_eq!(
                    table["http_headers"]["x-openai-actor-authorization"].as_str(),
                    Some("mituan-switch")
                );
            }
        }
    }
    if case == "disabled" {
        for app in STANDARD {
            assert!(crate::settings::set_app_managed(&app, false).unwrap());
            assert!(ProviderService::switch(&s, app, prior).is_err());
        }
    }
    if case == "conflict" {
        s.db.set_setting(&restore_slot(&AppType::Codex), "missing")
            .unwrap();
        assert_eq!(
            rt.block_on(cleanup(&s, 4)),
            Err(AccountError::OriginalNotFound)
        );
        assert!(s
            .db
            .get_all_providers(&AppType::Codex)
            .unwrap()
            .keys()
            .any(|k| k.starts_with(&tag(4))));
        return;
    }
    rt.block_on(cleanup(&s, 4)).unwrap();
    rt.block_on(cleanup(&s, 4)).unwrap();
    assert!(
        !std::fs::read_to_string(crate::codex_config::get_codex_config_path())
            .unwrap_or_default()
            .contains("x-openai-actor-authorization")
    );
    if case == "fresh" {
        assert!(!crate::config::get_claude_settings_path().exists());
    }
    for a in STANDARD {
        assert!(!s
            .db
            .get_all_providers(&a)
            .unwrap()
            .keys()
            .any(|id| id.starts_with(&tag(4))));
        if a != AppType::OpenCode && case != "fresh" {
            assert_eq!(
                current::provider_for(&s.db, &a, Purpose::Direct)
                    .unwrap()
                    .as_deref(),
                Some(prior)
            );
            if case == "legacy" {
                assert_eq!(
                    s.db.get_provider_by_id(prior, &a)
                        .unwrap()
                        .unwrap()
                        .settings_config,
                    legacy_configs[a.as_str()]
                );
            }
        }
    }
    assert!(s.db.provider_exists(&other_id, &AppType::Claude).unwrap());
    for app in TOOLS.iter().filter(|app| !CARD_TOOLS.contains(app)) {
        assert!(s.db.provider_exists(&unmanaged.id, app).unwrap());
    }
    for path in paths().unwrap().into_iter().chain(
        ["cc-switch.db", "cc-switch.db-wal"]
            .map(|file| crate::config::get_app_config_dir().join(file)),
    ) {
        if path.exists() {
            assert!(
                !std::fs::read(&path)
                    .unwrap()
                    .windows(nonce.len())
                    .any(|w| w == nonce.as_bytes()),
                "{path:?}"
            );
        }
    }
}

#[test]
#[serial_test::serial]
fn codex_file_login_roundtrip() {
    use crate::services::provider::codex_official_models as catalog;
    use std::fs;
    struct ResetEnv;
    impl Drop for ResetEnv {
        fn drop(&mut self) {
            catalog::reset_test_env();
        }
    }
    let _guard = ResetEnv;
    catalog::set_test_env(catalog::Env {
        codex_version: Box::new(|| None),
        fetch: Box::new(|_, _, _| panic!("must not contact catalog")),
        bundled: Box::new(|| Err(catalog::BundledSkip::NoCli)),
        keychain: Box::new(|| panic!("must not read keychain")),
        now: Box::new(|| 100),
    });
    for (preserve, import) in [(false, false), (true, false), (true, true)] {
        let _home = crate::test_support::TestHome::new();
        crate::settings::update_settings(crate::settings::AppSettings {
            preserve_codex_official_auth_on_switch: preserve,
            ..Default::default()
        })
        .unwrap();
        let s = AppState::new(Arc::new(Database::memory().unwrap()));
        let app = AppType::Codex;
        let login = json!({"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{"id_token":"fake","account_id":"fixture","access_token":"local-only","refresh_token":"fixture-refresh"},"last_refresh":"2026-09-01T00:00:00Z"});
        let auth = crate::codex_config::get_codex_auth_path();
        let config = crate::codex_config::get_codex_config_path();
        assert!(config.starts_with(_home.path()));
        fs::create_dir_all(auth.parent().unwrap()).unwrap();
        fs::write(&config, "cli_auth_credentials_store = 'file'\n").unwrap();
        fs::write(&auth, login.to_string()).unwrap();
        let official = if import {
            assert!(ProviderService::import_default_config(&s, app.clone()).unwrap());
            "default"
        } else {
            crate::database::CODEX_OFFICIAL_PROVIDER_ID
        };
        s.db.init_default_official_providers().unwrap();
        assert_eq!(s.db.get_all_providers(&app).unwrap().len(), 1);
        assert_eq!(
            fs::read_to_string(&config).unwrap(),
            "cli_auth_credentials_store = 'file'\n"
        );
        if !import {
            s.db.set_current_provider(&app, official).unwrap();
            crate::settings::set_current_provider(&app, Some(official)).unwrap();
        }
        let read = || {
            fs::read(&auth)
                .ok()
                .map(|v| serde_json::from_slice::<Value>(&v).unwrap())
        };
        let p = make_card(&app, 4, &pool(true), &Secret::new("sk-local-probe")).unwrap();
        let id = p.id.clone();
        save(&s, app.clone(), p).unwrap();
        ProviderService::switch(&s, app.clone(), &id).unwrap();
        let doc = fs::read_to_string(&config).unwrap();
        let live = read() == Some(login.clone());
        let stash = crate::live::engine::DeviceStore::for_device().file("codex-login-stash.json");
        let stashed = fs::read_to_string(stash)
            .unwrap_or_default()
            .contains("fixture-refresh");
        let key = doc.contains("sk-local-probe");
        let parsed = toml::from_str::<toml::Table>(&doc).unwrap();
        let provider = &parsed["model_providers"]["custom"];
        assert_eq!(provider["supports_websockets"].as_bool(), Some(true));
        assert_eq!(
            provider["http_headers"]["x-openai-actor-authorization"].as_str(),
            Some("mituan-switch")
        );
        let requires = provider
            .get("requires_openai_auth")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if import {
            tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(cleanup(&s, 4))
                .unwrap();
            assert_eq!(
                current::provider_for(&s.db, &app, Purpose::Direct)
                    .unwrap()
                    .as_deref(),
                Some(official)
            );
        } else {
            ProviderService::switch(&s, app.clone(), official).unwrap();
        }
        let restored = read() == Some(login.clone());
        let after = fs::read_to_string(&config).unwrap();
        let clean = !after.contains("sk-local-probe");
        assert!(!after.contains("x-openai-actor-authorization"));
        println!("preserve={preserve} live={live} stashed={stashed} routed_key={key} requires_openai_auth={requires} restored={restored} key_removed={clean}");
        assert_eq!(live, preserve);
        // A pre-existing imported row seeds LoginStash::seeded_from_rows even in preserve mode.
        assert_eq!(stashed, import || !preserve);
        assert_eq!(requires, preserve);
        assert!(restored && key && clean);
        if import {
            continue;
        } // Imported auth stays with the original, never copy it to a seed.
        assert!(!s
            .db
            .get_provider_by_id(official, &app)
            .unwrap()
            .unwrap()
            .settings_config
            .to_string()
            .contains("fixture-refresh"));
    }
}

#[test]
fn local_defaults_and_explicit_choices() {
    use crate::services::model_pricing::ModelsDevSyncConfig;
    use crate::settings::AppSettings;
    let db = Database::memory().unwrap();
    db.init_default_official_providers().unwrap();
    let mut seeded = vec![];
    for app in AppType::all() {
        for (id, row) in db.get_all_providers(&app).unwrap() {
            seeded.push((id, row.name));
        }
    }
    seeded.sort();
    assert_eq!(
        seeded,
        vec![
            ("claude-official".into(), "Claude Official".into()),
            ("codex-official".into(), "OpenAI Official".into())
        ]
    );
    assert_eq!(db.init_default_skill_repos().unwrap(), 1);
    let repos = db.get_skill_repos().unwrap();
    assert_eq!(repos.len(), 1);
    assert_eq!(
        format!("{}/{}", repos[0].owner, repos[0].name),
        "anthropics/skills"
    );
    assert!(repos[0].enabled);
    assert!(!ModelsDevSyncConfig::default().auto_sync_enabled);
    assert!(
        !serde_json::from_value::<ModelsDevSyncConfig>(json!({}))
            .unwrap()
            .auto_sync_enabled
    );
    assert!(
        serde_json::from_value::<ModelsDevSyncConfig>(json!({"autoSyncEnabled":true}))
            .unwrap()
            .auto_sync_enabled
    );
    let defaults = AppSettings::default();
    assert!(defaults.auto_update_enabled);
    assert!(
        serde_json::from_value::<AppSettings>(json!({}))
            .unwrap()
            .auto_update_enabled
    );
    assert!(
        !serde_json::from_value::<AppSettings>(json!({"autoUpdateEnabled": false}))
            .unwrap()
            .auto_update_enabled
    );
    assert!(defaults.preserve_codex_official_auth_on_switch);
    let mut saved = serde_json::to_value(defaults).unwrap();
    saved
        .as_object_mut()
        .unwrap()
        .remove("preserveCodexOfficialAuthOnSwitch");
    assert!(
        serde_json::from_value::<AppSettings>(saved.clone())
            .unwrap()
            .preserve_codex_official_auth_on_switch
    );
    saved["preserveCodexOfficialAuthOnSwitch"] = json!(false);
    assert!(
        !serde_json::from_value::<AppSettings>(saved)
            .unwrap()
            .preserve_codex_official_auth_on_switch
    );
}

#[test]
fn account_ipc_only_serializes_known_codes() {
    use mituan_account::ApiError;
    for (e, code) in [
        (ApiError::LoginRejected, "LOGIN_REJECTED"),
        (ApiError::VerificationRejected, "VERIFICATION_REJECTED"),
        (
            ApiError::Network("private: https://example.invalid/?session=secret".into()),
            "NETWORK",
        ),
        (ApiError::Rejected("账号已被禁用".into()), "REJECTED"),
        (
            ApiError::Incompatible {
                endpoint: "private".into(),
                field: "private".into(),
            },
            "PROTOCOL",
        ),
        (
            ApiError::TokenRetirementUnconfirmed,
            "TOKEN_RETIREMENT_UNCONFIRMED",
        ),
        (ApiError::SessionChanged, "SESSION_CHANGED"),
    ] {
        assert_eq!(json!(AccountError::from(e)), json!({"code":code}));
    }
    assert_eq!(
        json!(AccountError::WorkBuddyModelConflict { index: 1 }),
        json!({"code":"WORK_BUDDY_MODEL_CONFLICT","index":1})
    );
    assert_eq!(
        json!(AccountError::CardReadbackFailed),
        json!({"code":"CARD_READBACK_FAILED"})
    );
}

#[test]
fn display_and_device_card_scopes() {
    assert_eq!(
        TOOLS.each_ref().map(AppType::as_str),
        [
            "claude",
            "claude-desktop",
            "codex",
            "gemini",
            "grokbuild",
            "opencode",
            "mcode",
            "kimi",
            "dsh",
            "agy",
            "workbuddy",
            "zcode",
            "qoder",
        ]
    );
    assert_eq!(CARD_TOOLS, TOOLS);
    for app in AppType::all() {
        let visible = !matches!(
            app,
            AppType::OpenClaw
                | AppType::Hermes
                | AppType::Pi
                | AppType::Omp
                | AppType::Copilot
                | AppType::Codebuddy
                | AppType::StepCode
        );
        assert_eq!(supported(&app), visible);
        for g in [true, false] {
            let card = make_card(&app, 7, &pool(g), &Secret::new("fake-test"));
            assert_eq!(
                card.is_ok(),
                visible && (app != AppType::Gemini || g),
                "{app:?}"
            );
        }
        let url = format!("mituanswitch://v1/import?resource=provider&app={}&name=test&endpoint=https%3A%2F%2Fexample.invalid&apiKey=dummy&model=example", app.as_str());
        assert_eq!(
            crate::deeplink::parse_deeplink_url(&url).is_ok(),
            visible,
            "{app:?}"
        );
    }
    for (apps, accepted) in [
        ("gemini,grok,work-buddy,qoder", true),
        ("gemini,hermes", false),
        ("copilot", false),
    ] {
        let link =
            format!("mituanswitch://v1/import?resource=mcp&apps={apps}&name=test&config=e30");
        assert_eq!(
            crate::deeplink::parse_deeplink_url(&link).is_ok(),
            accepted,
            "{apps}"
        );
    }
}

#[test]
fn usage_scans_retained_sources_including_grok_desktop() {
    let names = crate::services::session_usage::enabled_usage_steps()
        .into_iter()
        .map(|(name, _)| name)
        .collect::<Vec<_>>();
    assert_eq!(
        names,
        [
            "Claude",
            "Codex",
            "Gemini",
            "OpenCode",
            "Grok Build",
            "Grok Build Desktop",
            "MCode",
            "Antigravity",
            "Kimi Code",
            "ZCode",
            "Qoder CLI",
            "WorkBuddy",
            "DeepSeek Harness",
        ]
    );
}

#[test]
fn qoder_import_uses_shared_inline_config_and_checks_the_final_target() {
    let url = "mituanswitch://v1/import?resource=provider&app=qoder&name=example&model=demo&config=eyJiYXNlVXJsIjoiaHR0cHM6Ly9leGFtcGxlLmludmFsaWQiLCJhcGlLZXkiOiJkdW1teSJ9";
    let request = crate::deeplink::parse_deeplink_url(url).unwrap();
    let mut merged = crate::commands::merge_deeplink_config(request).unwrap();
    assert_eq!(merged.endpoint.as_deref(), Some("https://example.invalid"));
    assert_eq!(merged.api_key.as_deref(), Some("dummy"));
    merged.app = Some("pi".into());
    assert!(crate::commands::merge_deeplink_config(merged).is_err());
}

#[test]
fn seven_tool_transports_and_aliases() {
    use AppType::*;
    for (app, formats) in [
        (ClaudeDesktop, ["anthropic", "anthropic"]),
        (Gemini, ["gemini_native", ""]),
        (Agy, ["openai_chat", "openai_chat"]),
        (GrokBuild, ["openai_responses", "anthropic"]),
        (Dsh, ["openai_responses", "anthropic"]),
        (Kimi, ["openai_responses", "anthropic"]),
        (WorkBuddy, ["openai_chat", "openai_chat"]),
    ] {
        for (g, format) in [true, false].into_iter().zip(formats) {
            let p = pool(g);
            let mut other = pool(!g);
            other.authorized = false;
            let sources = [pool(g), other];
            if format.is_empty() {
                assert!(additive::ordered(&app, &sources).is_err());
                continue;
            }
            assert_eq!(
                additive::ordered(&app, &sources).unwrap()[0].plan_id,
                p.plan_id
            );
            let row = make_card(&app, 4, &p, &Secret::new("fixture")).unwrap();
            assert!(!row
                .settings_config
                .to_string()
                .contains("x-openai-actor-authorization"));
            assert_eq!(
                row.meta.as_ref().unwrap().api_format.as_deref(),
                Some(format)
            );
            let data = &row.settings_config;
            match app {
                ClaudeDesktop => {
                    let menu = crate::mode::stack::desktop_models("sample", &row);
                    assert_eq!(menu.len(), 1);
                    assert_eq!(menu[0].upstream, p.allowed_models[0]);
                    assert!(row.notes.unwrap().contains("仅路由或聚合"));
                }
                Gemini => assert_eq!(data["env"]["GEMINI_MODEL"], p.allowed_models[0]),
                Agy => assert_eq!(data["gateway"]["defaultModel"], p.allowed_models[0]),
                GrokBuild => assert_eq!(
                    crate::grok_config::extract_model_config(data["config"].as_str().unwrap())
                        .unwrap()
                        .api_backend,
                    "responses"
                ),
                Dsh => assert_eq!(
                    data["api"],
                    if g {
                        "openai-responses"
                    } else {
                        "anthropic-messages"
                    }
                ),
                Kimi => assert_eq!(data["provider"]["type"], format),
                WorkBuddy => assert_eq!(data["url"], format!("{API}/v1/chat/completions")),
                _ => unreachable!(),
            }
        }
    }
}

#[test]
fn radar_pool_lookup_can_omit_args_without_defaulting_other_actions() {
    assert_eq!(account_args("pools", None), Ok(json!({})));
    assert_eq!(account_args("announcements", None), Ok(json!({})));
    let args = json!({"section":"curve", "model":"test"});
    assert_eq!(account_args("radar", Some(args.clone())), Ok(args));
    for action in ["radar", "logout", "sync_cards", "apply_defaults", "login"] {
        assert_eq!(
            account_args(action, None),
            Err(AccountError::InvalidRequest)
        );
    }
}

#[tokio::test]
async fn queries_share_one_http_client_without_taking_the_mutation_lock() {
    let a = super::Account::default();
    let _write = a.0.lock().await;
    let _radar = a.read().await;
    let _bill = a.4.try_read().unwrap();
    assert!(a.4.try_write().is_err());
    assert!(std::ptr::eq(a.client(), a.client()));
}

// Keep the upstream fixtures intact. The same subset is checked in toolPolicy.test.ts.
#[test]
fn retained_tool_constants_match_shared_fixtures() {
    let constants: Value =
        serde_json::from_str(include_str!("../../../tests/config/backendConstants.json")).unwrap();
    let specs: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/config/appSpecs.json")).unwrap();
    assert_eq!(
        json!(crate::scope::Feature::ALL.map(crate::scope::Feature::as_str)),
        constants["features"]
    );
    assert_eq!(crate::tray::TRAY_APPS.as_slice(), &TOOLS);
    for app in TOOLS {
        let id = app.as_str();
        let spec = specs.iter().find(|s| s["id"] == id).unwrap();
        assert_eq!(json!(app.spec()), *spec);
        assert_eq!(
            json!(crate::services::profile::ProfileScope::for_app(&app).map(|s| s.as_str())),
            constants["profileScopeByApp"][id]
        );
        for row in constants["providerNeedsRouting"].as_array().unwrap() {
            let provider: Provider = serde_json::from_value(row["provider"].clone()).unwrap();
            assert_eq!(
                json!(crate::tray::provider_needs_routing(&app, &provider)),
                row["needsRouting"][id]
            );
        }
    }
    for row in constants["appOrder"].as_array().unwrap() {
        let saved: Vec<String> = serde_json::from_value(row["saved"].clone()).unwrap();
        let ordered: Vec<_> = AppType::ordered(Some(&saved))
            .into_iter()
            .filter(supported)
            .map(|a| a.as_str().to_owned())
            .collect();
        let expected: Vec<_> = row["ordered"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|id| TOOLS.iter().any(|a| a.as_str() == id.as_str().unwrap()))
            .collect();
        assert_eq!(json!(ordered), json!(expected));
        assert_eq!(ordered.len(), TOOLS.len());
    }
    for (url, flag) in constants["peakPricingByUrl"].as_object().unwrap() {
        assert_eq!(
            json!(crate::proxy::usage::peak_pricing::on_by_default(url)),
            *flag
        );
    }
}

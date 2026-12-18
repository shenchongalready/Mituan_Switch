use super::*;
use crate::Database;
use std::sync::Arc;

fn pool(gpt: bool) -> PoolView {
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
    for app in TOOLS {
        for g in [false, true] {
            let p = make_card(&app, 7, &pool(g), &Secret::new("sk-only-a-test")).unwrap();
            assert_eq!(contains_key(&p.settings_config), Some("sk-only-a-test"));
            assert!(p.id.starts_with("mituan-device-7-"));
            assert_ne!(
                p.id,
                make_card(&app, 8, &pool(g), &Secret::new("test"))
                    .unwrap()
                    .id
            );
            if app == AppType::Claude {
                assert!(p.meta.unwrap().stack_models.is_some());
            }
        }
    }
    let mut denied = pool(true);
    denied.authorized = false;
    assert!(make_card(&AppType::Codex, 4, &denied, &Secret::new("test")).is_err());
    assert!(make_card(&AppType::Gemini, 4, &pool(true), &Secret::new("test")).is_err());
    assert!(upstream_dir(std::path::Path::new("/tmp/.cc-switch")));
}

#[test]
fn isolated_logout() {
    // Use a fresh process for each case so the upstream global settings cache cannot leak.
    let Some(case) = std::env::var_os("MITUAN_LOGOUT_CASE") else {
        for v in ["direct", "route", "stack", "fresh", "conflict"] {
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
        std::env::current_dir().unwrap()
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
    for app in TOOLS {
        if case != "fresh" && app != AppType::OpenCode {
            let orig = make_card(&app, 99, &pool(true), &Secret::new("sk-original")).unwrap();
            let mut orig = Provider::with_id(
                "prior".into(),
                "My original".into(),
                orig.settings_config,
                None,
            );
            orig.notes = Some("keep".into());
            ProviderService::add_without_switching(&s, app.clone(), orig).unwrap();
            ProviderService::switch(&s, app.clone(), "prior").unwrap();
        }
        let first = make_card(&app, 4, &pool(true), &key).unwrap();
        let second = make_card(&app, 4, &pool(false), &key).unwrap();
        let id = first.id.clone();
        let mid = second.id.clone();
        let mut copy = first.clone();
        copy.id = "ordinary".into();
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
        }
    }
    if case == "conflict" {
        s.db.set_setting(&restore_slot(&AppType::Codex), "missing")
            .unwrap();
        assert!(rt.block_on(cleanup(&s, 4)).is_err());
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
    for a in TOOLS {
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
                Some("prior")
            )
        }
    }
    assert!(s.db.provider_exists(&other_id, &AppType::Claude).unwrap());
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

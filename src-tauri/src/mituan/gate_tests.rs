use super::*;
use crate::mituan::{cleanup, make_card, save, tests::pool, Secret};
use crate::{AppState, AppType, Database, ProviderService};
use serde_json::json;
use std::sync::Arc;
use tauri::{ipc::CallbackFn, test, webview::InvokeRequest};

#[test]
fn locked_ipc_rejects_main_and_panel_before_dispatch() {
    let app = test::mock_builder()
        .invoke_handler(guard(|invoke| {
            invoke.resolver.resolve(true);
            true
        }))
        .build(test::mock_context(test::noop_assets()))
        .unwrap();
    let window = |name| {
        tauri::WebviewWindowBuilder::new(&app, name, Default::default())
            .build()
            .unwrap()
    };
    let main = window("main");
    let panel = window("tray-panel");
    let send = |win: &tauri::WebviewWindow<test::MockRuntime>, cmd: &str, body| {
        test::get_ipc_response(
            win,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(),
                body: InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: test::INVOKE_KEY.into(),
            },
        )
        .map(|_| ())
    };
    let denied = Err(json!({"code":"UNAUTHORIZED"}));
    for cmd in [
        "switch_provider",
        "get_providers",
        "add_provider",
        "delete_provider",
        "set_proxy_route",
        "set_proxy_stack_member",
        "set_proxy_takeover_for_app",
        "stop_proxy_server",
        "stop_proxy_with_restore",
        "save_settings",
        "import_from_deeplink_unified",
        "peek_pending_deeplink",
        "merge_deeplink_config",
        "get_desktop_app_status",
        "restart_desktop_app",
        "a_future_upstream_command",
    ] {
        assert_eq!(send(&main, cmd, json!({})), denied, "{cmd}");
    }
    for action in [
        "pools",
        "usage",
        "radar",
        "announcements",
        "add",
        "sync_cards",
        "apply_defaults",
        "invalid",
    ] {
        assert_eq!(
            send(&main, "mituan_account", json!({"action":action})),
            denied
        );
    }
    for action in ["restore", "login", "verify", "cancel", "logout"] {
        let body = json!({"action":action,"args":{"disableTokens":false}});
        assert!(send(&main, "mituan_account", body.clone()).is_ok());
        assert_eq!(send(&panel, "mituan_account", body), denied);
    }
    for id in [
        "prov:codex:x",
        "panel:open",
        "nav:claude",
        "lightweight_mode",
    ] {
        assert_eq!(send(&panel, "tray_panel_action", json!({"id":id})), denied);
    }
}

#[test]
fn only_open_and_quit_survive_in_native_menu() {
    assert!(crate::tray_panel::uses_native_menu());
    let items = menu(&crate::tray::TrayTexts::from_language("zh"));
    assert_eq!(
        items,
        [("show_main", "打开 Mituan Switch"), ("quit", "退出")]
    );
    for (id, _) in items {
        assert!(tray_allowed(id));
    }
    for id in [
        "prov:claude:p1",
        "prov:codex:p2",
        "profile_none_codex",
        "nav:codex",
        "lightweight_mode",
        "panel:open",
        "install_update",
        "quit:other",
        "",
    ] {
        assert!(!tray_allowed(id), "{id}");
    }
    let mut focused = false;
    assert!(focus_if_locked(|| focused = true));
    assert!(focused);
}

#[test]
fn only_saved_or_verified_sessions_allow_local_access() {
    for state in [
        "signed_out",
        "verification_required",
        "expired",
        "account_disabled",
    ] {
        assert_eq!(
            transition("restore", &Ok(json!({"state":state}))),
            Some(LOCKED)
        );
    }
    assert_eq!(
        transition("restore", &Ok(json!({"state":"offline"}))),
        Some(LOCAL)
    );
    assert_eq!(
        transition("login", &Ok(json!({"state":"offline"}))),
        Some(LOCKED)
    );
    for action in ["verify", "login", "restore"] {
        assert_eq!(
            transition(action, &Ok(json!({"state":"signed_in"}))),
            Some(ONLINE)
        );
    }
    assert_eq!(
        transition("logout", &Ok(json!({"remote":"no_session"}))),
        Some(LOCKED)
    );
    assert_eq!(
        transition("restore", &Err(AccountError::Network)),
        Some(LOCKED)
    );
    assert_eq!(transition("pools", &Err(AccountError::Network)), None);
    assert_eq!(
        transition("usage", &Err(AccountError::Unauthorized)),
        Some(LOCKED)
    );
    assert_eq!(
        transition("sync_cards", &Err(AccountError::SessionChanged)),
        Some(LOCKED)
    );
    assert_eq!(
        transition("pools", &Err(AccountError::AccountDisabled)),
        Some(LOCKED)
    );
    assert_eq!(
        transition("logout", &Err(AccountError::RestoreFailed)),
        None
    );
}

#[test]
fn expiration_keeps_route_and_config_until_explicit_local_logout() {
    const CASE: &str = "MITUAN_GATE_HOME";
    let Some(home) = std::env::var_os(CASE) else {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().canonicalize().unwrap();
        let child=std::process::Command::new(std::env::current_exe().unwrap())
            .args(["mituan::gate::tests::expiration_keeps_route_and_config_until_explicit_local_logout","--exact","--nocapture"])
            .env(CASE,&dir).env("HOME",&dir).env("CC_SWITCH_TEST_HOME",&dir)
            .env("CLAUDE_CONFIG_DIR",dir.join(".claude")).env("CODEX_HOME",dir.join(".codex"))
            .env("XDG_CONFIG_HOME",dir.join(".config")).current_dir(&dir)
            .output().unwrap();
        eprintln!("{}", String::from_utf8_lossy(&child.stderr));
        assert!(
            child.status.success(),
            "{}",
            String::from_utf8_lossy(&child.stderr)
        );
        assert!(String::from_utf8_lossy(&child.stdout).contains("1 passed"));
        return;
    };
    assert_eq!(
        crate::config::get_home_dir(),
        std::path::PathBuf::from(home)
    );
    tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(check_forwarding());
}

async fn check_forwarding() {
    use crate::mode::{controller, current};
    use axum::{routing::post, Json, Router};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let upstream = Router::new().route(
        "/v1/messages",
        post(|| async {
            Json(
                json!({"id":"local","type":"message","role":"assistant","model":"gpt-6.3-astra",
            "content":[{"type":"text","text":"local-reply"}],"stop_reason":"end_turn",
            "usage":{"input_tokens":2,"output_tokens":1}}),
            )
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let state = AppState::new(Arc::new(Database::init().unwrap()));
    state.db.init_default_official_providers().unwrap();
    let tool = AppType::Claude;
    let mut settings = state.db.get_global_proxy_config().await.unwrap();
    settings.listen_address = "127.0.0.1".into();
    settings.listen_port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    state.db.update_global_proxy_config(settings).await.unwrap();
    let mut row = make_card(&tool, 4, &pool(true), &Secret::new("fake-local")).unwrap();
    row.settings_config["env"]["ANTHROPIC_BASE_URL"] = json!(base);
    let id = row.id.clone();
    assert_eq!(
        update("login", &Ok(json!({"state":"signed_in"}))),
        Some(true)
    );
    assert!(tray_allowed("prov:claude:p1"));
    assert!(!focus_if_locked(|| panic!("signed-in link intercepted")));
    save(&state, tool.clone(), row).unwrap();
    ProviderService::switch(&state, tool.clone(), &id).unwrap();
    controller::enter_with_route(&state, &tool, false, Some(&id))
        .await
        .unwrap();
    let status = state.proxy_service.get_status().await.unwrap();
    let url = format!("http://127.0.0.1:{}/v1/messages", status.port);
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    let ask = || async {
        let response = http
            .post(&url)
            .header("anthropic-version", "2023-06-01")
            .header("x-api-key", "fake-local")
            .json(&json!({"model":"gpt-6.3-astra","max_tokens":8,
            "messages":[{"role":"user","content":"local"}]}))
            .send()
            .await
            .unwrap();
        let body: Value = response.json().await.unwrap();
        assert_eq!(body["content"][0]["text"], "local-reply", "{body}");
    };
    ask().await;
    eprintln!("signed_in: loopback POST /v1/messages delivered");
    crate::services::provider::claude_direct::settle_tombstones();
    let live = || std::fs::read(crate::config::get_claude_settings_path()).unwrap();
    let before = live();
    crate::deeplink::set_pending_deeplink(crate::deeplink::PendingDeepLink::Error {
        url: "mituanswitch://test".into(),
        error: "test".into(),
    });
    for session in ["signed_out", "offline", "expired"] {
        update("restore", &Ok(json!({"state":session})));
        let local = session == "offline";
        assert_eq!(locked(), !local);
        assert_eq!(tray_allowed("prov:claude:p1"), local);
        for action in [
            "sync_cards",
            "add",
            "pools",
            "usage",
            "radar",
            "announcements",
            "apply_defaults",
        ] {
            assert!(!account_allowed(action));
        }
        assert!(account_allowed("restore"));
        let account = crate::mituan::Account::default();
        assert!(crate::mituan::announcements::read_if_online(&account)
            .await
            .is_none());
        assert!(account.1.get().is_none(), "no client created for {session}");
        assert!(crate::deeplink::peek_pending_deeplink().is_none());
        assert!(current::is_proxy(&tool));
        assert!(state.proxy_service.is_running().await);
        assert!(state.db.provider_exists(&id, &tool).unwrap());
        ask().await;
        assert_eq!(live(), before);
        eprintln!("{session}: local access={local}, provisioning blocked, loopback POST /v1/messages delivered, live bytes unchanged");
    }
    assert!(account_allowed("logout"));
    cleanup(&state, 4).await.unwrap();
    assert!(!current::is_proxy(&tool));
    assert!(!state.db.provider_exists(&id, &tool).unwrap());
    assert_eq!(
        current::provider_for(&state.db, &tool, current::Purpose::Direct)
            .unwrap()
            .as_deref(),
        Some("claude-official")
    );
    assert!(!String::from_utf8_lossy(&live()).contains("fake-local"));
    eprintln!("explicit cleanup: original provider restored, managed card and test key removed");
    server.abort();
}

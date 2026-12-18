use super::*;
use serde_json::{Value, json};

fn client(steps: &[(&str, Value)]) -> Client {
    let mut c = Client::new("https://example.invalid", "https://api.example.invalid/v1");
    c.store = Arc::new(credentials::MemoryStore::default());
    c.clock = Some(100);
    c.replies
        .lock()
        .unwrap()
        .extend(steps.iter().map(|(p, v)| (p.to_string(), v.clone())));
    c
}
fn pool() -> Value {
    json!([{"title":"test","status":"active","bundle_id":"bundle-x","bundles":["x"],"plan_id":17,"subscription_id":171,"pool_type":"gpt","group":"custom","desktop_authorized":true,"allowed_models":["gpt-local"],"total_quota":30,"remaining_quota":0,"used_quota":30,"reset_at":1000}])
}
const DEVICE: &str = "a0000000000000000000000000000000";
const MANAGED: &str = "/api/subscription/self/managed";
const TOKENS: &str = "/api/token/?p=1&page_size=100";
const LOGIN: &str = "/api/user/login?turnstile=";
fn status() -> Value {
    json!({"password_login_encryption_enabled":false,"password_login_enabled":true,"turnstile_check":false})
}
fn session() -> Value {
    json!({"token_type":"Bearer","access_token":"fake","access_expires_at":50000,"session":{"sid":"test"},"user":{"id":4,"username":"test"}})
}
fn page(n: usize, cross: bool) -> Value {
    let t = json!({"id":91,"user_id":4,"name":crate::pools::token_name(DEVICE,4,credentials::Tool::Codex,17,"bundle-x"),"group":"custom","status":1,"cross_group_retry":cross,"expired_time":-1,"unlimited_quota":true,"remain_quota":0,"model_limits_enabled":false});
    json!({"page":1,"page_size":100,"total":n,"items":vec![t;n]})
}
async fn login(c: &Client) -> DesktopAuth {
    let mut auth = DesktopAuth::default();
    assert!(matches!(
        auth.login(c, "test", &Secret::new("fake")).await.unwrap(),
        DesktopSession::SignedIn { .. }
    ));
    auth
}
#[tokio::test]
async fn create_reuse_and_logout_without_revoking_token() {
    let c = client(&[
        ("/api/status", status()),
        (LOGIN, session()),
        (MANAGED, pool()),
        (TOKENS, page(0, false)),
        ("/api/token/", json!({})),
        (TOKENS, page(1, false)),
        ("/api/token/91/key", json!({"key":"fake_key"})),
        (MANAGED, pool()),
        (TOKENS, page(1, false)),
        ("/api/token/91/key", json!({"key":"fake_key"})),
        ("/api/user/auth/logout", json!({})),
    ]);
    let mut auth = login(&c).await;
    for _ in 0..2 {
        let (p, k) = c
            .provision(4, "17", DEVICE, &["gpt-local".into()])
            .await
            .unwrap();
        assert_eq!(k.expose(), "fake_key");
        assert!(!serde_json::to_string(&p).unwrap().contains("fake_key"));
    }
    assert_eq!(
        auth.logout_after_cleanup(&c, Some(4), Some(false))
            .await
            .unwrap()
            .remote,
        RemoteLogout::Confirmed
    );
    assert_eq!(c.owner().unwrap(), None);
    assert!(c.replies.lock().unwrap().is_empty());
}
#[tokio::test]
async fn unknown_or_unsafe_grant_cannot_issue() {
    for next in [page(1, true), page(2, false)] {
        let c = client(&[
            ("/api/status", status()),
            (LOGIN, session()),
            (MANAGED, pool()),
            (TOKENS, next),
        ]);
        login(&c).await;
        assert!(
            c.provision(4, "17", DEVICE, &["gpt-local".into()])
                .await
                .is_err()
        );
    }
    let mut legacy = pool();
    legacy[0]
        .as_object_mut()
        .unwrap()
        .remove("desktop_authorized");
    let c = client(&[
        ("/api/status", status()),
        (LOGIN, session()),
        (MANAGED, legacy),
        (MANAGED, pool()),
    ]);
    login(&c).await;
    assert!(!c.list().await.unwrap()[0].authorized);
    assert!(
        c.provision(4, "17", DEVICE, &["changed".into()])
            .await
            .is_err()
    );
}
#[tokio::test]
async fn ledger_is_returned_verbatim_and_wrong_group_is_rejected() {
    let mut b = json!({"group":"custom","used_quota":467,"total_quota":900,"models":[],"days":[],"unattributed_quota":24,"over_attributed_quota":0});
    let u = "/api/subscription/self/usage?group=custom";
    let wrong = {
        let mut w = b.clone();
        w["group"] = json!("wrong");
        w
    };
    let c = client(&[
        ("/api/status", status()),
        (LOGIN, session()),
        (MANAGED, pool()),
        (u, b.take()),
        (MANAGED, pool()),
        (u, wrong),
    ]);
    login(&c).await;
    let bill = c.bill("17").await.unwrap();
    assert_eq!(bill.used_quota, 467);
    assert_eq!(bill.unattributed_quota, 24);
    assert!(c.bill("17").await.is_err());
}

const STOP: &str = "/api/token/?status_only=true";
fn bound(tool: credentials::Tool, id: i64, plan: i64, group: &str) -> credentials::DeviceBinding {
    credentials::DeviceBinding {
        tool,
        plan_id: plan,
        token_id: id,
        name: crate::pools::token_name(DEVICE, 4, tool, plan, "bundle-x"),
        group: group.into(),
        disabled: false,
        limited: false,
        generation: 0,
    }
}
fn token(b: &credentials::DeviceBinding, status: i64) -> Value {
    json!({"id":b.token_id,"user_id":4,"name":b.name,"group":b.group,"status":status})
}
fn queue(c: &Client, steps: &[(&str, Value)]) {
    c.replies
        .lock()
        .unwrap()
        .extend(steps.iter().map(|(k, v)| (k.to_string(), v.clone())));
}
async fn with_binding(b: &credentials::DeviceBinding) -> (Client, DesktopAuth) {
    let c = client(&[("/api/status", status()), (LOGIN, session())]);
    let auth = login(&c).await;
    c.save_binding(&c.account(4).unwrap(), b).unwrap();
    (c, auth)
}

#[tokio::test]
async fn retirement_is_scoped_retriable_and_does_not_reactivate_backups() {
    use credentials::Tool::*;
    let a = bound(Codex, 91, 17, "custom");
    let b = bound(Claude, 92, 27, "other");
    let (c, mut auth) = with_binding(&a).await;
    let owner = c.account(4).unwrap();
    c.save_binding(&owner, &b).unwrap();
    let other = c.account(41).unwrap();
    c.save_binding(&other, &bound(Codex, 93, 17, "custom"))
        .unwrap();
    queue(
        &c,
        &[
            ("/api/token/91", token(&a, 1)),
            (STOP, token(&a, 2)),
            ("/api/token/92", token(&b, 1)),
            (STOP, token(&b, 2)),
            ("/api/user/auth/logout", json!({})),
        ],
    );
    assert_eq!(
        auth.logout_after_cleanup(&c, Some(4), None)
            .await
            .unwrap()
            .remote,
        RemoteLogout::Confirmed
    );
    for tool in [Codex, Claude] {
        assert!(c.binding(&owner, tool).unwrap().unwrap().disabled);
    }
    assert!(!c.binding(&other, Codex).unwrap().unwrap().disabled);
    let mut both = page(1, false);
    both["items"][0]["status"] = json!(2);
    let old = both.clone();
    let mut new = page(1, false)["items"][0].clone();
    new["name"] = json!(crate::pools::token_name(
        &format!("{DEVICE}/after/91"),
        4,
        Codex,
        17,
        "bundle-x"
    ));
    new["id"] = json!(94);
    both["items"].as_array_mut().unwrap().push(new);
    both["total"] = json!(2);
    queue(
        &c,
        &[
            ("/api/status", status()),
            (LOGIN, session()),
            (MANAGED, pool()),
            (TOKENS, old),
            ("/api/token/", json!({})),
            (TOKENS, both.clone()),
            ("/api/token/94/key", json!({"key":"replacement"})),
            (MANAGED, pool()),
            (TOKENS, both),
            ("/api/token/94/key", json!({"key":"replacement"})),
        ],
    );
    login(&c).await;
    for _ in 0..2 {
        c.provision(4, "17", DEVICE, &["gpt-local".into()])
            .await
            .unwrap();
        let fresh = c.binding(&owner, Codex).unwrap().unwrap();
        assert_eq!(fresh.token_id, 94);
        assert_ne!(fresh.name, a.name);
        assert!(!fresh.disabled);
    }
    assert!(c.replies.lock().unwrap().is_empty());
}

#[tokio::test]
async fn mismatched_binding_never_sends_a_stop() {
    let a = bound(credentials::Tool::Codex, 91, 17, "custom");
    for k in ["user_id", "id", "name", "group"] {
        let (c, _) = with_binding(&a).await;
        let mut v = token(&a, 1);
        v[k] = json!("wrong");
        queue(&c, &[("/api/token/91", v)]);
        assert!(c.retire_bound_tokens(4).await.is_err());
        assert!(c.replies.lock().unwrap().is_empty());
        assert_eq!(c.owner().unwrap(), Some(4));
    }
}

#[tokio::test]
async fn lost_stop_response_checks_again_before_writing() {
    let a = bound(credentials::Tool::Codex, 91, 17, "custom");
    let (c, _) = with_binding(&a).await;
    queue(
        &c,
        &[
            ("/api/token/91", token(&a, 1)),
            (STOP, json!({"id":91,"disconnect":true})),
            ("/api/token/91", token(&a, 2)),
        ],
    );
    assert!(c.retire_bound_tokens(4).await.is_err());
    assert_eq!(c.owner().unwrap(), Some(4));
    assert!(
        !c.binding(&c.account(4).unwrap(), a.tool)
            .unwrap()
            .unwrap()
            .disabled
    );
    c.retire_bound_tokens(4).await.unwrap();
    assert!(c.replies.lock().unwrap().is_empty());
}

#[tokio::test]
async fn partial_retirement_holds_session_and_only_retries_unconfirmed_pool() {
    use credentials::Tool::*;
    let a = bound(Codex, 91, 17, "custom");
    let b = bound(Claude, 92, 27, "other");
    let (c, mut auth) = with_binding(&a).await;
    c.save_binding(&c.account(4).unwrap(), &b).unwrap();
    assert!(matches!(
        auth.logout_after_cleanup(&c, Some(41), None).await,
        Err(ApiError::SessionChanged)
    ));
    queue(
        &c,
        &[
            ("/api/token/91", token(&a, 1)),
            (STOP, token(&a, 2)),
            ("/api/token/92", token(&b, 1)),
            (STOP, token(&b, 1)),
            ("/api/token/92", token(&b, 1)),
            (STOP, token(&b, 2)),
            ("/api/user/auth/logout", json!({})),
        ],
    );
    assert!(matches!(
        auth.logout_after_cleanup(&c, Some(4), None).await,
        Err(ApiError::TokenRetirementUnconfirmed)
    ));
    assert_eq!(c.owner().unwrap(), Some(4));
    assert!(c.load_session(c.store.as_ref()).unwrap().is_some());
    assert_eq!(
        auth.logout_after_cleanup(&c, Some(4), Some(true))
            .await
            .unwrap()
            .remote,
        RemoteLogout::Confirmed
    );
    assert_eq!(c.owner().unwrap(), None);
    assert!(c.replies.lock().unwrap().is_empty());
}

#[test]
fn rejection_depends_on_endpoint_not_message() {
    let response = crate::transport::Response {
        status: 200,
        headers: Default::default(),
        body: json!({"success":false, "message":"network error 429", "code":"UNTRUSTED"}),
    };
    assert!(matches!(
        response.success(LOGIN),
        Err(ApiError::LoginRejected)
    ));
    assert!(matches!(
        response.success(crate::auth::VERIFY),
        Err(ApiError::VerificationRejected)
    ));
    assert!(matches!(
        response.success(MANAGED),
        Err(ApiError::Rejected(_))
    ));
}

#[tokio::test]
async fn invalid_input_and_disabled_login_have_distinct_errors() {
    let c = client(&[]);
    assert!(matches!(
        c.login("", &Secret::new("test")).await,
        Err(ApiError::InvalidLoginInput)
    ));
    let c = client(&[(
        "/api/status",
        json!({"password_login_enabled":false,"password_login_encryption_enabled":false,"turnstile_check":false}),
    )]);
    assert!(matches!(
        c.login("name", &Secret::new("test")).await,
        Err(ApiError::PasswordLoginDisabled)
    ));
}

fn display_bill() -> Value {
    json!({"group":"custom","used_quota":467,"total_quota":900,"unattributed_quota":24,"over_attributed_quota":0,"quota_per_unit":12345})
}
const DISPLAY_USAGE: &str = "/api/subscription/self/usage?group=custom";

#[tokio::test]
async fn pools_and_usage_reuse_login_status_even_across_ipc_clients() {
    let values = json!({"quota_per_unit":750000,"quota_display_type":"CUSTOM","usd_exchange_rate":7.1,
        "custom_currency_symbol":"点","custom_currency_exchange_rate":0.25});
    let mut flags = status();
    flags
        .as_object_mut()
        .unwrap()
        .extend(values.as_object().unwrap().clone());
    let first = client(&[("/api/status", flags), (LOGIN, session())]);
    login(&first).await;
    let mut other = client(&[
        (MANAGED, pool()),
        (MANAGED, pool()),
        (DISPLAY_USAGE, display_bill()),
    ])
    .with_display_cache(first.display.clone());
    other.store = first.store.clone();
    let rows = json!(other.display_pools().await.unwrap());
    let usage = json!(other.display_usage("17").await.unwrap());
    assert_eq!(rows[0]["used_quota"], 30);
    assert_eq!(usage["used_quota"], 467);
    for row in [&rows[0], &usage] {
        for (key, val) in values.as_object().unwrap() {
            assert_eq!(&row[key], val);
        }
        assert!(row.get("turnstile_check").is_none());
    }
    assert!(other.replies.lock().unwrap().is_empty());
}

#[tokio::test]
async fn missing_and_malformed_display_fields_are_individually_null() {
    let mut c = client(&[
        ("/api/status", status()),
        (LOGIN, session()),
        (MANAGED, pool()),
        (
            "/api/status",
            json!({"quota_display_type":"USD","quota_per_unit":"invalid","usd_exchange_rate":0,"custom_currency_symbol":12}),
        ),
    ]);
    login(&c).await;
    c.display = DisplayCache::default();
    let rows = json!(c.display_pools().await.unwrap());
    let row = &rows[0];
    assert_eq!(row["quota_display_type"], "USD");
    assert_eq!(row["usd_exchange_rate"], 0);
    for k in [
        "quota_per_unit",
        "custom_currency_symbol",
        "custom_currency_exchange_rate",
    ] {
        assert_eq!(row.get(k), Some(&Value::Null));
    }
}
#[tokio::test]
async fn failed_status_never_reuses_stale_values_or_blocks_ledger() {
    let mut flags = status();
    flags["quota_per_unit"] = json!(55555);
    let c = client(&[
        ("/api/status", flags),
        (LOGIN, session()),
        ("/api/status", json!({"disconnect":true})),
        (MANAGED, pool()),
        ("/api/status", json!({"disconnect":true})),
        (MANAGED, pool()),
        (DISPLAY_USAGE, display_bill()),
        ("/api/status", json!({"disconnect":true})),
    ]);
    login(&c).await;
    assert!(c.status().await.is_err());
    let rows = json!(c.display_pools().await.unwrap());
    let usage = json!(c.display_usage("17").await.unwrap());
    assert_eq!(usage["used_quota"], 467);
    for row in [&rows[0], &usage] {
        for key in [
            "quota_per_unit",
            "quota_display_type",
            "usd_exchange_rate",
            "custom_currency_symbol",
            "custom_currency_exchange_rate",
        ] {
            assert_eq!(row.get(key), Some(&Value::Null));
        }
    }
}

#[tokio::test]
async fn expired_logout_is_local_even_with_an_active_device_binding() {
    // Any unexpected API call fails this test. Expiration keeps the owner and binding.
    let c = client(&[("/api/status", status()), (LOGIN, session())]);
    let mut auth = login(&c).await;
    let account = c.account(4).unwrap();
    let binding = bound(credentials::Tool::Codex, 91, 17, "custom");
    c.save_binding(&account, &binding).unwrap();
    let store = c.store.as_ref();
    let saved = c.load_session(store).unwrap().unwrap();
    assert!(matches!(
        c.persist_session_result::<()>(store, &saved, Err(ApiError::Unauthorized)),
        Err(ApiError::Unauthorized)
    ));
    assert_eq!(auth.restore(&c).await.unwrap(), DesktopSession::Expired);
    assert_eq!(c.owner().unwrap(), Some(4));
    let receipt = auth
        .logout_after_cleanup(&c, Some(4), Some(false))
        .await
        .unwrap();
    assert_eq!(receipt.remote, RemoteLogout::NoSession);
    assert_eq!(auth.restore(&c).await.unwrap(), DesktopSession::SignedOut);
    assert_eq!(c.owner().unwrap(), None);
    assert!(!c.binding(&account, binding.tool).unwrap().unwrap().disabled);
}

#[tokio::test]
async fn offline_requires_a_saved_session_and_never_revives_an_expired_one() {
    let c = client(&[
        ("/api/status", status()),
        (LOGIN, session()),
        ("/api/user/self", json!({"disconnect":true})),
    ]);
    let mut auth = DesktopAuth::default();
    assert_eq!(auth.restore(&c).await.unwrap(), DesktopSession::SignedOut);
    let mut auth = login(&c).await;
    assert_eq!(auth.restore(&c).await.unwrap(), DesktopSession::Offline);
    let previous = c.load_session(c.store.as_ref()).unwrap().unwrap();
    assert!(matches!(
        c.persist_session_result::<()>(c.store.as_ref(), &previous, Err(ApiError::Unauthorized)),
        Err(ApiError::Unauthorized)
    ));
    assert_eq!(auth.restore(&c).await.unwrap(), DesktopSession::Expired);
}

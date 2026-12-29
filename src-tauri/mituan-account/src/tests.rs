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

fn announcement() -> Value {
    json!({"id": 7, "type": "success", "content": "示例", "extra": "",
        "publishDate": "2026-01-01T08:00:00.900+08:00", "source": "ignored"})
}

#[tokio::test]
async fn announcements_reuse_login_status_and_expose_only_public_fields() {
    let mut flags = status();
    flags["announcements_enabled"] = json!(true);
    flags["quota_per_unit"] = json!(500);
    let mut later = announcement();
    later["id"] = json!(8);
    later["publishDate"] = json!("2026-01-01T00:00:01Z");
    later["extra"] = json!("v1.2.3");
    flags["announcements"] = json!([announcement(), later]);
    let c = client(&[
        ("/api/status", flags),
        (LOGIN, session()),
        (MANAGED, pool()),
    ]);
    login(&c).await;
    let expected = json!({"enabled":true,"items":[
        {"id":8, "kind":"success", "content":"示例", "publishedAt":1767225601, "extra":"v1.2.3"},
        {"id":7, "kind":"success", "content":"示例", "publishedAt":1767225600, "extra":""}
    ]});
    assert_eq!(json!(c.announcements().await.unwrap()), expected);
    let other = client(&[]).with_display_cache(c.display.clone());
    assert_eq!(json!(other.announcements().await.unwrap()), expected);
    let rows = json!(c.display_pools().await.unwrap());
    assert_eq!(rows[0]["quota_per_unit"], 500);
    assert!(rows[0].get("announcements").is_none());
}

#[tokio::test]
async fn announcements_disabled_suppresses_items() {
    let c = client(&[(
        "/api/status",
        json!({"announcements_enabled":false, "announcements":[announcement()]}),
    )]);
    assert_eq!(
        json!(c.announcements().await.unwrap()),
        json!({"enabled":false,"items":[]})
    );
}

#[tokio::test]
async fn malformed_announcement_status_is_not_a_disabled_feed() {
    for data in [
        json!({}),
        json!({"announcements_enabled":"true","announcements":[announcement()]}),
        json!({"announcements_enabled":null}),
        json!({"announcements_enabled":true}),
        json!({"announcements_enabled":true,"announcements":{}}),
    ] {
        let c = client(&[("/api/status", data)]);
        assert!(matches!(
            c.announcements().await,
            Err(ApiError::Incompatible { .. })
        ));
    }
}

#[tokio::test]
async fn announcements_skip_malformed_entries_without_affecting_login() {
    let mut bad_date = announcement();
    bad_date["publishDate"] = json!("invalid");
    let mut empty = announcement();
    empty["content"] = json!("  ");
    let mut items = vec![Value::Null, bad_date, empty];
    for field in ["id", "content", "publishDate"] {
        let mut row = announcement();
        row.as_object_mut().unwrap().remove(field);
        items.push(row.clone());
        row[field] = json!({});
        items.push(row);
    }
    let mut flags = status();
    flags["announcements_enabled"] = json!(true);
    items.push(announcement());
    flags["announcements"] = json!(items);
    let c = client(&[("/api/status", flags), (LOGIN, session())]);
    login(&c).await;
    let notices = json!(c.announcements().await.unwrap());
    assert_eq!(notices["items"].as_array().unwrap().len(), 1);
    assert_eq!(notices["items"][0]["id"], 7);
}

fn parsed_announcement(row: Value) -> Value {
    json!(
        crate::Announcements::read(&json!({
            "announcements_enabled":true, "announcements":[row]
        }))
        .unwrap()
    )["items"]
        .clone()
}

#[test]
fn announcements_keep_missing_or_non_string_extra() {
    let mut row = announcement();
    row.as_object_mut().unwrap().remove("extra");
    assert_eq!(parsed_announcement(row.clone())[0]["extra"], "");
    for extra in [Value::Null, json!(false), json!({}), json!("")] {
        row["extra"] = extra;
        assert_eq!(parsed_announcement(row.clone())[0]["extra"], "");
    }
}

#[test]
fn announcements_keep_unknown_or_missing_type_as_default() {
    let mut row = announcement();
    row.as_object_mut().unwrap().remove("type");
    assert_eq!(parsed_announcement(row.clone())[0]["kind"], "default");
    for kind in [json!("other"), json!(1), Value::Null] {
        row["type"] = kind;
        assert_eq!(parsed_announcement(row.clone())[0]["kind"], "default");
    }
    for kind in ["default", "ongoing", "success", "warning", "error"] {
        row["type"] = json!(kind);
        assert_eq!(parsed_announcement(row.clone())[0]["kind"], kind);
    }
}

#[test]
fn announcements_skip_missing_publish_date() {
    let mut row = announcement();
    row.as_object_mut().unwrap().remove("publishDate");
    assert_eq!(parsed_announcement(row), json!([]));
}

#[tokio::test]
async fn announcements_cap_after_sort_and_truncate_by_character() {
    let items: Vec<_> = (1..=21)
        .map(|day| {
            let mut row = announcement();
            row["id"] = json!(day);
            row["publishDate"] = json!(format!("2026-01-{day:02}T00:00:00Z"));
            if day == 21 {
                row["content"] = json!("中💡".repeat(2001));
            }
            row
        })
        .collect();
    let c = client(&[(
        "/api/status",
        json!({
            "announcements_enabled":true, "announcements":items
        }),
    )]);
    let notices = json!(c.announcements().await.unwrap());
    let rows = notices["items"].as_array().unwrap();
    assert_eq!(rows.len(), 20);
    assert_eq!(rows[0]["id"], 21);
    assert_eq!(rows[0]["content"], "中💡".repeat(2000));
    assert_eq!(rows[19]["id"], 2);
}

#[tokio::test]
async fn announcements_failed_reads_are_cached_and_do_not_block_login_or_ledger() {
    for response in [
        json!({"disconnect":true}),
        json!({"mock_status":401}),
        json!({"mock_status":401,"mock_body":{"code":"AUTH_USER_DISABLED"}}),
        json!({"mock_status":429}),
        json!({"mock_status":200,"mock_body":{"success":true,"data":null}}),
    ] {
        let mut flags = status();
        flags["announcements_enabled"] = json!(false);
        let c = client(&[
            ("/api/status", response),
            ("/api/status", flags),
            (LOGIN, session()),
            (MANAGED, pool()),
            (DISPLAY_USAGE, display_bill()),
        ]);
        let (a, b) = tokio::join!(c.announcements(), c.announcements());
        let (Err(first), Err(second)) = (a, b) else {
            panic!("failed status reads must not be treated as disabled announcements");
        };
        assert_eq!(
            std::mem::discriminant(&first),
            std::mem::discriminant(&second)
        );
        assert!(matches!(
            first,
            ApiError::Network(_)
                | ApiError::Rejected(_)
                | ApiError::RateLimited
                | ApiError::Incompatible { .. }
        ));
        login(&c).await;
        assert!(!c.announcements().await.unwrap().enabled);
        assert_eq!(
            json!(c.display_usage("17").await.unwrap())["used_quota"],
            467
        );
        assert!(c.replies.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn announcement_refresh_replaces_shared_success_and_failure_snapshots() {
    let mut urgent = announcement();
    urgent["type"] = json!("error");
    let c = client(&[
        ("/api/status", json!({"announcements_enabled":false})),
        ("/api/status", json!({"disconnect":true})),
        (
            "/api/status",
            json!({"announcements_enabled":true,"announcements":[urgent]}),
        ),
    ]);
    let other = client(&[]).with_display_cache(c.display.clone());
    assert!(!c.announcements().await.unwrap().enabled);
    assert!(matches!(
        c.refresh_announcements().await,
        Err(ApiError::Network(_))
    ));
    assert!(matches!(
        other.announcements().await,
        Err(ApiError::Network(_))
    ));
    let refreshed = c.refresh_announcements().await.unwrap();
    let shared = other.announcements().await.unwrap();
    assert_eq!(json!(refreshed), json!(shared));
    assert!(shared.enabled);
    assert_eq!(shared.items.len(), 1);
    assert_eq!(shared.items[0].id, 7);
    assert_eq!(shared.items[0].kind, "error");
    assert_eq!(shared.items[0].content, "示例");
    assert!(c.replies.lock().unwrap().is_empty());
}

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

#[tokio::test]
async fn radar_returns_each_snapshot_with_stale_flag_and_opaque_payload() {
    for (name, data) in [
        ("iq", json!({"round":{"id":"r1"},"trend":[]})),
        ("speed", json!({"items":[{"tok_s":null}]})),
        ("effort", json!({"models":[{"efforts":[]}]})),
        ("mode", json!({"rows":[{"ratio":null}]})),
        ("curve", json!({"points":[{"at":99,"tok_s":1.5}]})),
        ("reset", json!({"alert":null,"history":{"times":[12,45]}})),
    ] {
        let mut path = format!("/api/subscription/self/radar/{name}");
        let mut args = json!({"section":name});
        if name == "curve" {
            args["model"] = json!("a/b +&?=%#");
            path.push_str("?model=a%2Fb+%2B%26%3F%3D%25%23");
        }
        let snapshot = json!({"data":data,"fetched_at":1234,"stale":name=="reset"});
        let mut reply = snapshot.clone();
        reply["unrelated"] = json!("ignore");
        let c = client(&[
            ("/api/status", status()),
            (LOGIN, session()),
            (&path, reply),
        ]);
        login(&c).await;
        assert_eq!(c.replies.lock().unwrap().len(), 1);
        let got = c.radar(RadarRequest::parse(&args).unwrap()).await.unwrap();
        assert_eq!(got, snapshot);
        assert!(c.replies.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn radar_rejects_invalid_route_and_missing_or_expired_session() {
    for bad in [
        json!({}),
        json!({"section":"../usage"}),
        json!({"section":"unknown"}),
        json!({"section":"curve"}),
        json!({"section":"curve","model":"  "}),
    ] {
        assert!(RadarRequest::parse(&bad).is_none());
    }
    let args = json!({"section":"speed"});
    let query = || RadarRequest::parse(&args).unwrap();
    let c = client(&[
        ("/api/status", status()),
        (LOGIN, session()),
        (
            "/api/subscription/self/radar/speed",
            json!({"mock_status":401}),
        ),
        ("/api/user/auth/refresh", json!({"mock_status":401})),
    ]);
    assert!(matches!(
        c.radar(query()).await,
        Err(ApiError::Unauthorized)
    ));
    login(&c).await;
    assert!(matches!(
        c.radar(query()).await,
        Err(ApiError::Unauthorized)
    ));
    assert!(c.load_session(c.store.as_ref()).unwrap().is_none());
    assert!(c.replies.lock().unwrap().is_empty());
}

#[tokio::test]
async fn radar_never_turns_a_panel_error_into_empty_data() {
    let args = json!({"section":"reset"});
    for (response, code) in [
        (json!({"mock_status":503}), "network"),
        (json!({"mock_status":429}), "rate"),
        (
            json!({"mock_status":200,"mock_body":{"success":false,"message":"private detail"}}),
            "rejected",
        ),
        (
            json!({"data":null,"stale":false,"fetched_at":1}),
            "protocol",
        ),
        (json!({"data":{},"stale":false}), "protocol"),
        (json!({"data":{},"fetched_at":1}), "protocol"),
    ] {
        let c = client(&[
            ("/api/status", status()),
            (LOGIN, session()),
            ("/api/subscription/self/radar/reset", response),
        ]);
        login(&c).await;
        let err = c
            .radar(RadarRequest::parse(&args).unwrap())
            .await
            .unwrap_err();
        assert!(!err.to_string().contains("private detail"));
        assert!(matches!(
            (err, code),
            (ApiError::Network(_), "network")
                | (ApiError::RateLimited, "rate")
                | (ApiError::Rejected(_), "rejected")
                | (ApiError::Incompatible { .. }, "protocol")
        ));
        assert!(c.load_session(c.store.as_ref()).unwrap().is_some());
    }
}

#[tokio::test]
async fn radar_body_limits_and_json_are_enforced_on_loopback() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    let mut c = Client::new("https://panel.invalid", "https://api.invalid/v1");
    c.http = reqwest::Client::builder().no_proxy().build();
    let path = "/api/subscription/self/radar/iq";
    const MIB: usize = 1024 * 1024;
    for (endpoint, size, length, valid_json, expected_error) in [
        (path, 2 * MIB, true, true, None),
        (path, 6 * MIB + 1, true, true, Some("响应大小")),
        (path, 6 * MIB + 1, false, true, Some("响应大小")),
        (path, 64, true, false, Some("JSON 响应")),
        (MANAGED, MIB + 1, true, true, Some("响应大小")),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}{endpoint}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 1024];
            assert!(stream.read(&mut request).unwrap() > 0);
            let len = if length {
                format!("Content-Length: {size}\r\n")
            } else {
                String::new()
            };
            write!(stream, "HTTP/1.1 200 OK\r\n{len}Connection: close\r\n\r\n").unwrap();
            if length && expected_error == Some("响应大小") {
                return;
            }
            let mut body = vec![b' '; size];
            body[..2].copy_from_slice(if valid_json { b"{}" } else { b"{?" });
            let _ = stream.write_all(&body);
        });
        let result = c
            .send_to_url(
                reqwest::Method::GET,
                url.parse().unwrap(),
                endpoint,
                Default::default(),
                None,
            )
            .await;
        server.join().unwrap();
        match (result, expected_error) {
            (Ok(response), None) => assert_eq!(response.body, json!({})),
            (Err(ApiError::Incompatible { field, .. }), Some(expected)) => {
                assert_eq!(field, expected)
            }
            _ => panic!("unexpected size/JSON outcome for {endpoint}, {size} bytes"),
        }
    }
}

#[tokio::test]
async fn concurrent_refresh_reuses_rotation_and_late_read_cannot_revert_it() {
    let mut fresh = session();
    fresh["access_token"] = json!("new_access");
    let c = client(&[
        ("/api/status", status()),
        (LOGIN, session()),
        ("/api/user/auth/refresh", fresh),
    ]);
    let _auth = login(&c).await;
    let old = c.desktop_session().unwrap();
    let (mut a, mut b) = (old.clone(), old.clone());
    let (one, two) = tokio::join!(c.refresh_session(&mut a), c.refresh_session(&mut b));
    one.unwrap();
    two.unwrap();
    assert!(a == b && a != old);
    c.persist_session_result(c.store.as_ref(), &a, Ok(()))
        .unwrap();
    c.persist_session_result(c.store.as_ref(), &old, Ok(()))
        .unwrap();
    assert!(c.desktop_session().unwrap() == a);
    assert!(c.replies.lock().unwrap().is_empty());
}

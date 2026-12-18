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
        auth.logout(&c, false).await.unwrap().remote,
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

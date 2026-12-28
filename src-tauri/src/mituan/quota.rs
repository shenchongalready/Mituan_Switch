//! One authenticated managed-subscriptions snapshot for the account, cards and tray.
//! Pool reads coalesce independently of radar and ledger queries.
use super::*;
use crate::provider::{UsageData, UsageResult};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

pub(crate) const TEMPLATE: &str = "mituan_pool";
const TTL: Duration = Duration::from_secs(60);

pub(super) fn script() -> Value {
    json!({"enabled":true, "language":"javascript", "code":"", "templateType":TEMPLATE, "autoQueryInterval":5})
}

// Never resave provider settings, live files or the current selection for a metadata upgrade.
pub(crate) fn backfill(state: &AppState) -> Result<usize> {
    let enabled = crate::scope::enabled_apps()
        .map(|a| a.as_str().to_owned())
        .collect::<Vec<_>>();
    let db = state.db.conn.lock().map_err(|_| "数据库正忙")?;
    db.execute(
        "UPDATE providers SET meta=json_set(meta,'$.usage_script',json(?1))
        WHERE id GLOB 'mituan-device-[0-9]*' AND json_valid(meta)
        AND app_type IN (SELECT value FROM json_each(?2))
        AND json_type(meta)='object' AND json_extract(meta,'$.usage_script') IS NULL",
        [script().to_string(), json!(enabled).to_string()],
    )
    .map_err(err)
}

type Rows = AccountResult<(i64, Value)>;
#[derive(Default)]
pub(super) struct Cache(Option<(Instant, Rows)>);

impl Cache {
    fn get(&self) -> Option<Rows> {
        let (time, rows) = self.0.as_ref()?;
        let ttl = if rows.is_ok() {
            TTL
        } else {
            Duration::from_secs(10)
        };
        (time.elapsed() < ttl).then(|| rows.clone())
    }
}

fn unavailable(message: &str) -> UsageResult {
    UsageResult {
        success: true,
        error: None,
        data: Some(vec![UsageData {
            plan_name: None,
            pace_window: Default::default(),
            used: None,
            total: None,
            remaining: None,
            remaining_kind: None,
            unit: None,
            extra: None,
            is_valid: Some(false),
            invalid_message: Some(message.into()),
        }]),
    }
}

fn summary(snapshot: &Rows, app: &AppType, id: &str) -> UsageResult {
    let (owner, rows) = match snapshot {
        Ok(pair) => pair,
        Err(e) if gate::lost_session(*e) => return unavailable("请登录米团账号"),
        Err(_) => return unavailable("额度查询失败"),
    };
    let prefix = format!("{}{}-", tag(*owner), app.as_str());
    let Some(pool) = rows.as_array().into_iter().flatten().find(|p| {
        matches!((p["pool_type"].as_str(), p["plan_id"].as_str()),
            (Some(kind), Some(plan)) if id == format!("{prefix}{kind}-{plan}"))
    }) else {
        return unavailable("号池未授权");
    };
    match pool["status"].as_str() {
        Some("paused" | "expired" | "cancelled") => return unavailable("号池已停用"),
        Some("pending") => return unavailable("额度待发放"),
        Some("active" | "exhausted") => (),
        _ => return unavailable("号池状态未知"),
    }
    if pool["authorized"] != true {
        return unavailable("号池未授权");
    }
    let (Some(total), Some(used), Some(left)) = (
        pool["total_quota"].as_f64(),
        pool["used_quota"].as_f64(),
        pool["remaining_quota"].as_f64(),
    ) else {
        return unavailable("额度查询失败");
    };
    // Keep amounts in raw quota units and reset_at in Unix seconds for poolQuotaLine.
    let mut display = json!({});
    for k in [
        "reset_at",
        "quota_per_unit",
        "quota_display_type",
        "usd_exchange_rate",
        "custom_currency_symbol",
        "custom_currency_exchange_rate",
    ] {
        display[k] = pool[k].clone();
    }
    UsageResult {
        success: true,
        error: None,
        data: Some(vec![UsageData {
            plan_name: pool["title"].as_str().map(str::to_owned),
            pace_window: Default::default(),
            used: Some(used.max(0.)),
            total: Some(total.max(0.)),
            remaining: (total > 0.).then_some(left),
            remaining_kind: None,
            unit: Some("额度单位".into()),
            extra: Some(display.to_string()),
            is_valid: Some(true),
            invalid_message: None,
        }]),
    }
}

pub(super) fn clear(account: &Account) {
    account.2.lock().unwrap_or_else(|e| e.into_inner()).0 = None;
}

// Only read IDs, never retrieve provider settings or keys to refresh other cards.
fn card_ids(state: &AppState) -> Result<Vec<(String, String)>> {
    let db = state.db.conn.lock().map_err(|_| "数据库正忙")?;
    let mut stmt = db
        .prepare("SELECT app_type,id FROM providers WHERE id GLOB 'mituan-device-*'")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

pub(super) async fn snapshot(
    app: &tauri::AppHandle,
    state: &AppState,
    account: &Account,
    client: &Client,
) -> Rows {
    let start = Instant::now();
    let _flight = account.3.lock().await;
    let waited = WAIT_MS.try_with(|v| *v).unwrap_or(0) + start.elapsed().as_millis();
    if let Some(rows) = account.2.lock().unwrap_or_else(|e| e.into_inner()).get() {
        return rows;
    }
    let rows: Rows = WAIT_MS
        .scope(waited, async {
            let owner = client.owner()?.ok_or(AccountError::Unauthorized)?;
            Ok((owner, json!(client.display_pools().await?)))
        })
        .await;
    account.2.lock().unwrap_or_else(|e| e.into_inner()).0 = Some((Instant::now(), rows.clone()));
    for (name, id) in card_ids(state).unwrap_or_default() {
        let Ok(tool) = name.parse::<AppType>() else {
            continue;
        };
        if !crate::scope::app_enabled(&tool) {
            continue;
        }
        let data = summary(&rows, &tool, &id);
        let _ = app.emit_to(
            "main",
            "usage-cache-updated",
            json!({"kind":"script","appType":name,"providerId":id,"data":data}),
        );
        state.usage_cache.put_script(tool, id, data);
    }
    if let Ok((_, pools)) = &rows {
        let _ = app.emit_to("main", "mituan-pools-updated", pools);
    }
    crate::tray::schedule_tray_refresh(app);
    rows
}

pub(crate) async fn query(
    app: &tauri::AppHandle,
    state: &AppState,
    tool: &AppType,
    id: &str,
) -> UsageResult {
    let account = app.state::<Account>();
    let start = Instant::now();
    let _session = account.read().await;
    if !reserved(id) || !supported(tool) {
        return unavailable("号池未授权");
    }
    if !gate::account_allowed("pools") {
        return unavailable(if gate::locked() {
            "请登录米团账号"
        } else {
            "离线，无法查询额度"
        });
    }
    let rows = WAIT_MS
        .scope(
            start.elapsed().as_millis(),
            snapshot(app, state, &account, account.client()),
        )
        .await;
    if let Err(error) = rows {
        gate::sync(app, "pools", &Err(error));
    }
    summary(&rows, tool, id)
}

// An imported or stale local pointer can leave the tray without a selected row.
// Recover only a unique live endpoint + credential match, never mutate selection.
pub(crate) fn claude_direct<'a>(
    providers: impl Iterator<Item = &'a Provider>,
    live: &Value,
) -> Option<String> {
    let env = &live["env"];
    let token = env["ANTHROPIC_AUTH_TOKEN"]
        .as_str()
        .filter(|s| !s.trim().is_empty())?;
    let url = env["ANTHROPIC_BASE_URL"]
        .as_str()
        .filter(|s| !s.trim().is_empty())?;
    if env["ANTHROPIC_API_KEY"]
        .as_str()
        .is_some_and(|s| !s.is_empty())
    {
        return None;
    }
    let mut matches = providers.filter(|p| {
        let stored = &p.settings_config["env"];
        stored["ANTHROPIC_AUTH_TOKEN"] == token && stored["ANTHROPIC_BASE_URL"] == url
    });
    let first = matches.next()?;
    matches.next().is_none().then(|| first.id.clone())
}

#[cfg(test)]
mod tests {
    use super::super::tests::pool;
    use super::*;
    fn card(tool: &AppType) -> Provider {
        make_card(tool, 7, &pool(true), &Secret::new("dummy")).unwrap()
    }
    fn line(rows: Rows) -> UsageData {
        summary(&rows, &AppType::Claude, &card(&AppType::Claude).id)
            .data
            .unwrap()
            .remove(0)
    }
    #[test]
    fn all_tools_use_same_pool_not_provider_secrets() {
        let rows = Ok((7, json!([pool(true), pool(false)])));
        let mut count = 0;
        for a in TOOLS {
            for g in [true, false] {
                if !extended::supports(&a, if g { "gpt" } else { "claude" }) {
                    continue;
                }
                let p = make_card(&a, 7, &pool(g), &Secret::new("dummy")).unwrap();
                let script = p.meta.unwrap().usage_script.unwrap();
                assert_eq!(script.template_type.as_deref(), Some(TEMPLATE));
                assert!(script.enabled && script.api_key.is_none() && script.code.is_empty());
                assert_eq!(script.auto_query_interval, Some(5));
                let data = summary(&rows, &a, &p.id).data.unwrap().remove(0);
                assert_eq!(
                    (data.total, data.used, data.remaining),
                    (Some(10.), Some(2.), Some(8.))
                );
                assert_eq!(data.plan_name.as_deref(), Some("pool"));
                assert!(!data.extra.unwrap().contains("dummy"));
                count += 1;
            }
        }
        assert_eq!(count, 25)
    }
    #[test]
    fn entitlement_errors_never_become_zero() {
        let mut paused = pool(true);
        paused.status = "paused";
        paused.authorized = false;
        let mut denied = pool(true);
        denied.authorized = false;
        let mut pending = pool(true);
        pending.status = "pending";
        pending.total_quota = 0;
        for (rows, msg) in [
            (Ok((7, json!([paused]))), "号池已停用"),
            (Ok((7, json!([pending]))), "额度待发放"),
            (Ok((7, json!([denied]))), "号池未授权"),
            (Ok((8, json!([pool(true)]))), "号池未授权"),
            (Ok((7, json!([]))), "号池未授权"),
            (Err(AccountError::Network), "额度查询失败"),
            (Err(AccountError::Unauthorized), "请登录米团账号"),
        ] {
            let data = line(rows);
            assert_eq!(data.invalid_message.as_deref(), Some(msg));
            assert_eq!(data.remaining, None);
            assert_eq!(data.total, None);
        }
    }
    #[test]
    fn unlimited_and_exhausted_are_distinct() {
        for total in [-1, 0, 10] {
            let mut p = pool(true);
            p.reset_at = 1234567890;
            p.total_quota = total;
            p.remaining_quota = 0;
            if total > 0 {
                p.status = "exhausted"
            }
            let d = line(Ok((7, json!([p]))));
            assert_eq!(d.remaining, (total > 0).then_some(0.));
            assert_eq!(
                serde_json::from_str::<Value>(&d.extra.unwrap()).unwrap()["reset_at"],
                1234567890
            );
        }
    }
    #[test]
    fn cache_expires_and_is_cleared_on_session_change() {
        let account = Account::default();
        let mut cache = account.2.lock().unwrap();
        cache.0 = Some((Instant::now(), Ok((7, json!([pool(true)])))));
        assert_eq!(cache.get().unwrap().unwrap().0, 7);
        cache.0.as_mut().unwrap().0 -= Duration::from_secs(61);
        assert!(cache.get().is_none());
        cache.0 = Some((Instant::now(), Err(AccountError::Network)));
        assert!(cache.get().unwrap().is_err());
        drop(cache);
        clear(&account);
        assert!(account.2.lock().unwrap().get().is_none());
    }
    #[test]
    fn metadata_backfill_once_without_touching_live_or_current() {
        let s = AppState::new(std::sync::Arc::new(crate::Database::memory().unwrap()));
        let id = card(&AppType::Claude).id;
        for who in [&id, "user-card"] {
            s.db.conn.lock().unwrap().execute("INSERT INTO providers (id,app_type,name,settings_config,meta,is_current) VALUES (?1,'claude','name','{}','{\"foo\":42}',1)",[who]).unwrap();
        }
        assert_eq!(backfill(&s).unwrap(), 1);
        assert_eq!(backfill(&s).unwrap(), 0);
        for who in [&id, "user-card"] {
            let meta:String=s.db.conn.lock().unwrap().query_row("SELECT meta FROM providers WHERE id=?1 AND is_current=1 AND settings_config='{}'",[who],|r|r.get(0)).unwrap();
            let v: Value = serde_json::from_str(&meta).unwrap();
            assert_eq!(v["foo"], 42);
            assert_eq!(v["usage_script"] == script(), who == id);
        }
    }
    #[test]
    fn direct_claude_requires_one_exact_match() {
        let p = card(&AppType::Claude);
        let mut live = p.settings_config.clone();
        live["model"] = json!("member-choice");
        assert_eq!(claude_direct([&p].into_iter(), &live), Some(p.id.clone()));
        assert_eq!(claude_direct([&p, &p].into_iter(), &live), None);
        live["env"]["ANTHROPIC_BASE_URL"] = json!("https://elsewhere.invalid");
        assert_eq!(claude_direct([&p].into_iter(), &live), None);
        live = p.settings_config.clone();
        live["env"]["ANTHROPIC_AUTH_TOKEN"] = json!("other");
        assert_eq!(claude_direct([&p].into_iter(), &live), None);
    }
}

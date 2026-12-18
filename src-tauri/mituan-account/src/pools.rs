//! 桌面权益只从本人托管订阅读取。登录、读额度、签发和停用是独立操作。
use crate::{
    ApiError, Client, Result, Session,
    session_store::store_error,
    tokens::validate_key,
    transport::{incompatible, integer, text},
};
use credentials::{AccountRef, DeviceBinding, Kind, Secret, Tool, account_entry, device_binding};
use reqwest::Method;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const MANAGED: &str = "/api/subscription/self/managed";
#[derive(Serialize)]
pub struct PoolView {
    pub plan_id: Option<String>,
    pub pool_type: &'static str,
    pub title: String,
    pub bundles: Vec<String>,
    pub status: &'static str,
    pub reset_at: i64,
    pub total_quota: i64,
    pub used_quota: i64,
    pub remaining_quota: i64,
    pub remaining_percent: Option<f64>,
    pub allowed_models: Vec<String>,
    pub authorized: bool,
}

struct Pool {
    view: PoolView,
    group: String,
    bundle: String,
    subscription: i64,
}

fn refused() -> ApiError {
    ApiError::Rejected("请检查当前计划的授权或设备令牌".into())
}

fn parse_pool(item: &Value) -> Result<Pool> {
    let status = match text(item, "status", MANAGED)? {
        "active" => "active",
        "exhausted" => "exhausted",
        "paused" => "paused",
        "pending" => "pending",
        "expired" => "expired",
        "cancelled" => "cancelled",
        _ => "unknown",
    };
    let group = item["group"].as_str().unwrap_or_default().to_owned();
    let bundle = item["bundle_id"].as_str().unwrap_or_default().to_owned();
    let bundles: Vec<String> = serde_json::from_value(item["bundles"].clone()).unwrap_or_default();
    let subscription = item["subscription_id"].as_i64().unwrap_or_default();
    let plan_id = item["plan_id"]
        .as_i64()
        .filter(|id| *id > 0)
        .map(|id| id.to_string());
    let pool_type = match item["pool_type"].as_str() {
        Some("gpt") => "gpt",
        Some("claude") => "claude",
        _ => "unknown",
    };
    let mut models: Vec<String> =
        serde_json::from_value(item["allowed_models"].clone()).unwrap_or_default();
    if models.len() > 64
        || models.iter().enumerate().any(|(i, m)| {
            m.is_empty()
                || m.len() > 128
                || models[..i].contains(m)
                || !m
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        })
    {
        models.clear();
    }
    let reset_at = integer(item, "reset_at", MANAGED)?;
    let total = integer(item, "total_quota", MANAGED)?;
    let used = integer(item, "used_quota", MANAGED)?;
    let remaining = integer(item, "remaining_quota", MANAGED)?;
    if remaining < 0 || reset_at < 0 {
        return Err(incompatible(MANAGED, "quota/reset"));
    }
    let remaining_percent = (total > 0 && matches!(status, "active" | "exhausted"))
        .then(|| (remaining as f64 * 100.0 / total as f64).clamp(0.0, 100.0));
    // 额度和重置窗口由网关逐请求判断。首份额度尚未发放时只接受服务端明确的计划授权。
    let authorized = plan_id.is_some()
        && item["desktop_authorized"].as_bool().unwrap_or(false)
        && ((matches!(status, "active" | "exhausted") && subscription > 0)
            || (status == "pending" && item["desktop_authorized"] == true))
        && pool_type != "unknown"
        && !bundle.trim().is_empty()
        && bundles.len() == 1
        && !matches!(group.as_str(), "" | "auto" | "default")
        && group.trim() == group
        && !group.chars().any(char::is_control)
        && group.len() <= 64;
    Ok(Pool {
        group,
        bundle,
        subscription,
        view: PoolView {
            plan_id,
            pool_type,
            status,
            reset_at,
            bundles,
            title: text(item, "title", MANAGED)?.into(),
            total_quota: total,
            used_quota: used,
            remaining_quota: remaining,
            remaining_percent,
            allowed_models: models,
            authorized,
        },
    })
}

// 完整设备 UUID 参与摘要，不泄露账号、设备名或内部的计费分组。
pub(crate) fn token_name(device: &str, user: i64, tool: Tool, plan: i64, bundle: &str) -> String {
    let digest = Sha256::digest(format!("mituan-v1/{device}/{user}/{plan}/{bundle}"));
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    format!(
        "mt-{}-{}",
        tool.pool_type(),
        URL_SAFE_NO_PAD.encode(&digest[..18])
    )
}

impl Client {
    fn desktop_session(&self) -> Result<Session> {
        self.load_session(self.store.as_ref())?
            .ok_or(ApiError::Unauthorized)
    }

    async fn pools(&self, s: &mut Session) -> Result<Vec<Pool>> {
        let result = self
            .panel_request(s, Method::GET, MANAGED, None)
            .await
            .and_then(|r| {
                r.success(MANAGED)?;
                r.body["data"]
                    .as_array()
                    .ok_or_else(|| incompatible(MANAGED, "data"))?
                    .iter()
                    .map(parse_pool)
                    .collect::<Result<Vec<_>>>()
            });
        let mut pools = self.persist_session_result(self.store.as_ref(), s, result)?;
        // 一个桌面会话只支持一辆车，每款工具只有一个绑定槽。
        let unique: Vec<_> = pools
            .iter()
            .enumerate()
            .map(|(i, pool)| {
                pools.iter().enumerate().all(|(j, p)| {
                    i == j
                        || (pool.bundle == p.bundle
                            && !pool.bundle.is_empty()
                            && pool.view.plan_id != p.view.plan_id
                            && pool.group != p.group
                            && (pool.subscription == 0 || pool.subscription != p.subscription)
                            && pool.view.pool_type != p.view.pool_type)
                })
            })
            .collect();
        for (pool, ok) in pools.iter_mut().zip(unique) {
            pool.view.authorized &= ok;
        }
        Ok(pools)
    }

    pub(crate) fn binding(
        &self,
        account: &AccountRef,
        tool: Tool,
    ) -> Result<Option<DeviceBinding>> {
        device_binding(self.store.as_ref(), account, tool).map_err(|_| store_error())
    }

    pub(crate) fn save_binding(&self, account: &AccountRef, b: &DeviceBinding) -> Result<()> {
        let json = serde_json::to_string(b).map_err(|_| store_error())?;
        self.store
            .put(
                &account_entry(account, Kind::DeviceBinding(b.tool)),
                &Secret::new(json),
            )
            .map_err(|_| store_error())
    }

    pub fn owner(&self) -> Result<Option<i64>> {
        Ok(credentials::current_account(self.store.as_ref())
            .map_err(|_| store_error())?
            .map(|a| a.user_id))
    }
    pub async fn list(&self) -> Result<Vec<PoolView>> {
        let mut s = self.desktop_session()?;
        Ok(self
            .pools(&mut s)
            .await?
            .into_iter()
            .map(|p| p.view)
            .collect())
    }
    pub async fn bill(&self, plan: &str) -> Result<Bill> {
        let mut s = self.desktop_session()?;
        let p = self
            .pools(&mut s)
            .await?
            .into_iter()
            .find(|p| p.view.plan_id.as_deref() == Some(plan) && !p.group.is_empty())
            .ok_or_else(refused)?;
        let mut uri = self.server_url()?;
        uri.set_path("/api/subscription/self/usage");
        uri.query_pairs_mut().append_pair("group", &p.group);
        let url = &format!("{}?{}", uri.path(), uri.query().unwrap_or_default());
        let result = self
            .panel_request(&mut s, Method::GET, url, None)
            .await
            .and_then(|r| {
                let bill: Bill = serde_json::from_value(r.data(url)?.clone())
                    .map_err(|_| incompatible(url, "ledger"))?;
                if bill.group != p.group {
                    return Err(refused());
                }
                Ok(bill)
            });
        self.persist_session_result(self.store.as_ref(), &s, result)
    }
    /// Stop only the two bindings in this account's local credential service.
    /// Local restoration must finish first. Keep the session on partial failure.
    pub(crate) async fn retire_bound_tokens(&self, user: i64) -> Result<()> {
        let _guard = self.helper_lock.lock().await;
        let account = self.account(user)?;
        for tool in Tool::ALL {
            let Some(mut binding) = self.binding(&account, tool)? else {
                continue;
            };
            if binding.disabled {
                continue;
            }
            let mut session = self.desktop_session()?;
            if session.user_id != user || self.owner()? != Some(user) {
                return Err(ApiError::SessionChanged);
            }
            let id = binding.token_id;
            let matches = |v: &Value| {
                v["id"] == id
                    && v["user_id"] == user
                    && v["name"] == binding.name
                    && v["group"] == binding.group
            };
            let get = format!("/api/token/{id}");
            let check = self
                .panel_request(&mut session, Method::GET, &get, None)
                .await
                .and_then(|response| {
                    let row = response.data(&get)?;
                    if !matches(row) {
                        return Err(refused());
                    }
                    integer(row, "status", &get)
                });
            let status = self.persist_session_result(self.store.as_ref(), &session, check)?;
            if status != 2 {
                let put = "/api/token/?status_only=true";
                let result = self
                    .panel_request(
                        &mut session,
                        Method::PUT,
                        put,
                        Some(json!({"id":id,"status":2})),
                    )
                    .await
                    .and_then(|response| {
                        let row = response.data(put)?;
                        if !matches(row) || row["status"] != 2 {
                            return Err(refused());
                        }
                        Ok(())
                    });
                self.persist_session_result(self.store.as_ref(), &session, result)?;
            }
            binding.disabled = true;
            self.save_binding(&account, &binding)?;
        }
        Ok(())
    }

    pub async fn provision(
        &self,
        user: i64,
        plan_id: &str,
        device: &str,
        expected: &[String],
    ) -> Result<(PoolView, Secret)> {
        let _guard = self.helper_lock.lock().await;
        if device.len() != 32 || !device.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(refused());
        }
        let mut s = self.desktop_session()?;
        let pools = self.pools(&mut s).await?;

        if s.user_id != user {
            return Err(ApiError::SessionChanged);
        }
        let pool = pools
            .into_iter()
            .find(|p| p.view.authorized && p.view.plan_id.as_deref() == Some(plan_id))
            .ok_or_else(refused)?;
        if expected.is_empty() || pool.view.allowed_models != expected {
            return Err(refused());
        }
        let tool = match pool.view.pool_type {
            "gpt" => Tool::Codex,
            "claude" => Tool::Claude,
            _ => return Err(refused()),
        };
        let plan = plan_id.parse::<i64>().map_err(|_| refused())?;
        let account = self.account(s.user_id)?;
        let existing = self.binding(&account, tool)?;
        // A retired device key may still exist in a backup. Never re-enable or fetch it.
        // Derive a stable successor name so a lost create response is safe to retry.
        let generation = existing
            .as_ref()
            .map_or(0, |b| if b.disabled { b.token_id } else { b.generation });
        let seed = if generation == 0 {
            device.to_owned()
        } else {
            format!("{device}/after/{generation}")
        };
        let name = token_name(&seed, s.user_id, tool, plan, &pool.bundle);
        let existing = existing.filter(|b| !b.disabled);
        if existing
            .as_ref()
            .is_some_and(|b| b.name != name || b.plan_id != plan || b.group != pool.group)
        {
            return Err(refused());
        }

        let saved = existing.map(|b| b.token_id);
        let lookup = self
            .find_helper(&mut s, &name, &pool.group, saved, true)
            .await;
        let lookup = self.persist_session_result(self.store.as_ref(), &s, lookup);
        let token = match lookup? {
            Some(token) => token,
            None if saved.is_some() => return Err(ApiError::TokenDisabled),
            None => {
                let url = "/api/token/";
                let body = json!({
                    "name":name,"group":pool.group,"expired_time":-1,"unlimited_quota":true,"remain_quota":0,
                    "model_limits_enabled":false,"model_limits":"","cross_group_retry":false,
                    "allow_ips":"","allow_user_quota_query":false
                });
                let created = self
                    .panel_request(&mut s, Method::POST, url, Some(body))
                    .await
                    .and_then(|r| r.success(url));
                self.persist_session_result(self.store.as_ref(), &s, created)?;
                let found = self
                    .find_helper(&mut s, &name, &pool.group, None, true)
                    .await;
                self.persist_session_result(self.store.as_ref(), &s, found)?
                    .ok_or_else(refused)?
            }
        };
        if token.limited || token.id == generation {
            return Err(refused());
        }
        self.save_binding(
            &account,
            &DeviceBinding {
                tool,
                plan_id: plan,
                token_id: token.id,
                name,
                group: pool.group,
                disabled: false,
                generation,
                limited: false,
            },
        )?;
        let url = format!("/api/token/{}/key", token.id);
        let result = self
            .panel_request(&mut s, Method::POST, &url, None)
            .await
            .and_then(|r| {
                let key = Secret::new(text(r.data(&url)?, "key", &url)?);
                validate_key(&key)?;
                Ok(key)
            });
        let key = self.persist_session_result(self.store.as_ref(), &s, result)?;
        Ok((pool.view, key))
    }
}
#[derive(Serialize, serde::Deserialize)]
pub struct Bill {
    group: String,
    pub total_quota: i64,
    pub used_quota: i64,
    #[serde(default)]
    pub details_unavailable: bool,
    pub models: Option<Vec<ModelBill>>,
    pub days: Option<Vec<DayBill>>,
    pub unattributed_quota: i64,
    pub over_attributed_quota: i64,
}
#[derive(Serialize, serde::Deserialize)]
pub struct ModelBill {
    model: String,
    quota: i64,
    count: i64,
}
#[derive(Serialize, serde::Deserialize)]
pub struct DayBill {
    start: i64,
    quota: i64,
}

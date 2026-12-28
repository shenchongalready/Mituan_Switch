//! Non-activating branch of first_login::load. Keep keys in the pending rows only.
use super::*;

#[derive(Default, Debug, serde::Serialize)]
pub(super) struct Summary {
    enabled: Vec<Value>,
    updated: Vec<Value>,
    skipped: Vec<Value>,
    conflicts: Vec<Value>,
    restart_tools: Vec<String>,
}

type Checked<T> = std::result::Result<T, Problem>;
type Problem = (&'static str, &'static str, bool, String);
const CHANGED: &str = "已保留现有配置。请先备份工具配置，在工具页切到自己的卡片，再到米团账号点「同步全部卡片」。同步成功后，请回到工具页切回米团卡片。没有其他卡片或仍有冲突时，请联系管理员，不要发送密钥。";
fn conflict(why: impl Into<String>) -> Problem {
    ("conflict", "CARD_CONFLICT", false, why.into())
}
fn defer() -> Problem {
    (
        "deferred",
        "MODE_UNSETTLED",
        false,
        "无法确认当前模式或路由名单，请先在工具页检查路由和聚合状态，待操作完成后再同步。".into(),
    )
}
fn failed() -> Problem {
    (
        "failed",
        "CARD_WRITE_FAILED",
        true,
        "未能保存并核实卡片，请检查配置文件和写入权限后重试。".into(),
    )
}
fn restore_failed() -> Problem {
    (
        "failed",
        "RESTORE_FAILED",
        false,
        additive::UNDO_FAILED.into(),
    )
}
fn skip(code: &'static str, reason: &str) -> Problem {
    ("skipped", code, false, reason.into())
}

impl Summary {
    fn issue(&mut self, mut item: Value, (status, code, retryable, reason): Problem) {
        item["status"] = json!(status);
        item["code"] = json!(code);
        item["retryable"] = json!(retryable);
        item["reason"] = json!(reason);
        if status == "conflict" {
            self.conflicts.push(item)
        } else {
            self.skipped.push(item)
        }
    }
}

struct Card {
    app: AppType,
    plan: String,
    item: Value,
    old: Option<Provider>,
    row: Provider,
    restart: bool,
    models: Vec<String>,
    reset_model: bool,
    selection: Selection,
}

#[derive(Default)]
pub(super) struct Plan {
    pub summary: Summary,
    pending: Vec<Card>,
    ready: Vec<Card>,
}

impl Plan {
    pub fn empty(&self) -> bool {
        self.pending.is_empty()
    }
    pub fn needs(&self, plan: &str) -> bool {
        self.pending.iter().any(|c| c.plan == plan)
    }

    pub fn prepare(s: &AppState, owner: i64, installed: &[AppType], pools: &[PoolView]) -> Self {
        let mut plan = Self::default();
        for app in CARD_TOOLS {
            let name = app.as_str();
            let tool = json!({"app":name});
            if !crate::scope::app_enabled(&app) {
                plan.summary.issue(tool, skip("APP_DISABLED", DISABLED));
                continue;
            }
            if !installed.contains(&app) {
                plan.summary
                    .issue(tool, skip("NOT_INSTALLED", "未检测到安装，安装后再同步。"));
                continue;
            }
            let Ok(rows) = s.db.get_all_providers(&app) else {
                plan.summary.issue(tool, failed());
                continue;
            };
            // Missing from a successful entitlement response ≠ permission to delete.
            let prefix = format!("{}{name}-", tag(owner));
            for id in rows.keys().filter_map(|id| id.strip_prefix(&prefix)) {
                if let Some((kind, num)) = id.split_once('-') {
                    if extended::supports(&app, kind)
                        && num.parse::<u64>().is_ok()
                        && !pools
                            .iter()
                            .any(|p| p.pool_type == kind && p.plan_id.as_deref() == Some(num))
                    {
                        plan.summary.issue(json!({"app":name,"pool_type":kind,"plan_id":num,"pool_title":if kind=="gpt"{"GPT"}else{"MiniMax"}}),
                          skip("POOL_MISSING","当前权益中没有此计划，旧卡片已保留。"));
                    }
                }
            }
            if pools.is_empty() && !rows.keys().any(|id| id.starts_with(&prefix)) {
                plan.summary
                    .issue(tool, skip("NO_POOLS", "当前账号暂无号池。"));
            }
            for p in pools {
                let item = json!({"app":name,"pool_title":p.title,"pool_type":p.pool_type,"plan_id":p.plan_id,"model":p.allowed_models.first()});
                let check = || {
                    if p.status == "paused" {
                        return Err(skip("POOL_PAUSED", "号池暂停，已有卡片保留。"));
                    }
                    if !p.authorized
                        || !matches!(p.status, "active" | "pending" | "exhausted")
                        || p.plan_id.is_none()
                    {
                        return Err(skip("POOL_UNAUTHORIZED", "号池未授权，已有卡片保留。"));
                    }
                    if !extended::supports(&app, p.pool_type) {
                        return Err(skip("UNSUPPORTED_POOL", "该工具暂不支持此号池。"));
                    }
                    let row = make_card(&app, owner, p, &Secret::new("preview"))
                        .map_err(|_| skip("MODELS_UNAVAILABLE", "模型暂不可用，已有卡片保留。"))?;
                    let old = rows.get(&row.id).cloned();
                    let mut card = Card {
                        app: app.clone(),
                        plan: p.plan_id.clone().ok_or_else(failed)?,
                        item: item.clone(),
                        old,
                        row,
                        restart: false,
                        models: p.allowed_models.clone(),
                        reset_model: false,
                        selection: selection(s, &app)?,
                    };
                    if additive::APPS.contains(&app) {
                        additive::Batch::sync(s, &app, std::slice::from_ref(&card.row))
                            .map_err(conflict)?;
                    } else {
                        if let Some(old) = &card.old {
                            if !extended::owned(s, old).map_err(|_| conflict(CHANGED))?
                                && !legacy(&app, owner, old, p)
                            {
                                return Err(conflict(CHANGED));
                            }
                        }
                        card.check(s, &app, false)?;
                    }
                    Ok(card)
                };
                match check() {
                    Ok(c) => plan.pending.push(c),
                    Err(e) => plan.summary.issue(item, e),
                }
            }
        }
        plan
    }
    pub fn failed(&mut self, p: &PoolView, error: AccountError) {
        let retry = matches!(
            error,
            AccountError::Network | AccountError::RateLimited | AccountError::Rejected
        );
        self.pending.retain(|c| {
            if Some(&c.plan) != p.plan_id.as_ref() {
                return true;
            }
            let mut item = c.item.clone();
            item["cause"] = json!(error)["code"].clone();
            self.summary.issue(
                item,
                (
                    "failed",
                    "PROVISION_FAILED",
                    retry,
                    "设备令牌未就绪，已保留该池卡片。请检查网络、授权及设备令牌状态。".into(),
                ),
            );
            false
        });
    }
    pub fn supply(&mut self, owner: i64, p: &PoolView, actual: &PoolView, key: &Secret) {
        if actual.plan_id != p.plan_id
            || actual.pool_type != p.pool_type
            || actual.allowed_models != p.allowed_models
            || !actual.authorized
        {
            return self.failed(p, AccountError::PoolUnavailable);
        }
        let mut rest = vec![];
        for mut c in self.pending.drain(..) {
            if Some(&c.plan) != p.plan_id.as_ref() {
                rest.push(c);
                continue;
            }
            match make_card(&c.app, owner, actual, key) {
                Ok(row) if row.name == c.row.name && row.id == c.row.id => {
                    c.row = row;
                    self.ready.push(c);
                }
                _ => self.summary.issue(
                    c.item,
                    skip("POOL_CHANGED", "号池已变化，请刷新后重新同步。"),
                ),
            }
        }
        self.pending = rest;
    }
    pub fn finish(mut self, s: &AppState) -> Summary {
        for a in CARD_TOOLS {
            let (mut cards, remaining): (Vec<_>, Vec<_>) =
                self.ready.into_iter().partition(|c| c.app == a);
            self.ready = remaining;
            if cards.is_empty() {
                continue;
            }
            let result = commit_tool(s, &a, &mut cards);
            for c in cards {
                let changed = c.changed();
                let mut v = c.item;
                if let Err(ref why) = result {
                    self.summary.issue(v, why.clone());
                    continue;
                }
                let (status, code) = if !changed {
                    ("unchanged", "UP_TO_DATE")
                } else if c.old.is_none() {
                    ("created", "CARD_CREATED")
                } else {
                    ("updated", "CARD_UPDATED")
                };
                v["status"] = json!(status);
                v["code"] = json!(code);
                v["retryable"] = json!(false);
                v["mituan_card_name"] = json!(c.row.name);
                v["restart_required"] = json!(c.restart);
                if c.reset_model {
                    v["reason"] = json!(format!("模型已恢复为 {}", c.models[0]));
                    v["model_restored"] = json!(true);
                }
                if c.restart
                    && self.summary.restart_tools.last().map(String::as_str) != Some(a.as_str())
                {
                    self.summary.restart_tools.push(a.as_str().into());
                }
                self.summary.updated.push(v);
            }
        }
        self.summary
    }
}

// A proxy contract hash may change. The direct card, proxy target and stack selection may not.
#[derive(Default, PartialEq)]
struct Selection {
    direct: Option<String>,
    route: Option<String>,
    stack: Option<Vec<String>>,
}

fn selection(s: &AppState, a: &AppType) -> Checked<Selection> {
    if a.spec().additive {
        return Ok(Selection::default());
    }
    let store = DeviceStore::for_device();
    // state::load recovers corrupt files as empty. A sync must not assume direct mode.
    let state: state::LiveState = match std::fs::read(store.state_path()) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| defer())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Default::default(),
        Err(_) => return Err(defer()),
    };
    let live = state.apps.get(a.as_str()).cloned().unwrap_or_default();
    let mode = live.mode_state();
    if live.pending.is_some() {
        return Err(defer());
    }
    if mode.is_proxy() {
        let route = mode.proxy_route.as_deref().ok_or_else(defer)?;
        if !mode.attached
            || !s.db.provider_exists(route, a).unwrap_or(false)
            || (live.stack.enabled
                && (!live.stack.is_member(route)
                    || live
                        .stack
                        .members
                        .iter()
                        .any(|id| !s.db.provider_exists(id, a).unwrap_or(false))))
            || (*a != AppType::ClaudeDesktop && !s.proxy_service.live_has_proxy_placeholder(a))
        {
            return Err(defer());
        }
    } else if mode.attached || s.proxy_service.live_has_proxy_placeholder(a) {
        return Err(defer());
    }
    Ok(Selection {
        direct: current::provider_for(&s.db, a, Purpose::Direct).map_err(|_| defer())?,
        route: mode.is_proxy().then_some(mode.proxy_route).flatten(),
        stack: live.stack.enabled.then_some(live.stack.members),
    })
}

// Only the CLI's selected model may differ before a direct update. Always
// verify the published configuration strictly afterwards, including the model.
fn model_delta(a: &AppType, row: &Provider) -> Checked<Option<String>> {
    use crate::{codex_config as codex, live::project::claude::ClaudeProjection};
    let config = &row.settings_config;
    let changed = || conflict(CHANGED);
    if *a == AppType::OpenCode {
        return crate::opencode_config::get_providers()
            .is_ok_and(|map| map.get(&row.id) == Some(config))
            .then_some(None)
            .ok_or_else(changed);
    }
    let mut live = if *a == AppType::Codex {
        codex::read_codex_live_settings()
    } else {
        ProviderService::read_live_settings(a.clone())
    }
    .map_err(|_| changed())?;
    let mut choice = None;
    let matches = match a {
        AppType::Claude => {
            let mut current = ClaudeProjection::of(&live);
            let expected = ClaudeProjection::of(config);
            // Mituan defines the Claude default in env. /model adds a top-level override.
            if let Some(model) = current.top.remove("model") {
                choice = Some(model.as_str().ok_or_else(changed)?.to_owned());
            }
            current == expected
        }
        AppType::Codex => {
            let text = live["config"].as_str().ok_or_else(changed)?;
            let old = config["config"].as_str().ok_or_else(changed)?;
            let model = codex::codex_top_level_model(text).ok_or_else(changed)?;
            if Some(&model) != codex::codex_top_level_model(old).as_ref() {
                choice = Some(model);
            }
            codex::extract_codex_base_url(text) == codex::extract_codex_base_url(old)
                && codex::extract_codex_experimental_bearer_token(text) == card_key(config)
        }
        AppType::Gemini | AppType::Agy => {
            let fields: &[&str] = if *a == AppType::Gemini {
                &["/config/model/name", "/env/GEMINI_MODEL"]
            } else {
                &["/gateway/defaultModel"]
            };
            for field in fields {
                if live.pointer(field) != config.pointer(field) {
                    let slot = live.pointer_mut(field).ok_or_else(changed)?;
                    choice = Some(slot.as_str().ok_or_else(changed)?.to_owned());
                    *slot = config.pointer(field).ok_or_else(changed)?.clone();
                }
            }
            extended::matches_projection(a, row, &live).map_err(|_| changed())?
        }
        AppType::GrokBuild => {
            // /settings may point at a built-in model, even with several custom
            // tables present. Check the entire table we own, not the new default.
            let doc = |v: &Value| v["config"].as_str()?.parse::<toml::Table>().ok();
            let live = doc(&live).ok_or_else(changed)?;
            let old = doc(config).ok_or_else(changed)?;
            let selected =
                |v: &toml::Table| Some(v.get("models")?.get("default")?.as_str()?.to_owned());
            let name = selected(&old).ok_or_else(changed)?;
            let current = selected(&live).ok_or_else(changed)?;
            let tables = live.get("model").ok_or_else(changed)?;
            let table = old
                .get("model")
                .and_then(|m| m.get(&name))
                .ok_or_else(changed)?;
            if current != name {
                // Selecting a different configured endpoint is a provider change.
                if let Some(other) = tables.get(&current) {
                    if ["base_url", "api_key", "env_key"]
                        .iter()
                        .any(|k| other.get(*k) != table.get(*k))
                    {
                        return Err(changed());
                    }
                }
                choice = Some(current);
            }
            tables.get(&name) == Some(table)
        }
        _ => false,
    };
    if !matches || choice.as_deref().is_some_and(|m| m.trim().is_empty()) {
        return Err(changed());
    }
    Ok(choice)
}

fn intact(a: &AppType, row: &Provider) -> bool {
    matches!(model_delta(a, row), Ok(None))
}

impl Card {
    fn changed(&self) -> bool {
        self.reset_model
            || self.old.as_ref().is_none_or(|p| {
                !additive::settings_match(&self.app, p, &self.row)
                    || p.name != self.row.name
                    || p.notes != self.row.notes
                    || p.icon != self.row.icon
                    || p.meta.as_ref().and_then(|m| m.api_format.as_ref())
                        != self.row.meta.as_ref().and_then(|m| m.api_format.as_ref())
                    || p.meta.as_ref().map(|m| json!(m.stack_models))
                        != self.row.meta.as_ref().map(|m| json!(m.stack_models))
            })
    }
    fn check(&mut self, s: &AppState, a: &AppType, committing: bool) -> Checked<bool> {
        let p = &self.row;
        let rows = s.db.get_all_providers(a).map_err(|_| failed())?;
        if rows.values().any(|r| {
            r.id != p.id
                && (r.id.eq_ignore_ascii_case(&p.id)
                    || r.name.trim().eq_ignore_ascii_case(p.name.trim()))
        }) {
            return Err(conflict(format!(
                "已有同名供应商「{}」，请在工具页给自己的同名卡片改名，再点「同步全部卡片」。",
                p.name
            )));
        }
        let old = rows.get(&p.id);
        if old.map(extended::digest) != self.old.as_ref().map(extended::digest) {
            return Err(conflict(CHANGED));
        }
        if *a == AppType::OpenCode {
            let map = crate::opencode_config::get_providers().map_err(|_| conflict(CHANGED))?;
            if map.get(&p.id) != old.map(|r| &r.settings_config)
                || map.iter().any(|(id, v)| {
                    id != &p.id
                        && (id.eq_ignore_ascii_case(&p.id)
                            || v["name"]
                                .as_str()
                                .is_some_and(|n| n.trim().eq_ignore_ascii_case(p.name.trim())))
                })
            {
                return Err(conflict(format!(
                    "已保留 OpenCode 中的「{}」。请先备份配置，给自己的同名供应商改名后再同步。若改过米团条目，请联系管理员。",
                    p.name
                )));
            }
        }
        let Some(old) = old else {
            return Ok(a.spec().additive);
        };
        let selected = &self.selection;
        let used = a.spec().additive
            || selected.route.as_ref().map_or_else(
                || selected.direct.as_ref() == Some(&p.id),
                |id| {
                    id == &p.id
                        || selected
                            .stack
                            .as_ref()
                            .is_some_and(|ids| ids.contains(&p.id))
                },
            );
        if used && selected.route.is_none() {
            if let Some(model) = model_delta(a, old)? {
                // A reissue republishes the upstream card, including its default.
                // A valid local choice alone must not trigger a needless rewrite.
                self.reset_model = committing
                    && model != self.models[0]
                    && (self.changed() || !self.models.contains(&model));
            }
        }
        if committing
            && *a == AppType::Agy
            && old.settings_config != p.settings_config
            && crate::agy_config::key_profile_dir(&p.id)
                .join("config/config.json")
                .try_exists()
                .unwrap_or(true)
        {
            return Err((
                "deferred",
                "PRIVATE_PROFILE",
                false,
                "存在独立终端配置，请先退出该终端，再退出米团并重新登录后同步。".into(),
            ));
        }
        Ok(used)
    }
}

// Pre-sync standard rows have no receipt. Rebuild the *old* model template so that
// changing the panel list and rotating the key together still works on upgrade.
fn legacy(a: &AppType, owner: i64, old: &Provider, pool: &PoolView) -> bool {
    let Some(key) = card_key(&old.settings_config) else {
        return false;
    };
    let mut p = pool.clone();
    let cfg = &old.settings_config;
    p.allowed_models = match a {
        AppType::Claude => old
            .meta
            .iter()
            .flat_map(|m| m.stack_models.iter().flatten())
            .map(|m| m.model.clone())
            .collect(),
        AppType::Codex => cfg["modelCatalog"]["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["model"].as_str().map(str::to_owned))
            .collect(),
        AppType::OpenCode => cfg["models"]
            .as_object()
            .into_iter()
            .flat_map(|m| m.keys().cloned())
            .collect(),
        _ => return false,
    };
    make_card(a, owner, &p, &Secret::new(key))
        .is_ok_and(|row| extended::digest(&row) == extended::digest(old) && old.notes == row.notes)
}

fn commit_tool(s: &AppState, a: &AppType, cards: &mut [Card]) -> Checked<()> {
    if additive::APPS.contains(a) {
        let rows: Vec<_> = cards
            .iter_mut()
            .filter(|c| c.changed())
            .map(|c| {
                c.restart = true;
                c.row.clone()
            })
            .collect();
        if rows.is_empty() {
            return Ok(());
        }
        let b = additive::Batch::sync(s, a, &rows).map_err(conflict)?;
        return additive::commit(s, vec![(b, rows)], false).map_err(|why| match why {
            additive::WRITE => failed(),
            additive::UNDO_FAILED => restore_failed(),
            _ => conflict(why),
        });
    }
    secure(s).map_err(|_| failed())?;
    let current = selection(s, a)?;
    for c in cards.iter_mut() {
        if c.selection != current {
            return Err(defer());
        }
        c.restart = c.check(s, a, true)? && c.changed();
    }
    // Stage inactive rows first. All active writes go through upstream's mode-aware editor.
    cards.sort_by_key(|c| c.restart);
    let mut undo = vec![];
    for c in cards.iter().filter(|c| c.changed()) {
        let p = &c.row;
        undo.push(c);
        let result = (|| -> Result<()> {
            let actual = write_row(s, a, p.clone(), c.old.is_some(), true)?;
            if extended::digest(&actual) != extended::digest(p)
                || selection(s, a).ok().as_ref() != Some(&c.selection)
                || (c.restart && c.selection.route.is_none() && !intact(a, &actual))
            {
                return Err(CHANGED.into());
            }
            Ok(())
        })();
        if result.is_err() {
            let mut restored = true;
            for previous in undo.into_iter().rev() {
                restored &= rollback(s, a, previous).is_ok();
            }
            return Err(if restored { failed() } else { restore_failed() });
        }
    }
    Ok(())
}

fn rollback(s: &AppState, a: &AppType, c: &Card) -> Result<()> {
    let id = &c.row.id;
    let now = s.db.get_provider_by_id(id, a).map_err(err)?;
    if now.as_ref().map(extended::digest) == c.old.as_ref().map(extended::digest) {
        return Ok(());
    }
    if selection(s, a).ok().as_ref() != Some(&c.selection)
        || now.as_ref().map(extended::digest) != Some(extended::digest(&c.row))
        || crate::mode::operation::has_pending(a.as_str())
    {
        return Err(CHANGED.into());
    }
    if let Some(old) = &c.old {
        if c.restart && c.selection.route.is_none() && intact(a, old) {
            // The upstream editor saved the row but failed before publishing the file.
            s.db.save_provider(a, old).map_err(err)?;
        } else {
            if c.restart && c.selection.route.is_none() && !intact(a, &c.row) {
                return Err(CHANGED.into());
            }
            ProviderService::update(s, a.clone(), None, old.clone()).map_err(err)?;
        }
        s.db.set_setting(&extended::slot(id), &extended::digest(old))
            .map_err(err)
    } else {
        ProviderService::delete(s, a.clone(), id).map_err(err)?;
        extended::release(s, id)
    }
}

#[cfg(test)]
#[path = "sync_cards_tests.rs"]
mod tests;

//! MITUAN: bootstrap is a single explicit sign-in, never an effect of page load.
use super::*;
use crate::{database::GROKBUILD_OFFICIAL_PROVIDER_ID, live::engine::DeviceStore, mode::state};
use std::path::Path;

#[path = "sync_cards.rs"]
mod sync_cards;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Run {
    Login,
    Defaults,
    Sync,
}

const DISABLED: &str = "已停用。可在「应用」中重新启用后同步卡片。";
const UNKNOWN: &str = "无法确认原配置，未自动切换";
const ROUTED: &str = "正在路由或聚合，已保留当前模式";
type Check<T> = std::result::Result<T, &'static str>;

fn tool(a: &AppType) -> &'static str {
    match a {
        AppType::Claude => "Claude Code",
        AppType::Codex => "Codex",
        _ => a.display_name(),
    }
}

// A successful sign-in is never replayed. The separate success marker records only
// an actual switch. A manual request is always explicit, including on old installs.
const USED: &str = "mituan.first-login";
const SEEN: &str = "mituan.login-seen";
fn begin_login(s: &AppState) -> AccountResult<bool> {
    for key in [SEEN, USED, "mituan.device"] {
        if s.db
            .get_setting(key)
            .map_err(|_| AccountError::DatabaseUnavailable)?
            .is_some()
        {
            return Ok(false);
        }
    }
    s.db.set_setting(SEEN, "1")
        .map_err(|_| AccountError::DatabaseUnavailable)?;
    Ok(true)
}

fn record_success(s: &AppState, report: &Report) -> AccountResult<()> {
    if !report.enabled.is_empty() {
        s.db.set_setting(USED, "1")
            .map_err(|_| AccountError::DatabaseUnavailable)?;
    }
    Ok(())
}

fn exists(path: &Path) -> Check<bool> {
    match path.symlink_metadata() {
        Ok(m) if m.is_file() => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        _ => Err(UNKNOWN),
    }
}

// A native ChatGPT refresh rotates secrets. Keep both subject and workspace,
// and compare all non-rotating fields. Unknown or third party auth stays exact.
fn codex_baseline(mut live: Value, imported: &Value, common: Option<&str>) -> Check<Value> {
    let t: toml::Table = live["config"]
        .as_str()
        .ok_or(UNKNOWN)?
        .parse()
        .map_err(|_| UNKNOWN)?;
    if !live["auth"].is_object() {
        return Err(UNKNOWN);
    }
    if let Some(snippet) = common {
        // Extraction changes TOML layout. Compare every value, including nested
        // tables, but retain the original live text for the second guard.
        let parse = |text: &str| toml::from_str::<Value>(text).map_err(|_| UNKNOWN);
        let mut expected = parse(imported["config"].as_str().ok_or(UNKNOWN)?)?;
        rejoin(&mut expected, parse(snippet)?)?;
        if expected != parse(live["config"].as_str().ok_or(UNKNOWN)?)? {
            return Err(UNKNOWN);
        }
    } else if live["config"] != imported["config"] {
        return Err(UNKNOWN);
    }
    let provider = match t.get("model_provider") {
        None => "openai",
        Some(v) => v.as_str().ok_or(UNKNOWN)?,
    };
    if provider != "openai"
        && !t
            .get("model_providers")
            .and_then(|m| m.get(provider))
            .is_some_and(|v| v.is_table())
    {
        return Err(UNKNOWN);
    }
    if provider == "openai"
        && t.get("openai_base_url").is_none()
        && t.get("model_providers")
            .and_then(|m| m.get("openai"))
            .is_none()
    {
        if let (Some(a), Some(b)) = (
            official_identity(&live["auth"]),
            official_identity(&imported["auth"]),
        ) {
            if a != b {
                return Err(UNKNOWN);
            }
            live["auth"] = a;
            return Ok(live);
        }
    }
    if live["auth"] != imported["auth"] {
        return Err(UNKNOWN);
    }
    Ok(live)
}

fn official_identity(auth: &Value) -> Option<Value> {
    if auth.get("auth_mode")?.as_str()? != "chatgpt" || !auth["OPENAI_API_KEY"].is_null() {
        return None;
    }
    let sub = crate::codex_config::extract_codex_auth_user_identity(auth)?;
    let mut stable = auth.clone();
    let tokens = stable.get_mut("tokens")?.as_object_mut()?;
    for field in ["account_id", "refresh_token", "access_token"] {
        if tokens.get(field)?.as_str()?.trim().is_empty() {
            return None;
        }
    }
    tokens.remove("access_token");
    tokens.remove("refresh_token");
    tokens.insert("id_token".into(), json!(sub));
    stable.as_object_mut()?.remove("last_refresh");
    Some(stable)
}

// A clean Grok profile needs no custom provider. Remember the intended return
// target here, but don't create it until the GPT card is ready and rechecked.
fn grok_baseline(s: &AppState) -> Check<(String, Value)> {
    use crate::{grok_config as grok, live::project::grok::GrokProjection};
    let app = AppType::GrokBuild;
    let mut live = if exists(&grok::get_grok_config_path())? {
        grok::read_grok_live_settings().map_err(|_| UNKNOWN)?
    } else {
        json!({"config":"","missing":true})
    };
    let text = live["config"].as_str().ok_or(UNKNOWN)?;
    let id = current::provider_for(&s.db, &app, Purpose::Direct)
        .map_err(|_| UNKNOWN)?
        .unwrap_or_else(|| GROKBUILD_OFFICIAL_PROVIDER_ID.into());
    let row = s.db.get_provider_by_id(&id, &app).map_err(|_| UNKNOWN)?;
    if id == GROKBUILD_OFFICIAL_PROVIDER_ID
        || row.as_ref().is_some_and(Provider::has_official_category)
    {
        if !grok::is_official_live_config(text) || !safe_grok_official(row.as_ref()) {
            return Err(UNKNOWN);
        }
        if row.is_none() {
            live["needs_seed"] = json!(true);
        }
    } else {
        let row = row.ok_or(UNKNOWN)?;
        // Projection alone would accept a dangling default with one unrelated table.
        grok::validate_config_toml(text).map_err(|_| UNKNOWN)?;
        let project = |v| {
            GrokProjection::of(v, false)
                .map(|p| p.to_value())
                .map_err(|_| UNKNOWN)
        };
        if reserved(&id) || project(&live)? != project(&row.settings_config)? {
            return Err(UNKNOWN);
        }
    }
    Ok((id, live))
}

// Startup migration splits the imported default into disjoint fields. Direct
// writes retain shared fields in place. Reconstruct the expected document from
// the saved halves only, never from today's live values (which may have changed).
fn rejoin(card: &mut Value, common: Value) -> Check<()> {
    let (Value::Object(dst), Value::Object(src)) = (card, common) else {
        return Err(UNKNOWN);
    };
    for (key, value) in src {
        if let Some(existing) = dst.get_mut(&key) {
            rejoin(existing, value)?;
        } else {
            dst.insert(key, value);
        }
    }
    Ok(())
}

// Check both before provisioning and immediately before the upstream switch. Never
// substitute the official seed for an unimported file or a broken routing state.
fn baseline(s: &AppState, a: &AppType) -> Check<(String, Value)> {
    if *a == AppType::OpenCode {
        let path = crate::opencode_config::get_opencode_config_path().map_err(|_| UNKNOWN)?;
        exists(&path)?;
        let config = crate::opencode_config::read_opencode_config().map_err(|_| UNKNOWN)?;
        if !config.is_object() || config.get("provider").is_some_and(|v| !v.is_object()) {
            return Err(UNKNOWN);
        }
        return Ok((String::new(), config));
    }
    if state::mode_state(&DeviceStore::for_device(), a.as_str())
        .map_err(|_| UNKNOWN)?
        .is_proxy()
        || s.proxy_service.live_has_proxy_placeholder(a)
    {
        return Err(ROUTED);
    }
    if *a == AppType::GrokBuild {
        return grok_baseline(s);
    }
    let id = original(s, a).map_err(|_| UNKNOWN)?;
    let row =
        s.db.get_provider_by_id(&id, a)
            .map_err(|_| UNKNOWN)?
            .ok_or(UNKNOWN)?;
    let common = if id == "default"
        && row.meta.as_ref().and_then(|m| m.common_config_enabled) == Some(true)
    {
        s.db.get_config_snippet(a).map_err(|_| UNKNOWN)?
    } else {
        None
    };
    let mut expected = row.settings_config;
    let live = match a {
        AppType::Claude if exists(&crate::config::get_claude_settings_path())? => {
            let v = ProviderService::read_live_settings(a.clone()).map_err(|_| UNKNOWN)?;
            if let Some(snippet) = common {
                rejoin(
                    &mut expected,
                    serde_json::from_str(&snippet).map_err(|_| UNKNOWN)?,
                )?;
            }
            let mut imported = v.clone();
            if id != "default" || !imports::keep_imported_models(&v) {
                crate::services::provider::normalize_claude_models_in_value(&mut imported);
            }
            if !v.is_object()
                || v.get("env").is_some_and(|e| !e.is_object())
                || imported != expected
            {
                return Err(UNKNOWN);
            }
            v
        }
        AppType::Codex
            if exists(&crate::codex_config::get_codex_config_path())?
                | exists(&crate::codex_config::get_codex_auth_path())? =>
        {
            let v = crate::codex_config::read_codex_live_settings().map_err(|_| UNKNOWN)?;
            codex_baseline(v, &expected, common.as_deref())?
        }
        _ if id == format!("{}-official", a.as_str()) => Value::Null,
        _ => return Err(UNKNOWN),
    };
    Ok((id, live))
}

fn eligible(a: &AppType, kind: &str, has_minimax: bool) -> bool {
    if *a == AppType::Claude {
        return kind == if has_minimax { "claude" } else { "gpt" };
    }
    matches!(
        (a, kind),
        (AppType::Codex | AppType::GrokBuild, "gpt") | (AppType::OpenCode, "gpt" | "claude")
    )
}

// Allowlist IPC fields instead of serializing a Provider (which contains the Key).
struct Candidate {
    id: String,
    name: String,
    pool_title: String,
    pool_type: &'static str,
    plan_id: Option<String>,
    model: Option<String>,
}
impl Candidate {
    fn new(row: &Provider, pool: &PoolView) -> Self {
        Self {
            id: row.id.clone(),
            name: row.name.clone(),
            pool_title: pool.title.clone(),
            pool_type: pool.pool_type,
            plan_id: pool.plan_id.clone(),
            model: pool.allowed_models.first().cloned(),
        }
    }
}

#[derive(Default, Debug)]
pub(super) struct Report {
    sync: Option<sync_cards::Summary>,
    lines: Vec<String>,
    enabled: Vec<Value>,
    prepared: Vec<Value>,
    skipped: std::collections::BTreeMap<String, (String, bool)>,
    restart: Vec<String>,
}
impl Report {
    fn enabled(&mut self, a: &AppType, c: &Candidate, original: Option<&Provider>, hidden: bool) {
        let app = a.as_str().to_string();
        if !self.restart.contains(&app) {
            self.restart.push(app.clone());
        }
        self.enabled.push(json!({
            "app":app, "pool_title":c.pool_title, "pool_type":c.pool_type,
            "plan_id":c.plan_id, "model":c.model, "mode":"direct",
            "mituan_card_name":c.name, "original_card_name":original.map(|p| &p.name),
            "original_card_id":original.map(|p| &p.id), "original_card_hidden":hidden,
            "restart_required":true
        }));
    }
    fn prepared(&mut self, app: &AppType, c: &Candidate) {
        self.lines.push(format!(
            "{}：已创建「{}」，未切换当前配置。",
            tool(app),
            c.name
        ));
        self.prepared.push(
            json!({"app":app.as_str(),"pool_title":c.pool_title,"pool_type":c.pool_type,
                "plan_id":c.plan_id,"model":c.model,"mituan_card_name":c.name,"restart_required":false}),
        );
    }
    fn skip(&mut self, a: &AppType, why: &str) {
        self.skipped_tool(a, why, true);
    }
    fn blocked(&mut self, a: &AppType, why: &str) {
        self.skipped_tool(a, why, false);
    }
    fn skipped_tool(&mut self, a: &AppType, why: &str, retryable: bool) {
        // The first specific failure wins over the later generic activation result.
        self.skipped.entry(a.as_str().into()).or_insert_with(|| {
            self.lines.push(format!("{}：{why}", tool(a)));
            (why.to_owned(), retryable)
        });
    }
    pub(super) fn incomplete() -> Self {
        let mut report = Self::default();
        for a in CARD_TOOLS {
            report.skip(&a, "自动加载中断，未能确认工具配置。");
        }
        report
    }
    pub(super) fn attach(self, session: &mut Value) {
        if let Some(sync) = self.sync {
            session["auto_setup"] = json!(sync);
            session["setup"] = json!([]);
            return;
        }
        if self.lines.is_empty() {
            return;
        }
        let skipped: Vec<_> = self
            .skipped
            .into_iter()
            .map(|(app, (reason, retryable))| json!({"app":app,"reason":reason,"retryable":retryable}))
            .collect();
        session["auto_setup"] = json!({"enabled":self.enabled,"prepared":self.prepared,"skipped":skipped,"restart_tools":self.restart});
        session["setup"] = json!(self.lines);
    }
}

struct Target {
    app: AppType,
    prior: Check<(String, Value)>,
    defaults: Vec<Candidate>,
}

impl Target {
    // A different pool's card cannot explain why this tool's default was skipped.
    fn skip_default(&self, report: &mut Report, pool: &PoolView, has_minimax: bool, why: &str) {
        if self.prior.is_ok() && eligible(&self.app, pool.pool_type, has_minimax) {
            report.skip(&self.app, &format!("{} {why}", pool.title));
        }
    }

    fn activate(&self, s: &AppState, report: &mut Report) -> Check<String> {
        let a = &self.app;
        let prior = self.prior.as_ref().map_err(|e| *e)?;
        if self.defaults.is_empty() {
            return Err("默认号池未就绪，未自动切换");
        }
        match baseline(s, a) {
            Ok(now) if &now == prior => {}
            Err(ROUTED) => return Err(ROUTED),
            Err(why) if *a != AppType::GrokBuild => return Err(why),
            _ if *a == AppType::GrokBuild => return Err("准备期间配置被改过，未自动切换"),
            _ => return Err("原配置刚刚发生变化，未自动切换"),
        }
        if *a == AppType::OpenCode {
            if self
                .defaults
                .iter()
                .any(|c| prior.1["provider"].get(&c.id).is_some())
            {
                return Err(UNKNOWN);
            }
            let mut names = vec![];
            for c in &self.defaults {
                match ProviderService::switch(s, a.clone(), &c.id) {
                    Ok(_) => {
                        report.enabled(a, c, None, false);
                        names.push(c.name.as_str());
                    }
                    Err(_) => report.skip(a, &format!("{} 写入失败，请手动检查。", c.name)),
                }
            }
            if names.is_empty() {
                return Err("未添加新供应商");
            }
            return Ok(format!(
                "已保留原供应商和默认模型。已添加{}。",
                names.join("、")
            ));
        }
        let [c] = &self.defaults[..] else {
            return Err("默认号池不唯一，未自动切换");
        };
        if *a == AppType::GrokBuild {
            // Grok replaces an entire named table. Never overwrite an unrelated model.
            let doc: toml::Table = prior.1["config"]
                .as_str()
                .ok_or(UNKNOWN)?
                .parse()
                .map_err(|_| UNKNOWN)?;
            let name = c.model.as_deref().ok_or(UNKNOWN)?;
            if doc.get("model").and_then(|m| m.get(name)).is_some() {
                return Err("已有同名模型表，已保留原配置");
            }
            if prior.1["needs_seed"] == true {
                s.db.ensure_official_seed_by_id(GROKBUILD_OFFICIAL_PROVIDER_ID, a.clone())
                    .map_err(|_| UNKNOWN)?;
            }
        }
        let name = &c.name;
        let original =
            s.db.get_provider_by_id(&prior.0, a)
                .map_err(|_| UNKNOWN)?
                .ok_or(UNKNOWN)?;
        if *a == AppType::GrokBuild
            && prior.0 == GROKBUILD_OFFICIAL_PROVIDER_ID
            && !safe_grok_official(Some(&original))
        {
            return Err(UNKNOWN);
        }
        let result = ProviderService::switch(s, a.clone(), &c.id).map_err(|_| "自动切换失败")?;
        let hidden = imports::original_card_hidden(s, a, &original.id);
        report.enabled(a, c, Some(&original), hidden);
        let warning = if result.warnings.is_empty() {
            ""
        } else {
            "写入有警告，请在工具页检查。"
        };
        let saved = if hidden {
            "已保留旧的米团配置，退出米团账号时自动恢复".into()
        } else {
            format!("原配置在「{}」", original.name)
        };
        Ok(format!("已直连「{name}」，{saved}。{warning}"))
    }
}

// Only the GPT entitlement can trigger a switch. A MiniMax-only login does not
// need a snapshot of Grok's live configuration or any change of mode.
fn grok_prior(s: &AppState, app: &AppType, pools: &[PoolView]) -> Option<Check<(String, Value)>> {
    (*app == AppType::GrokBuild && pools.iter().any(|p| p.authorized && p.pool_type == "gpt"))
        .then(|| baseline(s, app))
}

fn save_staged(
    s: &AppState,
    app: &AppType,
    row: Provider,
    c: Candidate,
    grok_prior: Option<&Check<(String, Value)>>,
    notes: &mut Report,
) -> Result<()> {
    if !extended::PASSIVE.contains(app) {
        return Err(UNKNOWN.into());
    }
    extended::check_saved(s, app, &row, false)?;
    let id = row.id.clone();
    save(s, app.clone(), row)?;
    if !s.db.provider_exists(&id, app).map_err(err)? {
        return Err(UNKNOWN.into());
    }
    if *app == AppType::GrokBuild && eligible(app, c.pool_type, false) {
        let target = Target {
            app: app.clone(),
            prior: grok_prior.ok_or(UNKNOWN)?.clone(),
            defaults: vec![c],
        };
        match target.activate(s, notes) {
            Ok(summary) => {
                notes.lines.push(format!("{}：{summary}", tool(app)));
                return Ok(());
            }
            Err(why) => {
                let reason = match why {
                    ROUTED => "已在路由模式，已保留当前设置",
                    other => other,
                };
                notes.blocked(
                    app,
                    &format!("{reason}。请核对设置后到 Grok Build 页手动选择卡片。"),
                );
            }
        }
        notes.prepared(app, &target.defaults[0]);
    } else {
        if *app == AppType::GrokBuild && grok_prior.is_none() {
            notes.blocked(app, "没有 GPT 池权限，已保留当前配置。");
        }
        notes.prepared(app, &c);
    }
    Ok(())
}

fn targets(
    s: &AppState,
    installed: impl Fn(&AppType) -> bool,
    run: Run,
) -> (Vec<Target>, Vec<AppType>, Report) {
    let mut apps = vec![];
    let mut notes = Report::default();
    let mut extras = vec![];
    for app in CARD_TOOLS {
        if !crate::scope::app_enabled(&app) {
            notes.blocked(&app, DISABLED);
            continue;
        }
        if !installed(&app) {
            notes.blocked(
                &app,
                &format!(
                    "未确认本机安装，安装 {} 后可在账号页点「同步全部卡片」。",
                    tool(&app)
                ),
            );
            continue;
        }
        if run == Run::Sync || additive::APPS.contains(&app) || extended::PASSIVE.contains(&app) {
            extras.push(app);
            continue;
        }
        apps.push(Target {
            prior: baseline(s, &app),
            app,
            defaults: vec![],
        });
    }
    (apps, extras, notes)
}

pub(super) async fn setup(s: &AppState, client: &Client, run: Run) -> AccountResult<Report> {
    if run == Run::Sync {
        quota::backfill(s).map_err(|_| AccountError::DatabaseUnavailable)?;
    }
    if run == Run::Login && !begin_login(s)? {
        visibility::detect().await;
        return Ok(Report::default());
    }
    let state = s.clone();
    let selected = tokio::task::spawn_blocking(move || {
        let installed: Vec<_> = CARD_TOOLS
            .into_iter()
            .filter(crate::scope::app_enabled)
            .filter(additive::installed)
            .collect();
        visibility::record(&installed);
        targets(&state, |tool| installed.contains(tool), run)
    })
    .await
    .map_err(|_| AccountError::DatabaseUnavailable)?;
    if selected.0.is_empty() && selected.1.is_empty() && run != Run::Sync {
        return Ok(selected.2);
    }
    let owner = client.owner()?.ok_or(AccountError::Unauthorized)?;
    let pools = client.list().await?;
    load(s, run, selected, owner, pools, |plan, device, models| async move {
        client.provision(owner, &plan, &device, &models).await
    }).await
}

// Both actions use the same entitlement snapshot and exactly one provision per eligible plan.
// Sync deliberately bypasses every activation path, including Grok's implicit direct switch.
async fn load<
    F: std::future::Future<
            Output = std::result::Result<(PoolView, Secret), mituan_account::ApiError>,
        > + Send,
>(
    s: &AppState,
    run: Run,
    (mut apps, mut extras, mut notes): (Vec<Target>, Vec<AppType>, Report),
    owner: i64,
    pools: Vec<PoolView>,
    mut provision: impl FnMut(String, String, Vec<String>) -> F + Send,
) -> AccountResult<Report> {
    let manual = run == Run::Defaults;
    let mut sync = if run == Run::Sync {
        let installed = std::mem::take(&mut extras);
        Some(sync_cards::Plan::prepare(s, owner, &installed, &pools))
    } else {
        None
    };
    if manual {
        apps.retain(|target| {
            if target.app != AppType::OpenCode
                && current::provider_for(&s.db, &target.app, Purpose::Direct)
                    .map(|v| v.as_deref().is_some_and(reserved))
                    .unwrap_or(true)
            {
                notes.blocked(&target.app, "已接入米团或暂时无法确认，保留当前卡片。");
                return false;
            }
            if let Err(reason) = &target.prior {
                notes.blocked(&target.app, &format!("{reason}。"));
                return false;
            }
            true
        });
    }

    let mut pending = vec![];
    let mut passive = vec![];
    for a in extras {
        let preflight = (|| -> Result<_> {
            let rows = additive::ordered(&a, &pools)?
                .into_iter()
                .map(|p| make_card(&a, owner, p, &Secret::new("preview")).map_err(|_| UNKNOWN))
                .collect::<Check<Vec<_>>>()?;
            if extended::PASSIVE.contains(&a) {
                for row in &rows {
                    extended::check_saved(s, &a, row, false)?;
                }
                return Ok((None, rows));
            }
            Ok((Some(additive::Batch::preflight(s, &a, &rows)?), rows))
        })();
        match preflight {
            Ok((Some(batch), rows)) => pending.push((batch, rows)),
            Ok((None, rows)) => {
                let prior = grok_prior(s, &a, &pools);
                passive.push((a, rows, prior));
            }
            Err(why) => notes.blocked(&a, &why),
        }
    }
    if apps.is_empty()
        && pending.is_empty()
        && passive.is_empty()
        && sync.as_ref().is_none_or(|plan| plan.empty())
    {
        notes.sync = sync.map(|plan| plan.summary);
        return Ok(notes);
    }
    let mut added = std::collections::HashMap::new();
    let device = device(s).map_err(|_| AccountError::DatabaseUnavailable)?;
    // Decide from entitlements, never switch to GPT just because issuing MiniMax failed.
    let has_minimax = pools
        .iter()
        .any(|p| p.authorized && p.pool_type == "claude");
    let source = match run {
        Run::Login => "auto",
        Run::Defaults => "defaults",
        Run::Sync => "sync",
    };
    let mut requested = std::collections::HashSet::new();
    for p in pools
        .iter()
        .filter(|p| p.authorized && !p.allowed_models.is_empty())
    {
        let Some(plan) = p.plan_id.as_deref() else {
            continue;
        };
        if let Some(sync) = &sync {
            if !sync.needs(plan) {
                continue;
            }
        } else if apps.is_empty()
            && pending.is_empty()
            && !passive
                .iter()
                .any(|(a, _, _)| extended::supports(a, p.pool_type))
        {
            continue;
        }
        if !requested.insert(plan) {
            continue;
        }
        let (pool, key) =
            match provision(plan.to_owned(), device.clone(), p.allowed_models.clone()).await {
                Ok(pair) => pair,
                Err(e) => {
                    log::warn!(
                        "[MITUAN] {source} pool={} provision={}",
                        p.pool_type,
                        category(&e)
                    );
                    let error = AccountError::from(e);
                    if gate::lost_session(error) {
                        return Err(error);
                    }
                    if let Some(sync) = &mut sync {
                        sync.failed(p, error);
                    }
                    for target in &apps {
                        target.skip_default(&mut notes, p, has_minimax, "设备令牌申请失败。");
                    }
                    continue;
                }
            };
        if let Some(sync) = &mut sync {
            sync.supply(owner, p, &pool, &key);
            continue;
        }
        for (a, expected) in pending
            .iter()
            .map(|(batch, rows)| (&batch.app, rows))
            .chain(passive.iter().map(|(a, rows, _)| (a, rows)))
        {
            if !extended::supports(a, pool.pool_type) {
                continue;
            }
            let row =
                make_card(a, owner, &pool, &key).map_err(|_| AccountError::PoolUnavailable)?;
            if expected
                .iter()
                .any(|p| p.id == row.id && p.name == row.name)
            {
                added.insert(row.id.clone(), (Candidate::new(&row, &pool), row));
            }
        }
        for target in &mut apps {
            let app = &target.app;
            let row =
                make_card(app, owner, &pool, &key).map_err(|_| AccountError::PoolUnavailable)?;
            // Upstream update can rewrite live files. Don't refresh a live row on a retry.
            if manual
                && (baseline(s, app).as_ref() != target.prior.as_ref()
                    || (*app == AppType::OpenCode
                        && target
                            .prior
                            .as_ref()
                            .ok()
                            .is_some_and(|(_, live)| live["provider"].get(&row.id).is_some())))
            {
                notes.blocked(app, "现有配置已接入或刚刚发生变化，已保留。");
                continue;
            }
            let candidate = Candidate::new(&row, &pool);
            if store_card(s, app.clone(), row, source, pool.pool_type)
                .await
                .is_err()
            {
                target.skip_default(
                    &mut notes,
                    &pool,
                    has_minimax,
                    "卡片写入未确认，请在账号页核对后点「同步全部卡片」。",
                );
            } else if eligible(app, pool.pool_type, has_minimax) {
                target.defaults.push(candidate);
            }
        }
    }
    let state = s.clone();
    tokio::task::spawn_blocking(move || {
        if let Some(sync) = sync {
            notes.sync = Some(sync.finish(&state));
            return Ok(notes);
        }
        for (app, expected, prior) in passive {
            for entry in expected {
                let Some((candidate, row)) = added.remove(&entry.id) else {
                    notes.skip(
                        &app,
                        &format!("「{}」未生成，号池或设备令牌未就绪。", entry.name),
                    );
                    continue;
                };
                if save_staged(&state, &app, row, candidate, prior.as_ref(), &mut notes).is_err() {
                    notes.skip(
                        &app,
                        &format!("「{}」保存失败，请在账号页核对。", entry.name),
                    );
                }
            }
        }
        let mut changes = vec![];
        let mut reports = vec![];
        for (b, expected) in pending {
            let Some(items) = expected
                .iter()
                .map(|row| added.remove(&row.id))
                .collect::<Option<Vec<_>>>()
            else {
                notes.skip(&b.app, "号池或设备令牌未就绪，未写入。");
                continue;
            };
            let (candidates, rows): (Vec<_>, Vec<_>) = items.into_iter().unzip();
            reports.push((b.app.clone(), candidates));
            changes.push((b, rows));
        }
        let result = additive::commit(&state, changes, false);
        for (a, candidates) in reports {
            if let Err(reason) = result {
                notes.skip(&a, reason);
                continue;
            }
            for c in &candidates {
                notes.enabled(&a, c, None, false);
            }
            notes
                .lines
                .push(format!("{}：已追加供应商，请在工具内选择模型。", tool(&a)));
        }
        for target in apps {
            let result = target.activate(&state, &mut notes);
            log::info!(
                "[MITUAN] {source} tool={} activate={}",
                target.app.as_str(),
                result.as_ref().err().copied().unwrap_or("ok")
            );
            match result {
                Ok(summary) => notes
                    .lines
                    .push(format!("{}：{summary}", tool(&target.app))),
                Err(why) => {
                    notes.skipped_tool(&target.app, &format!("{why}。"), target.prior.is_ok())
                }
            }
        }
        record_success(&state, &notes)?;
        Ok(notes)
    })
    .await
    .map_err(|_| AccountError::DatabaseUnavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Database;

    #[test]
    fn codex_refresh_requires_the_same_user_workspace_and_route() {
        let bundle = |user: &str, account: &str, token: &str| {
            json!({
                "config":"model = 'original'\n",
                "auth":crate::codex_config::codex_managed_oauth_auth_value(
                    account, token, Some(&crate::codex_config::test_codex_id_token(user)), token, token)
            })
        };
        let old = bundle("first", "workspace", "old");
        let new = bundle("first", "workspace", "rotated");
        assert_eq!(
            codex_baseline(new.clone(), &old, None).unwrap(),
            codex_baseline(old.clone(), &old, None).unwrap()
        );
        for changed in [
            bundle("second", "workspace", "new"),
            bundle("first", "another", "new"),
            bundle("first", "workspace", ""),
        ] {
            assert!(codex_baseline(changed, &old, None).is_err());
        }
        for path in [
            "/config",
            "/auth/OPENAI_API_KEY",
            "/auth/tokens/id_token",
            "/auth/auth_mode",
        ] {
            let mut changed = new.clone();
            *changed.pointer_mut(path).unwrap() = json!("other");
            assert!(codex_baseline(changed, &old, None).is_err());
        }
        let third_party = "model_provider='other'\n[model_providers.other]\nname='third'\n";
        let mut a = old.clone();
        let mut b = new;
        a["config"] = json!(third_party);
        b["config"] = json!(third_party);
        assert!(codex_baseline(b, &a, None).is_err());
    }

    #[test]
    fn claude_falls_back_only_when_minimax_is_not_authorized() {
        for available in [false, true] {
            assert_eq!(eligible(&AppType::Claude, "claude", available), available);
            assert_eq!(eligible(&AppType::Claude, "gpt", available), !available);
            assert!(eligible(&AppType::Codex, "gpt", available));
            assert!(!eligible(&AppType::Codex, "claude", available));
        }
    }

    #[test]
    fn skipped_report_is_scoped_and_repeat_login_has_no_summary() {
        let mut out = json!({"state":"signed_in"});
        Report::default().attach(&mut out);
        assert!(out.get("auto_setup").is_none());
        let mut r = Report::default();
        r.blocked(&AppType::Claude, ROUTED);
        r.skip(&AppType::Claude, "默认号池未就绪");
        r.attach(&mut out);
        assert_eq!(out["auto_setup"]["skipped"].as_array().unwrap().len(), 1);
        assert_eq!(out["auto_setup"]["skipped"][0]["app"], "claude");
        assert_eq!(out["auto_setup"]["skipped"][0]["reason"], ROUTED);
        assert_eq!(out["auto_setup"]["skipped"][0]["retryable"], false);
        assert_eq!(out["setup"].as_array().unwrap().len(), 1);
        assert_eq!(out["auto_setup"]["restart_tools"], json!([]));
    }

    #[test]
    fn dual_pool_outage_reports_only_the_relevant_failure_per_tool() {
        let mut r = Report::default();
        for (app, expected) in [
            (AppType::Claude, "MiniMax"),
            (AppType::Codex, "GPT"),
            (AppType::OpenCode, "GPT"),
        ] {
            let t = Target {
                app,
                prior: Ok(("orig".into(), json!({}))),
                defaults: vec![],
            };
            for gpt in [true, false] {
                let mut pool = super::super::tests::pool(gpt);
                pool.title = if gpt { "GPT" } else { "MiniMax" }.into();
                t.skip_default(&mut r, &pool, true, "设备令牌申请失败。");
            }
            r.skip(&t.app, "默认号池未就绪，未自动切换。");
            assert_eq!(
                r.skipped[t.app.as_str()].0,
                format!("{expected} 设备令牌申请失败。")
            );
        }
        assert_eq!(r.lines.len(), 3);
        let guarded = Target {
            app: AppType::Codex,
            prior: Err(ROUTED),
            defaults: vec![],
        };
        let mut blocked = Report::default();
        guarded.skip_default(
            &mut blocked,
            &super::super::tests::pool(true),
            true,
            "设备令牌申请失败。",
        );
        assert!(blocked.skipped.is_empty());
    }

    fn grok_official_case(s: &AppState, rt: &tokio::runtime::Runtime, case: &str) {
        use crate::database::GROKBUILD_OFFICIAL_PROVIDER_ID as OFFICIAL;
        use crate::grok_config as grok;
        let app = AppType::GrokBuild;
        let path = grok::get_grok_config_path();
        s.db.init_default_official_providers().unwrap();
        assert!(!s.db.provider_exists(OFFICIAL, &app).unwrap());
        let original_text = "# member settings\ncolor = 'blue'  # keep\n\n[mcp_servers.local]\ncommand = 'example'\nargs = ['a', 'b']\n";
        if case == "grok-mcp" {
            std::fs::write(&path, original_text).unwrap();
        }
        let auth = crate::grok_auth::auth_path();
        if case == "grok-empty" {
            assert!(!path.parent().unwrap().exists());
        } else {
            std::fs::write(&auth, b"{\"fixture\":true}\n").unwrap();
        }
        let auth_before = std::fs::read(&auth).ok();
        let pool = super::super::tests::pool(true);
        let stash = crate::grok_auth::stash_path();
        if case == "grok-stash" {
            std::fs::create_dir_all(stash.parent().unwrap()).unwrap();
            std::fs::write(&stash, b"test-only").unwrap();
        }
        if case == "grok-incomplete" {
            std::fs::write(&path, "[models]\ndefault='absent'\n").unwrap();
        }
        let prior = grok_prior(s, &app, std::slice::from_ref(&pool)).unwrap();
        assert!(!s.db.provider_exists(OFFICIAL, &app).unwrap());
        if case == "grok-created" {
            // Even a newly created empty file differs from a missing one.
            std::fs::write(&path, "").unwrap();
        }
        let before = std::fs::read(&path).ok();
        let row = make_card(&app, 4, &pool, &Secret::new("grok-test")).unwrap();
        let candidate = Candidate::new(&row, &pool);
        let id = row.id.clone();
        let mut report = Report::default();
        save_staged(s, &app, row, candidate, Some(&prior), &mut report).unwrap();
        if matches!(case, "grok-created" | "grok-stash" | "grok-incomplete") {
            assert!(report.enabled.is_empty() && report.prepared.len() == 1);
            let reason = &report.skipped["grokbuild"].0;
            assert!(reason.contains(if case == "grok-created" {
                "配置被改过"
            } else {
                "无法确认原配置"
            }));
            assert!(!s.db.provider_exists(OFFICIAL, &app).unwrap());
            rt.block_on(cleanup(s, 4)).unwrap();
            assert_eq!(before, std::fs::read(&path).ok());
            if case == "grok-stash" {
                assert_eq!(std::fs::read(&stash).unwrap(), b"test-only");
            }
            return;
        }
        assert_eq!(report.enabled.len(), 1, "{report:?}");
        assert_eq!(report.enabled[0]["original_card_id"], OFFICIAL);
        assert_eq!(report.enabled[0]["original_card_name"], "Grok Official");
        assert_eq!(report.enabled[0]["original_card_hidden"], false);
        assert_eq!(report.enabled[0]["mode"], "direct");
        assert!(report.prepared.is_empty() && report.skipped.is_empty());
        let seed = s.db.get_provider_by_id(OFFICIAL, &app).unwrap().unwrap();
        assert!(seed.has_official_category());
        assert_eq!(seed.settings_config, json!({"config": ""}));
        assert!(!current::is_proxy(&app));
        assert_eq!(original(s, &app).unwrap(), OFFICIAL);
        let active = std::fs::read_to_string(&path).unwrap();
        let doc = active.parse::<toml::Table>().unwrap();
        assert_eq!(doc["models"]["default"].as_str(), Some("gpt-6.3-astra"));
        assert_eq!(
            doc["model"]["gpt-6.3-astra"]["api_key"].as_str(),
            Some("sk-grok-test")
        );
        if case == "grok-mcp" {
            assert!(active.contains(original_text));
        }
        assert_eq!(std::fs::read(&auth).ok(), auth_before);
        if case == "grok-bound" {
            let mut bound = seed.clone();
            bound.meta.get_or_insert_with(Default::default).auth_binding =
                Some(crate::provider::AuthBinding {
                    source: crate::provider::AuthBindingSource::ManagedAccount,
                    auth_provider: Some("xai_oauth".into()),
                    account_id: Some("fixture".into()),
                });
            s.db.save_provider(&app, &bound).unwrap();
            assert!(rt.block_on(cleanup(s, 4)).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), active);
            assert_eq!(std::fs::read(&auth).ok(), auth_before);
            s.db.save_provider(&app, &seed).unwrap();
        }
        rt.block_on(cleanup(s, 4)).unwrap();
        assert_eq!(
            current::provider_for(&s.db, &app, Purpose::Direct)
                .unwrap()
                .as_deref(),
            Some(OFFICIAL)
        );
        assert!(!s.db.provider_exists(&id, &app).unwrap());
        let restored = if path.exists() {
            std::fs::read_to_string(&path).unwrap()
        } else {
            String::new()
        };
        assert!(grok::is_official_live_config(&restored));
        assert!(!restored.contains("sk-grok-test"));
        if case == "grok-mcp" {
            assert_eq!(restored, original_text);
        }
        assert_eq!(std::fs::read(&auth).ok(), auth_before);
    }

    fn grok_case(s: &AppState, rt: &tokio::runtime::Runtime, case: &str) {
        use super::super::tests::pool;
        let app = AppType::GrokBuild;
        let path = crate::grok_config::get_grok_config_path();
        if case != "grok-empty" {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        }
        if matches!(
            case,
            "grok-empty"
                | "grok-mcp"
                | "grok-created"
                | "grok-stash"
                | "grok-incomplete"
                | "grok-bound"
        ) {
            return grok_official_case(s, rt, case);
        }
        let mut text = String::from("[models]\ndefault='own'\n[model.own]\nmodel='mine'\nbase_url='https://example.invalid/v1'\nname='Member'\napi_key='fixture'\napi_backend='responses'\ncontext_window=4096\n");
        let direct = matches!(case, "grok-direct" | "grok-summary");
        if case == "grok-summary" {
            text = text.replace("[models]", "[models]\nsession_summary='member-summary'");
        }
        if case == "grok-active-collision" {
            text = text
                .replace("'own'", "'gpt-6.3-astra'")
                .replace("[model.own]", "[model.'gpt-6.3-astra']");
        }
        if case == "grok-collision" {
            text.push_str("[model.'gpt-6.3-astra']\nmodel='member-alias'\n");
        }
        std::fs::write(&path, &text).unwrap();
        assert!(ProviderService::import_default_config(s, app.clone()).unwrap());
        let original_id = original(s, &app).unwrap();
        if case == "grok-route" {
            rt.block_on(controller::enter_with_route(
                s,
                &app,
                false,
                Some(&original_id),
            ))
            .unwrap();
        }
        if case == "grok-unknown" {
            std::fs::write(
                &path,
                text.replace("default='own'", "default='unrecognized'"),
            )
            .unwrap();
        }
        let mut pools = [pool(false), pool(true)];
        pools[1].authorized = case != "grok-mini";
        let prior = grok_prior(s, &app, &pools);
        match case {
            "grok-mini" => assert!(prior.is_none()),
            "grok-route" => assert_eq!(prior, Some(Err(ROUTED))),
            "grok-unknown" => assert_eq!(prior, Some(Err(UNKNOWN))),
            _ => assert!(matches!(prior, Some(Ok(_)))),
        }
        if case == "grok-edited" {
            std::fs::write(&path, text.replace("4096", "8192")).unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let mut report = Report::default();
        let mut rows = vec![];
        for p in additive::ordered(&app, &pools).unwrap() {
            let row = make_card(&app, 4, p, &Secret::new("grok-test")).unwrap();
            let c = Candidate::new(&row, p);
            rows.push(row.id.clone());
            save_staged(s, &app, row, c, prior.as_ref(), &mut report).unwrap();
        }
        assert_eq!(current::is_proxy(&app), case == "grok-route");
        assert!(report.prepared.iter().any(|v| v["pool_type"] == "claude"));
        assert_eq!(original(s, &app).unwrap(), original_id);
        if direct {
            assert_eq!(report.enabled.len(), 1);
            assert_eq!(report.enabled[0]["pool_type"], "gpt");
            assert_eq!(report.enabled[0]["original_card_id"], original_id);
            assert_eq!(report.restart, ["grokbuild"]);
            assert_eq!(report.prepared.len(), 1);
            let body = std::fs::read_to_string(&path).unwrap();
            assert!(body.contains("gpt-6.3-astra") && body.contains("sk-grok-test"));
        } else {
            assert!(report.enabled.is_empty() && report.restart.is_empty());
            assert_eq!(
                report.prepared.len(),
                if case == "grok-mini" { 1 } else { 2 }
            );
            assert!(!report.skipped["grokbuild"].1);
            let reason = &report.skipped["grokbuild"].0;
            assert!(
                reason.contains(match case {
                    "grok-mini" => "没有 GPT 池权限",
                    "grok-edited" => "配置被改过",
                    "grok-route" => "已在路由",
                    "grok-collision" | "grok-active-collision" => "同名模型表",
                    _ => "无法确认原配置",
                }),
                "{reason}"
            );
            if case != "grok-mini" {
                assert!(reason.contains("Grok Build 页手动选择卡片"));
            }
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }
        if case == "grok-route" {
            rt.block_on(controller::exit(s, &app)).unwrap();
        }
        rt.block_on(cleanup(s, 4)).unwrap();
        for id in rows {
            assert!(!s.db.provider_exists(&id, &app).unwrap());
        }
        if direct {
            let doc: toml::Table = std::fs::read_to_string(&path).unwrap().parse().unwrap();
            // Upstream follows the restored model for a previously unset summary
            // (GrokConfigPatch::follow_session_summary). Explicit choices must survive.
            let mut expected = text.parse::<toml::Table>().unwrap();
            if case == "grok-direct" {
                expected
                    .get_mut("models")
                    .unwrap()
                    .as_table_mut()
                    .unwrap()
                    .insert("session_summary".into(), toml::Value::String("own".into()));
            }
            assert_eq!(doc, expected);
        }
        assert!(!begin_login(s).unwrap());
    }

    #[test]
    fn disabled_tools_skip_detection_and_issuance_even_if_installed() {
        let state = AppState::new(std::sync::Arc::new(Database::memory().unwrap()));
        let _scope = crate::scope::enable_only_for_test(&[AppType::Kimi]);
        for run in [Run::Login, Run::Defaults, Run::Sync] {
            let (apps, extras, report) = targets(
                &state,
                |app| {
                    assert_eq!(*app, AppType::Kimi);
                    true
                },
                run,
            );
            assert!(apps.is_empty());
            assert_eq!(extras, [AppType::Kimi]);
            assert_eq!(report.skipped.len(), 12);
            assert!(report
                .skipped
                .values()
                .all(|(message, retry)| message.contains("已停用") && !retry));
        }
    }

    #[test]
    fn grok_install_gate_and_direct_pool() {
        let s = AppState::new(std::sync::Arc::new(Database::memory().unwrap()));
        let (apps, extras, report) = targets(&s, |_| false, Run::Login);
        assert!(apps.is_empty() && extras.is_empty());
        assert!(!report.skipped["grokbuild"].1);
        let (_, extras, report) = targets(&s, |a| *a == AppType::GrokBuild, Run::Login);
        assert_eq!(extras, [AppType::GrokBuild]);
        assert!(!report.skipped.contains_key("grokbuild"));
        assert!(eligible(&AppType::GrokBuild, "gpt", true));
        assert!(!eligible(&AppType::GrokBuild, "claude", true));
    }

    // Exercise the actual startup import + migration, not a hand-built provider.
    fn common_case(s: &AppState, rt: &tokio::runtime::Runtime, case: &str) {
        use super::super::tests::pool;
        use std::fs;
        let claude = crate::config::get_claude_settings_path();
        let codex = crate::codex_config::get_codex_config_path();
        let catalog = crate::codex_config::get_codex_model_catalog_path();
        let existing = br#"{"models":[],"note":"unreferenced before login"}"#;
        let edited = br#"{"models":[],"note":"edited after login"}"#;
        if case == "common-catalog-existing" {
            fs::create_dir_all(catalog.parent().unwrap()).unwrap();
            fs::write(&catalog, existing).unwrap();
        }
        let mut json = json!({"env":{"DISABLE_AUTOUPDATER":"1"}});
        let mut toml = "check_for_update_on_startup = false\n".to_owned();
        if case == "common-mixed" {
            json["env"]["ANTHROPIC_MODEL"] = json!("original");
            json["permissions"] = json!({"allow":["Read"]});
            toml.push_str("model = 'original'\n[features]\nshell_tool = true\n");
        }
        let files = [
            (AppType::Claude, claude, json.to_string()),
            (AppType::Codex, codex, toml),
        ];
        for (app, path, body) in &files {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, body).unwrap();
            if case == "common-extracted-first" {
                let live = ProviderService::read_live_settings(app.clone()).unwrap();
                let snippet = ProviderService::extract_common_config_snippet_from_settings(
                    app.clone(),
                    &live,
                )
                .unwrap();
                s.db.set_config_snippet(app, Some(snippet)).unwrap();
            }
            assert!(ProviderService::import_default_config(s, app.clone()).unwrap());
        }
        s.db.init_default_official_providers().unwrap();
        crate::initialize_common_config_snippets(s);
        for (app, path, _) in &files {
            let row = s.db.get_provider_by_id("default", app).unwrap().unwrap();
            assert_eq!(row.meta.unwrap().common_config_enabled, Some(true));
            assert!(!row
                .settings_config
                .to_string()
                .contains(if *app == AppType::Claude {
                    "DISABLE_AUTOUPDATER"
                } else {
                    "check_for_update_on_startup"
                }));
            let change = match (case, app) {
                ("common-changed", AppType::Claude) => r#"{"env":{"DISABLE_AUTOUPDATER":"0"}}"#,
                ("common-changed", _) => "check_for_update_on_startup = true\n",
                ("common-removed", AppType::Claude) => "{}",
                ("common-removed", _) => "",
                ("common-provider-edit", AppType::Claude) => {
                    r#"{"env":{"DISABLE_AUTOUPDATER":"1","ANTHROPIC_MODEL":"changed"}}"#
                }
                ("common-provider-edit", _) => {
                    "check_for_update_on_startup = false\nmodel = 'changed'\n"
                }
                _ => continue,
            };
            fs::write(path, change).unwrap();
        }
        let before = files.each_ref().map(|(_, path, _)| fs::read(path).unwrap());
        assert!(begin_login(s).unwrap());
        let selected = targets(
            s,
            |a| matches!(a, AppType::Claude | AppType::Codex),
            Run::Login,
        );
        let report = rt
            .block_on(load(
                s,
                Run::Login,
                selected,
                4,
                vec![pool(true), pool(false)],
                |id, _, _| async move { Ok((pool(id == "17"), Secret::new("test-only"))) },
            ))
            .unwrap();
        if matches!(
            case,
            "common-changed" | "common-removed" | "common-provider-edit"
        ) {
            assert!(report.enabled.is_empty());
            for (app, _, _) in &files {
                assert!(report.skipped[app.as_str()].0.contains(UNKNOWN));
            }
            assert_eq!(
                files.each_ref().map(|(_, path, _)| fs::read(path).unwrap()),
                before
            );
            return;
        }
        assert_eq!(report.enabled.len(), 2, "{:?}", report.lines);
        for (app, _, _) in &files {
            let item = report
                .enabled
                .iter()
                .find(|v| v["app"] == app.as_str())
                .unwrap();
            assert_eq!(item["original_card_id"], "default");
            assert_eq!(item["original_card_name"], "default");
            assert!(current::provider_for(&s.db, app, Purpose::Direct)
                .unwrap()
                .is_some_and(|id| reserved(&id)));
        }
        assert_ne!(fs::read(&catalog).unwrap(), existing);
        if case == "common-catalog-edited" {
            fs::write(&catalog, edited).unwrap();
        }
        rt.block_on(cleanup(s, 4)).unwrap();
        match case {
            "common-catalog-existing" => assert_eq!(fs::read(&catalog).unwrap(), existing),
            "common-catalog-edited" => assert_eq!(fs::read(&catalog).unwrap(), edited),
            _ => assert!(!catalog.try_exists().unwrap()),
        }
        crate::services::provider::claude_direct::settle_tombstones();
        for (app, path, original) in &files {
            assert_eq!(
                current::provider_for(&s.db, app, Purpose::Direct)
                    .unwrap()
                    .as_deref(),
                Some("default")
            );
            let restored = fs::read_to_string(path).unwrap();
            if *app == AppType::Claude {
                assert_eq!(serde_json::from_str::<Value>(&restored).unwrap(), json);
            } else {
                assert_eq!(
                    restored.parse::<toml::Table>().unwrap(),
                    original.parse::<toml::Table>().unwrap()
                );
            }
        }
    }

    fn return_files_case(s: &AppState, rt: &tokio::runtime::Runtime, case: &str) {
        use super::super::tests::pool;
        use crate::codex_config::{get_codex_config_path, get_codex_model_catalog_path};
        use std::fs;
        let claude = crate::config::get_claude_settings_path();
        let codex = get_codex_config_path();
        let catalog = get_codex_model_catalog_path();
        fs::create_dir_all(codex.parent().unwrap()).unwrap();
        let id = if case == "return-relay" {
            "relay"
        } else {
            "custom"
        };
        let host = if case == "return-legacy" {
            API
        } else {
            "https://example.invalid"
        };
        let reference = if case == "return-external" {
            "member-catalog.json".to_owned()
        } else {
            catalog.to_string_lossy().into_owned()
        };
        let original = format!(
            r#"model_provider = "{id}"
model = "gpt-6.3-astra"
model_catalog_json = '{reference}'

[model_providers.{id}]
name = "{id}"
base_url = "{host}/v1"
wire_api = "responses"
supports_websockets = true
experimental_bearer_token = "fake-old"
requires_openai_auth = false
"#
        );
        let original_bytes = br#"{"models":[],"note":"before"}"#;
        fs::write(&codex, &original).unwrap();
        if case != "return-missing-catalog" {
            fs::write(&catalog, original_bytes).unwrap();
        }
        if case == "return-external" {
            fs::write(codex.with_file_name(&reference), original_bytes).unwrap();
        }
        if case == "return-existing" {
            fs::create_dir_all(claude.parent().unwrap()).unwrap();
            fs::write(&claude, r#"{"env":{}}"#).unwrap();
        }
        crate::run_startup_imports(s);
        crate::initialize_common_config_snippets(s);
        assert!(begin_login(s).unwrap());
        let selected = targets(
            s,
            |app| matches!(app, AppType::Codex | AppType::Claude),
            Run::Login,
        );
        let report = rt
            .block_on(load(
                s,
                Run::Login,
                selected,
                4,
                vec![pool(true), pool(false)],
                |id, _, _| async move { Ok((pool(id == "17"), Secret::new("fake-new"))) },
            ))
            .unwrap();
        assert_eq!(report.enabled.len(), 2, "{:?}", report.skipped);
        let generated = fs::read(&catalog).unwrap();
        assert_ne!(generated, original_bytes);
        let active = fs::read_to_string(&codex)
            .unwrap()
            .parse::<toml::Table>()
            .unwrap();
        assert_eq!(
            active["model_providers"]["custom"]["http_headers"]["x-openai-actor-authorization"]
                .as_str(),
            Some("mituan-switch")
        );
        let member = b"{\"member\":true}";
        if case == "return-file" {
            fs::write(&catalog, member).unwrap();
        }
        if case == "return-pointer" {
            let mut doc = fs::read_to_string(&codex)
                .unwrap()
                .parse::<toml_edit::DocumentMut>()
                .unwrap();
            doc["model_catalog_json"] = toml_edit::value("changed.json");
            fs::write(&codex, doc.to_string()).unwrap();
        }
        if case == "return-manual" {
            ProviderService::switch(s, AppType::Codex, "default").unwrap();
            assert_eq!(fs::read(&catalog).unwrap(), original_bytes);
        }
        if case == "return-claude-edit" {
            let mut value: Value = serde_json::from_slice(&fs::read(&claude).unwrap()).unwrap();
            value["theme"] = json!("dark");
            fs::write(&claude, value.to_string()).unwrap();
        }
        rt.block_on(cleanup(s, 4)).unwrap();
        let doc = fs::read_to_string(&codex)
            .unwrap()
            .parse::<toml_edit::DocumentMut>()
            .unwrap();
        let expected = if case == "return-pointer" {
            "changed.json"
        } else {
            &reference
        };
        assert_eq!(doc["model_catalog_json"].as_str(), Some(expected));
        assert!(!doc.to_string().contains("x-openai-actor-authorization"));
        if case == "return-file" {
            assert_eq!(fs::read(&catalog).unwrap(), member);
        } else if case == "return-missing-catalog" {
            // An originally dangling pointer now references the file we created.
            assert_eq!(fs::read(&catalog).unwrap(), generated);
        } else {
            assert_eq!(fs::read(&catalog).unwrap(), original_bytes);
        }
        if case == "return-external" {
            assert_eq!(
                fs::read(codex.with_file_name(&reference)).unwrap(),
                original_bytes
            );
        }
        match case {
            "return-existing" => assert!(claude.exists()),
            "return-claude-edit" => assert_eq!(
                serde_json::from_slice::<Value>(&fs::read(&claude).unwrap()).unwrap()["theme"],
                "dark"
            ),
            _ => assert!(!claude.exists()),
        }
    }

    #[test]
    fn first_login_matrix() {
        let Some(case) = std::env::var_os("MITUAN_FIRST_CASE") else {
            for kind in [
                "return-legacy",
                "return-missing-catalog",
                "return-relay",
                "return-file",
                "return-pointer",
                "return-manual",
                "return-external",
                "return-existing",
                "return-claude-edit",
                "common-only",
                "common-catalog-existing",
                "common-catalog-edited",
                "common-extracted-first",
                "common-mixed",
                "common-changed",
                "common-removed",
                "common-provider-edit",
                "fresh",
                "import",
                "import-legacy",
                "import-failover",
                "import-custom",
                "import-official",
                "edited",
                "invalid",
                "route",
                "stack",
                "upgrade",
                "grok-direct",
                "grok-empty",
                "grok-mcp",
                "grok-created",
                "grok-stash",
                "grok-incomplete",
                "grok-bound",
                "grok-summary",
                "grok-mini",
                "grok-route",
                "grok-edited",
                "grok-unknown",
                "grok-collision",
                "grok-active-collision",
            ] {
                let home = tempfile::tempdir().unwrap();
                let child = std::process::Command::new(std::env::current_exe().unwrap())
                    .args([
                        "mituan::first_login::tests::first_login_matrix",
                        "--exact",
                        "--nocapture",
                    ])
                    .env("MITUAN_FIRST_CASE", kind)
                    .env("CC_SWITCH_TEST_HOME", home.path())
                    .env("HOME", home.path())
                    .env("XDG_CONFIG_HOME", home.path().join(".config"))
                    .current_dir(home.path())
                    .output()
                    .unwrap();
                assert!(
                    child.status.success(),
                    "{kind}: {}",
                    String::from_utf8_lossy(&child.stderr)
                );
            }
            return;
        };
        let home = std::env::current_dir().unwrap();
        assert_eq!(crate::config::get_home_dir().canonicalize().unwrap(), home);
        let case = case.to_str().unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let s = AppState::new(std::sync::Arc::new(Database::init().unwrap()));
        if case.starts_with("return-") {
            return return_files_case(&s, &rt, case);
        }
        if case.starts_with("common-") {
            return common_case(&s, &rt, case);
        }
        if case == "upgrade" {
            device(&s).unwrap();
            assert!(!begin_login(&s).unwrap());
            return;
        }
        assert!(begin_login(&s).unwrap());
        record_success(&s, &Report::incomplete()).unwrap();
        assert_eq!(s.db.get_setting(USED).unwrap(), None);
        assert!(!begin_login(&s).unwrap());
        let mut g = rt.block_on(s.db.get_global_proxy_config()).unwrap();
        g.listen_port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        rt.block_on(s.db.update_global_proxy_config(g)).unwrap();
        if case.starts_with("grok-") {
            return grok_case(&s, &rt, case);
        }
        let imported = case.starts_with("import");
        let mut codex = "model = 'original'\n".to_owned();
        if matches!(case, "import-legacy" | "import-failover" | "import-custom") {
            let base = if case == "import-custom" {
                "https://other.invalid"
            } else {
                API
            };
            codex.push_str(&format!(
                "model_provider = 'custom'\n[model_providers.custom]\nname = 'custom'\nbase_url = '{base}/v1'\nwire_api = 'responses'\n"
            ));
        }
        let source = [
            (
                AppType::Claude,
                crate::config::get_claude_settings_path(),
                r#"{"env":{"ANTHROPIC_MODEL":"original"}}"#,
            ),
            (
                AppType::Codex,
                crate::codex_config::get_codex_config_path(),
                codex.as_str(),
            ),
            (
                AppType::OpenCode,
                crate::opencode_config::get_opencode_config_path().unwrap(),
                r#"{"model":"user/local","provider":{}}"#,
            ),
        ];
        if imported || case == "invalid" {
            for (app, path, body) in &source {
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, if case == "invalid" { "{" } else { body }).unwrap();
                if case == "import-official" && *app == AppType::Codex {
                    std::fs::write(
                        crate::codex_config::get_codex_auth_path(),
                        r#"{"tokens":{"id_token":"fixture"}}"#,
                    )
                    .unwrap();
                }
                if imported && *app != AppType::OpenCode {
                    assert!(ProviderService::import_default_config(&s, app.clone()).unwrap());
                }
            }
        }
        if case == "import-failover" {
            s.db.add_to_failover_queue(&AppType::Codex, "default")
                .unwrap();
        }
        s.db.init_default_official_providers().unwrap();
        let mut report = Report::default();
        for (app, path, _) in source {
            let mut target = Target {
                app: app.clone(),
                prior: baseline(&s, &app),
                defaults: vec![],
            };
            for gpt in [true, false] {
                let pool = super::super::tests::pool(gpt);
                let row = make_card(&app, 4, &pool, &Secret::new("test-only")).unwrap();
                if eligible(&app, pool.pool_type, true) {
                    target.defaults.push(Candidate::new(&row, &pool));
                }
                rt.block_on(store_card(&s, app.clone(), row, "auto", pool.pool_type))
                    .unwrap();
            }
            if case == "edited" {
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(
                    &path,
                    if app == AppType::Codex {
                        "model = 'changed'"
                    } else {
                        r#"{"model":"changed"}"#
                    },
                )
                .unwrap();
            }
            if matches!(case, "route" | "stack") && app != AppType::OpenCode {
                rt.block_on(controller::enter_with_route(
                    &s,
                    &app,
                    case == "stack",
                    Some(&target.defaults[0].id),
                ))
                .unwrap();
                assert_eq!(target.activate(&s, &mut report), Err(ROUTED));
                let catalog = crate::codex_config::get_codex_model_catalog_path();
                if app == AppType::Codex {
                    assert!(catalog.is_file());
                }
                rt.block_on(controller::exit(&s, &app)).unwrap();
                if app == AppType::Codex {
                    assert!(!catalog.try_exists().unwrap());
                }
            } else if matches!(case, "edited" | "invalid") {
                let before = std::fs::read(&path).unwrap();
                assert!(target.activate(&s, &mut report).is_err());
                assert_eq!(std::fs::read(&path).unwrap(), before);
            } else {
                let summary = target
                    .activate(&s, &mut report)
                    .unwrap_or_else(|e| panic!("{}: {e}", app.as_str()));
                report.lines.push(summary);
                if app == AppType::OpenCode {
                    let v = crate::opencode_config::read_opencode_config().unwrap();
                    assert_eq!(v["provider"].as_object().unwrap().len(), 2);
                    if imported {
                        assert_eq!(v["model"], "user/local");
                    }
                } else {
                    let id = current::provider_for(&s.db, &app, Purpose::Direct)
                        .unwrap()
                        .unwrap();
                    assert!(id.ends_with(if app == AppType::Codex {
                        "-gpt-17"
                    } else {
                        "-claude-27"
                    }));
                    assert_eq!(original(&s, &app).unwrap(), target.prior.unwrap().0);
                }
            }
        }
        record_success(&s, &report).unwrap();
        assert_eq!(
            s.db.get_setting(USED).unwrap().is_some(),
            !report.enabled.is_empty()
        );
        if case == "fresh" || imported {
            let mut session = json!({});
            report.attach(&mut session);
            let auto = &session["auto_setup"];
            assert_eq!(auto["enabled"].as_array().unwrap().len(), 4);
            assert_eq!(
                auto["restart_tools"],
                json!(["claude", "codex", "opencode"])
            );
            assert_eq!(auto["enabled"][0]["plan_id"], "27");
            assert_eq!(auto["enabled"][1]["pool_type"], "gpt");
            assert!(auto["enabled"][1]["original_card_name"].is_string());
            assert!(auto["enabled"][2]["original_card_name"].is_null());
            for item in auto["enabled"].as_array().unwrap() {
                let hidden = case == "import-legacy" && item["app"] == "codex";
                assert_eq!(item["original_card_hidden"], hidden);
            }
            if imported {
                let item = &auto["enabled"][1];
                assert_eq!(item["original_card_id"], "default");
                let expected = if case == "import-official" {
                    "OpenAI 官方（原有配置）"
                } else {
                    "default"
                };
                assert_eq!(item["original_card_name"], expected);
                if case == "import-legacy" {
                    assert!(!session["setup"][1].as_str().unwrap().contains("default"));
                }
            }
            assert!(!session.to_string().contains("test-only"));
            rt.block_on(cleanup(&s, 4)).unwrap();
            if imported {
                assert_eq!(
                    current::provider_for(&s.db, &AppType::Codex, Purpose::Direct)
                        .unwrap()
                        .as_deref(),
                    Some("default")
                );
            }
            assert!(!begin_login(&s).unwrap());
        }
    }
}

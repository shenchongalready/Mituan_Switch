//! MITUAN: account, provider creation and logout. Never serialize credentials into IPC results.
mod additive;
pub(crate) mod coexist;
mod error;
mod extended;
mod first_login;
pub(crate) mod imports;
pub(crate) mod gate;
pub(crate) mod quota;
pub(crate) mod updater;
pub(crate) mod visibility;
use crate::{
    mode::{
        controller,
        current::{self, Purpose},
    },
    AppError, AppState, AppType, Provider, ProviderService,
};
use error::{AccountError, AccountResult};
use mituan_account::{Client, DesktopAuth, PoolView, Secret};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::State;

const API: &str = "https://api.ai6xer.cc";
const PANEL: &str = "https://token.ai6xer.cc";
// Visible tools share upstream entry points, not Mituan credentials.
pub const TOOLS: [AppType; 13] = [
    AppType::Claude,
    AppType::ClaudeDesktop,
    AppType::Codex,
    AppType::Gemini,
    AppType::GrokBuild,
    AppType::OpenCode,
    AppType::Mcode,
    AppType::Kimi,
    AppType::Dsh,
    AppType::Agy,
    AppType::WorkBuddy,
    AppType::ZCode,
    AppType::Qoder,
];
const STANDARD: [AppType; 3] = [AppType::Claude, AppType::Codex, AppType::OpenCode];
const CARD_TOOLS: [AppType; 13] = TOOLS;
const PREFIX: &str = "mituan-device-";
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn supported(a: &AppType) -> bool {
    TOOLS.contains(a)
}
// The upstream usage registry names its scanners, not the individual session clients.
pub(crate) fn usage_enabled(source: &str) -> bool {
    TOOLS.iter().any(|app| match app {
        AppType::Claude | AppType::ClaudeDesktop => source == "Claude",
        AppType::Gemini => source == "Gemini",
        AppType::Mcode => source == "MCode",
        _ => source == app.display_name(),
    })
}
pub fn check_import_targets(
    app: Option<&String>,
    apps: Option<&String>,
) -> std::result::Result<(), AppError> {
    let single = app.into_iter().map(String::as_str);
    let multiple = apps.into_iter().flat_map(|s| s.split(','));
    if single
        .chain(multiple)
        .all(|id| id.trim().parse::<AppType>().is_ok_and(|a| supported(&a)))
    {
        Ok(())
    } else {
        Err(AppError::InvalidInput("该工具未开放".into()))
    }
}
pub fn reserved(id: &str) -> bool {
    id.starts_with(PREFIX)
}
fn tag(user: i64) -> String {
    format!("{PREFIX}{user}-")
}
fn restore_slot(a: &AppType) -> String {
    format!("mituan.restore.{}", a.as_str())
}

#[derive(Default)]
pub struct Account(
    tokio::sync::Mutex<DesktopAuth>,
    std::sync::OnceLock<Client>,
    Mutex<quota::Cache>,
    tokio::sync::Mutex<()>,  // single flight for the pool snapshot only
    tokio::sync::RwLock<()>, // don't change owners during a request
);

tokio::task_local! { static WAIT_MS: u128; }

impl Account {
    fn client(&self) -> &Client {
        self.1.get_or_init(|| Client::new(PANEL, format!("{API}/v1")).with_trace(
            |stage, result, status, ms| {
                let wait = WAIT_MS.try_with(|v| *v).unwrap_or(0);
                log::info!("[MITUAN] http stage={stage} result={result} status={status} ms={ms} lock_wait_ms={wait}");
            },
        ))
    }
    async fn read(&self) -> tokio::sync::RwLockReadGuard<'_, ()> {
        self.4.read().await
    }
}

// Upstream provider writes are synchronous. A separate gate covers observation of logout.
static CLOSING: Mutex<bool> = Mutex::new(false);
struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        if let Ok(mut v) = CLOSING.lock() {
            *v = false;
        }
    }
}

pub fn initialize(state: &AppState) -> Result<()> {
    secure(state)?;
    coexist::port(&state.db);
    Ok(())
}

fn secure(state: &AppState) -> Result<()> {
    let db = state.db.conn.lock().map_err(|_| "数据库正忙")?;
    db.execute_batch("PRAGMA secure_delete=ON").map_err(err)?;
    let yes: i64 = db
        .query_row("PRAGMA secure_delete", [], |r| r.get(0))
        .map_err(err)?;
    if yes != 1 {
        return Err("未能开启安全删除".into());
    }
    Ok(())
}
pub fn before_switch(s: &AppState, app: &AppType, id: &str) -> std::result::Result<(), AppError> {
    if !CARD_TOOLS.contains(app) || !reserved(id) {
        return Ok(());
    }
    if *CLOSING
        .lock()
        .map_err(|_| AppError::Message("账号状态异常".into()))?
    {
        return Err(AppError::Message("正在退出米团".into()));
    }
    if app.spec().additive || current::is_proxy(app) {
        return Ok(());
    }
    if *app == AppType::ClaudeDesktop {
        // Preserve upstream's switch.desktop_needs_routing refusal.
        return Ok(());
    }
    if *app == AppType::GrokBuild && id.contains("-claude-") {
        return Err(AppError::Message(
            "Grok Build 使用 MiniMax 需要先切换到路由".into(),
        ));
    }
    if app == &AppType::Codex && id.contains("-claude-") {
        return Err(AppError::Message(
            "Codex 使用 MiniMax 需要先切换到路由或聚合".into(),
        ));
    }
    let old = original(s, app).map_err(AppError::Message)?;
    s.db.set_setting(&restore_slot(app), &old)
}

// Upstream can change auth.json when switching to an account-bound card or
// restoring a stashed login. A model-only fallback must do neither.
fn safe_grok_official(row: Option<&Provider>) -> bool {
    row.is_none_or(|p| {
        p.has_official_category()
            && crate::services::provider::grok_direct::bound_account(p).is_none()
            && p.settings_config["config"]
                .as_str()
                .is_some_and(crate::grok_config::is_official_live_config)
    }) && matches!(crate::grok_auth::stash_path().symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

fn original(s: &AppState, a: &AppType) -> Result<String> {
    let direct = current::provider_for(&s.db, a, Purpose::Direct).map_err(err)?;
    let id = match direct {
        Some(id) if reserved(&id) => {
            s.db.get_setting(&restore_slot(a))
                .map_err(err)?
                .unwrap_or_default()
        }
        Some(id) => id,
        None => format!("{}-official", a.as_str()),
    };
    if id.is_empty() || reserved(&id) || !s.db.provider_exists(&id, a).map_err(err)? {
        return Err("找不到原供应商，请先选一张自己的卡片".into());
    }
    Ok(id)
}
fn make_card(app: &AppType, user: i64, p: &PoolView, key: &Secret) -> Result<Provider> {
    let m = p.allowed_models.first().ok_or("默认模型暂不可用")?;
    let plan = p.plan_id.as_ref().ok_or("缺少计划编号")?;
    if !p.authorized || !extended::supports(app, p.pool_type) {
        return Err("该号池暂不支持桌面接入".into());
    }
    let g = p.pool_type == "gpt";
    let id = format!("{}{}-{}-{}", tag(user), app.as_str(), p.pool_type, plan);
    let key = format!(
        "sk-{}",
        key.expose().strip_prefix("sk-").unwrap_or(key.expose())
    );
    let models = p
        .allowed_models
        .iter()
        .map(|m| json!({"model":m}))
        .collect::<Vec<_>>();
    let display = if g { "GPT" } else { "MiniMax" };
    let title = p.title.trim();
    let suffix = if title.is_empty() || title.eq_ignore_ascii_case(display) {
        String::new()
    } else {
        format!(" · {title}")
    };
    let name = format!("米团 · {display}{suffix}");
    let (format, modes) = match (app, g) {
        (AppType::ClaudeDesktop, _) => ("anthropic", "仅路由或聚合"),
        (AppType::Gemini, _) => ("gemini_native", "直连"),
        (AppType::Agy | AppType::WorkBuddy, _) => ("openai_chat", "直连"),
        (AppType::GrokBuild, false) => ("anthropic", "仅路由"),
        (AppType::Claude, _) => ("anthropic", "直连、路由、聚合"),
        (AppType::Codex, true) => ("openai_responses", "直连、路由、聚合"),
        (AppType::Codex, false) => ("anthropic", "路由、聚合"),
        (_, true) => ("openai_responses", "直连"),
        (_, false) => ("anthropic", "直连"),
    };
    let v = match app {
        AppType::Gemini | AppType::Agy | AppType::GrokBuild => {
            extended::settings(app, &name, &key, &p.allowed_models, g)
        }
        AppType::Claude | AppType::ClaudeDesktop => {
            json!({"env":{"ANTHROPIC_BASE_URL":API,"ANTHROPIC_AUTH_TOKEN":key,"ANTHROPIC_MODEL":m,
                "ANTHROPIC_DEFAULT_SONNET_MODEL":m,"ANTHROPIC_DEFAULT_OPUS_MODEL":m,
                "ANTHROPIC_DEFAULT_FABLE_MODEL":m,"ANTHROPIC_DEFAULT_HAIKU_MODEL":m,
                "CLAUDE_CODE_SUBAGENT_MODEL":m}})
        }
        AppType::Codex => {
            let ws = if g {
                "supports_websockets = true\n"
            } else {
                ""
            };
            json!({"auth":{"OPENAI_API_KEY":key},"config":format!("model_provider = \"custom\"\nmodel = \"{m}\"\n\n[model_providers.custom]\nname = \"custom\"\nbase_url = \"{API}/v1\"\nwire_api = \"responses\"\n{ws}"),"modelCatalog":{"models":models}})
        }
        AppType::OpenCode => {
            json!({"npm":if g{"@ai-sdk/openai"}else{"@ai-sdk/anthropic"},"name":name,"options":{"baseURL":format!("{API}/v1"),"apiKey":key},"models":p.allowed_models.iter().map(|m|(m.clone(),json!({"name":m}))).collect::<serde_json::Map<_,_>>() })
        }
        _ => additive::config(app, g, &name, &key, &p.allowed_models, &id),
    };
    let mut row = Provider::with_id(id, name, v, None);
    row.icon = Some(if g { "openai" } else { "minimax" }.into());
    let mut meta = json!({"apiFormat": format, "usage_script":quota::script()});
    if app == &AppType::Claude {
        meta["stackModels"] = json!(models)
    }
    row.meta = Some(serde_json::from_value(meta).map_err(err)?);
    if *app == AppType::ClaudeDesktop {
        extended::desktop(&mut row, m);
    }
    row.notes = Some(format!(
        "{display} 池{suffix}｜默认模型 {m}｜适用模式 {modes}"
    ));
    Ok(row)
}
fn save(s: &AppState, a: AppType, p: Provider) -> Result<()> {
    secure(s)?;
    if extended::PASSIVE.contains(&a) && reserved(&p.id) {
        return extended::persist(s, a, p);
    }
    let exists = s.db.provider_exists(&p.id, &a).map_err(err)?;
    write_row(s, &a, p, exists, false).map(|_| ())
}

// The same persistence/readback path is used by login and sync. Only an explicit
// additive write may publish a new OpenCode entry, never a default selection.
fn write_row(
    s: &AppState,
    a: &AppType,
    p: Provider,
    exists: bool,
    publish: bool,
) -> Result<Provider> {
    let id = p.id.clone();
    if exists {
        ProviderService::update(s, a.clone(), None, p).map_err(err)?;
    } else if publish && *a == AppType::OpenCode {
        ProviderService::add(s, a.clone(), p, true).map_err(err)?;
    } else {
        ProviderService::add_without_switching(s, a.clone(), p).map_err(err)?;
    }
    let stored =
        s.db.get_provider_by_id(&id, a)
            .map_err(err)?
            .ok_or("未找到卡片")?;
    if reserved(&id) {
        s.db.set_setting(&extended::slot(&id), &extended::digest(&stored))
            .map_err(err)?;
    }
    Ok(stored)
}
fn contains_key(config: &Value) -> Option<&str> {
    [
        "/env/GEMINI_API_KEY",
        "/provider/api_key",
        "/auth/OPENAI_API_KEY",
        "/env/ANTHROPIC_AUTH_TOKEN",
        "/options/apiKey",
        "/apiKey",
    ]
    .iter()
    .find_map(|p| config.pointer(p)?.as_str())
}
fn card_key(config: &Value) -> Option<String> {
    contains_key(config).map(str::to_owned).or_else(|| {
        crate::grok_config::extract_model_config(config.get("config")?.as_str()?)?.api_key
    })
}
// A copy with a new id would escape owner-scoped cleanup.
pub fn check_manual(s: &AppState, p: &Provider, old: Option<&str>) -> Result<()> {
    if reserved(&p.id) || old.is_some_and(reserved) {
        return Err("米团卡片请在米团账号中管理".into());
    }
    if let Some(key) = card_key(&p.settings_config).filter(|v| !v.is_empty()) {
        for app in CARD_TOOLS {
            if s.db
                .get_all_providers(&app)
                .map_err(err)?
                .values()
                .any(|row| {
                    reserved(&row.id) && card_key(&row.settings_config).as_ref() == Some(&key)
                })
            {
                return Err("设备令牌不能复制到普通卡片".into());
            }
        }
    }
    Ok(())
}
fn paths() -> Result<Vec<std::path::PathBuf>> {
    Ok(vec![
        crate::config::get_claude_settings_path(),
        crate::codex_config::get_codex_config_path(),
        crate::codex_config::get_codex_auth_path(),
        crate::opencode_config::get_opencode_config_path().map_err(err)?,
    ])
}
async fn cleanup(s: &AppState, uid: i64) -> AccountResult<()> {
    {
        let mut flag = CLOSING
            .lock()
            .map_err(|_| AccountError::DatabaseUnavailable)?;
        if *flag {
            return Err(AccountError::LogoutInProgress);
        }
        *flag = true;
    }
    let _reset = Reset;
    secure(s).map_err(|_| AccountError::DatabaseUnavailable)?;
    let prefix = tag(uid);
    let mut jobs = vec![];
    let mut keys = vec![];
    for app in STANDARD.into_iter().chain(extended::PASSIVE) {
        let rows =
            s.db.get_all_providers(&app)
                .map_err(|_| AccountError::RestoreFailed)?;
        let mut ids = Vec::new();
        for (id, row) in rows.iter().filter(|(id, _)| id.starts_with(&prefix)) {
            if !extended::PASSIVE.contains(&app)
                || extended::owned(s, row).map_err(|_| AccountError::RestoreFailed)?
            {
                ids.push(id.clone());
            }
        }
        if ids.is_empty() {
            continue;
        }
        for id in &ids {
            let key = card_key(&rows[id].settings_config)
                .filter(|k| !k.is_empty())
                .ok_or(AccountError::RestoreFailed)?;
            keys.push(key.to_owned());
        }
        let prev = if app != AppType::OpenCode
            && current::provider_for(&s.db, &app, Purpose::Direct)
                .map_err(|_| AccountError::RestoreFailed)?
                .is_some_and(|id| ids.contains(&id))
        {
            if extended::PASSIVE.contains(&app) && !current::is_proxy(&app) {
                let active = current::provider_for(&s.db, &app, Purpose::Direct)
                    .map_err(|_| AccountError::RestoreFailed)?
                    .ok_or(AccountError::RestoreFailed)?;
                let row = rows.get(&active).ok_or(AccountError::RestoreFailed)?;
                if !extended::matches_live(&app, row).unwrap_or(false) {
                    return Err(AccountError::RestoreFailed);
                }
            }
            let id = original(s, &app).map_err(|_| AccountError::OriginalNotFound)?;
            if app == AppType::GrokBuild {
                let target = rows.get(&id).ok_or(AccountError::OriginalNotFound)?;
                if (id == crate::database::GROKBUILD_OFFICIAL_PROVIDER_ID
                    || target.has_official_category())
                    && !safe_grok_official(Some(target))
                {
                    return Err(AccountError::RestoreFailed);
                }
            }
            Some(id)
        } else {
            None
        };
        jobs.push((app, ids, prev));
    }
    for (a, ids, prev) in &jobs {
        if current::is_proxy(a)
            && (prev.is_some()
                || ids.iter().any(|id| {
                    current::mode_state(a).routes_to(id)
                        || crate::mode::stack::is_member(a, id).unwrap_or(true)
                }))
        {
            controller::exit(s, a)
                .await
                .map_err(|_| AccountError::RestoreFailed)?;
        }
        if *a == AppType::Agy {
            for id in ids {
                let row =
                    s.db.get_provider_by_id(id, a)
                        .map_err(|_| AccountError::RestoreFailed)?
                        .ok_or(AccountError::RestoreFailed)?;
                extended::clear_agy_profile(&row).map_err(|_| AccountError::RestoreFailed)?;
            }
        }
        if let Some(id) = prev {
            let state = s.clone();
            let app = a.clone();
            let target = id.clone();
            tokio::task::spawn_blocking(move || ProviderService::switch(&state, app, &target))
                .await
                .map_err(|_| AccountError::RestoreFailed)?
                .map_err(|_| AccountError::RestoreFailed)?;
        }
    }
    // Never discard the mapping required for a retry if an external tool changed a live file.
    for (a, ids, _) in &jobs {
        if *a == AppType::OpenCode {
            for id in ids {
                if crate::opencode_config::get_providers()
                    .map_err(|_| AccountError::RestoreFailed)?
                    .contains_key(id)
                {
                    let state = s.clone();
                    let id = id.clone();
                    tokio::task::spawn_blocking(move || {
                        ProviderService::remove_from_live_config(&state, AppType::OpenCode, &id)
                    })
                    .await
                    .map_err(|_| AccountError::RestoreFailed)?
                    .map_err(|_| AccountError::RestoreFailed)?;
                }
            }
        }
    }
    let mut paths = paths().map_err(|_| AccountError::RestoreFailed)?;
    for (app, _, _) in &jobs {
        match app {
            AppType::Gemini => paths.push(crate::gemini_config::get_gemini_env_path()),
            AppType::GrokBuild => paths.push(crate::grok_config::get_grok_config_path()),
            AppType::Agy => paths.push(crate::agy_config::gateway_config_path()),
            _ => {}
        }
    }
    for path in paths {
        if !path.try_exists().map_err(|_| AccountError::RestoreFailed)? {
            continue;
        }
        let b = std::fs::read(path).map_err(|_| AccountError::RestoreFailed)?;
        if keys
            .iter()
            .any(|k| b.windows(k.len()).any(|w| w == k.as_bytes()))
        {
            return Err(AccountError::RestoreFailed);
        }
    }
    let extra = s.clone();
    tokio::task::spawn_blocking(move || additive::cleanup(&extra, uid))
        .await
        .map_err(|_| AccountError::RestoreFailed)?
        .map_err(|_| AccountError::RestoreFailed)?;
    for (a, ids, _) in jobs {
        let state = s.clone();
        tokio::task::spawn_blocking(move || -> AccountResult<()> {
            for id in ids {
                ProviderService::delete(&state, a.clone(), &id)
                    .map_err(|_| AccountError::RestoreFailed)?;
                extended::release(&state, &id).map_err(|_| AccountError::RestoreFailed)?;
                if state
                    .db
                    .provider_exists(&id, &a)
                    .map_err(|_| AccountError::RestoreFailed)?
                {
                    return Err(AccountError::RestoreFailed);
                }
            }
            Ok(())
        })
        .await
        .map_err(|_| AccountError::RestoreFailed)??;
    }
    s.db.checkpoint_wal()
        .map_err(|_| AccountError::RestoreFailed)
}

fn device(state: &AppState) -> Result<String> {
    let slot = "mituan.device";
    if let Some(value) = state.db.get_setting(slot).map_err(err)? {
        return Ok(value);
    }
    let value = uuid::Uuid::new_v4().simple().to_string();
    state.db.set_setting(slot, &value).map_err(err)?;
    Ok(value)
}
fn category(e: &mituan_account::ApiError) -> &'static str {
    use mituan_account::ApiError::*;
    match e {
        Network(_) => "network",
        Incompatible { .. } => "protocol",
        Credentials(_) => "keychain",
        RateLimited => "rate_limit",
        AlreadySignedIn | SessionChanged | Unauthorized | VerificationEnded => "auth",
        TokenDisabled | AccountDisabled => "disabled",
        _ => "rejected",
    }
}

async fn store_card(
    s: &AppState,
    app: AppType,
    row: Provider,
    source: &'static str,
    pool: &'static str,
) -> AccountResult<()> {
    let state = s.clone();
    tokio::task::spawn_blocking(move || {
        let start = std::time::Instant::now();
        let id = row.id.clone();
        let mut stage = "write";
        let result = (|| {
            if extended::PASSIVE.contains(&app) {
                extended::check_saved(&state, &app, &row, source == "manual")
                    .map_err(|_| AccountError::CardWriteFailed)?;
            }
            if additive::APPS.contains(&app) {
                additive::manual(&state, &app, row).map_err(|_| AccountError::CardWriteFailed)?;
                return Ok(());
            }
            save(&state, app.clone(), row).map_err(|_| AccountError::CardWriteFailed)?;
            stage = "readback";
            if !ProviderService::list(&state, app.clone())
                .map_err(|_| AccountError::CardReadbackFailed)?
                .contains_key(&id)
            {
                return Err(AccountError::CardReadbackFailed);
            }
            stage = "listed";
            Ok(())
        })();
        log::info!(
            "[MITUAN] {source} tool={} pool={pool} stage={stage} ok={} ms={}",
            app.as_str(),
            result.is_ok(),
            start.elapsed().as_millis()
        );
        result
    })
    .await
    .map_err(|_| AccountError::CardWriteFailed)?
}

// Radar reads the pool list without an args object. Do not default missing
// arguments for other actions, in particular logout and provisioning.
fn account_args(action: &str, args: Option<Value>) -> AccountResult<Value> {
    match args {
        Some(args) => Ok(args),
        None if action == "pools" => Ok(json!({})),
        None => Err(AccountError::InvalidRequest),
    }
}

#[tauri::command]
pub async fn mituan_account(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    account: State<'_, Account>,
    action: String,
    args: Option<Value>,
) -> AccountResult<Value> {
    let started = std::time::Instant::now();
    let args = account_args(&action, args)?;
    let client = account.client();
    if matches!(action.as_str(), "radar" | "usage" | "pools") {
        let _session = account.read().await;
        if !gate::account_allowed(&action) {
            return Err(AccountError::Unauthorized);
        }
        let result = WAIT_MS
            .scope(started.elapsed().as_millis(), async {
                match action.as_str() {
                    "pools" => quota::snapshot(&app, &state, &account, client)
                        .await
                        .map(|(_, pools)| pools),
                    "radar" => {
                        let request = mituan_account::RadarRequest::parse(&args)
                            .ok_or(AccountError::InvalidRequest)?;
                        Ok(client.radar(request).await?)
                    }
                    _ => Ok(json!(
                        client
                            .display_usage(
                                args["plan"].as_str().ok_or(AccountError::InvalidRequest)?
                            )
                            .await?
                    )),
                }
            })
            .await;
        gate::sync(&app, &action, &result);
        return result;
    }
    let mut auth = account.0.lock().await;
    let _session = if matches!(action.as_str(), "restore" | "login" | "verify" | "logout") {
        Some(account.4.write().await)
    } else {
        None
    };
    if !gate::account_allowed(&action) {
        return Err(AccountError::Unauthorized);
    }
    if matches!(
        action.as_str(),
        "login" | "verify" | "logout" | "restore" | "sync_cards" | "apply_defaults"
    ) {
        quota::clear(&account);
    }
    let result = WAIT_MS
        .scope(
            started.elapsed().as_millis(),
            run_account(&state, &mut auth, client, &action, args),
        )
        .await;
    if matches!(
        action.as_str(),
        "sync_cards" | "detect_apps" | "apply_defaults"
    ) {
        crate::tray::schedule_tray_refresh(&app);
    }
    gate::sync(&app, &action, &result);
    result
}

async fn run_account(
    state: &AppState,
    auth: &mut DesktopAuth,
    client: &Client,
    action: &str,
    args: Value,
) -> AccountResult<Value> {
    let field = |n: &str| args[n].as_str().ok_or(AccountError::InvalidRequest);
    match action {
        "restore" => {
            let session = json!(auth.restore(client).await?);
            if matches!(session["state"].as_str(), Some("signed_in" | "offline")) {
                visibility::detect().await;
            }
            Ok(session)
        }
        "detect_apps" => Ok(json!(visibility::detect().await)),
        "login" | "verify" => {
            use mituan_account::DesktopSession;
            log::info!("[MITUAN] {action} begin");
            let result = if action == "login" {
                auth.login(client, field("username")?, &Secret::new(field("password")?))
                    .await
            } else {
                auth.verify(client, &Secret::new(field("code")?)).await
            };
            let session = result.map_err(|e| {
                log::warn!("[MITUAN] {action} failed={}", category(&e));
                AccountError::from(e)
            })?;
            let mut view = json!(session);
            if matches!(session, DesktopSession::SignedIn { .. }) {
                log::info!("[MITUAN] {action} ok");
                let notes = match first_login::setup(state, client, first_login::Run::Login).await {
                    Ok(notes) => notes,
                    Err(error) if gate::lost_session(error) => return Err(error),
                    Err(_) => {
                        log::warn!("[MITUAN] auto setup incomplete");
                        first_login::Report::incomplete()
                    }
                };
                notes.attach(&mut view);
            } else {
                log::info!("[MITUAN] {action} verify_required");
            }
            Ok(view)
        }
        "cancel" => {
            auth.cancel_verification();
            Ok(Value::Null)
        }
        "apply_defaults" | "sync_cards" => {
            let run = if action == "sync_cards" {
                first_login::Run::Sync
            } else {
                first_login::Run::Defaults
            };
            let mut view = json!({});
            first_login::setup(state, client, run)
                .await?
                .attach(&mut view);
            Ok(view)
        }
        "logout" => {
            let owner = client.owner()?;
            if let Some(id) = owner {
                cleanup(state, id).await?;
            }
            Ok(json!(
                auth.logout_after_cleanup(client, owner, args["disableTokens"].as_bool())
                    .await?
            ))
        }
        _ => Err(AccountError::InvalidRequest),
    }
}

pub fn upstream_dir(path: &std::path::Path) -> bool {
    let real = path.canonicalize().unwrap_or_else(|_| path.into());
    real.components().any(|p| {
        p.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(".cc-switch")
    })
}
#[cfg(test)]
mod tests;

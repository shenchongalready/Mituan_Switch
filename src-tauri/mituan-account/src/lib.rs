//! MITUAN: based on rice_ball_app a27839a. No helper, updater, wallet or web login.
pub use credentials::Secret;
use credentials::{KeyringStore, Store};
use std::sync::Arc;
use tokio::sync::Mutex;
mod account;
mod announcements;
mod auth;
mod desktop;
mod display;
pub use announcements::{Announcement, Announcements};
pub use display::{DisplayCache, DisplayView};
mod health;
mod password;
mod pools;
mod radar;
pub use radar::RadarRequest;
mod session_store;
mod tokens;
mod transport;
pub use desktop::{DesktopAuth, DesktopSession, LogoutReceipt, RemoteLogout};
pub use pools::{Bill, PoolView};
// Closed vocabulary only: no URL, request body, headers, account or server messages.
pub type Trace = fn(&'static str, &'static str, u16, u128);
pub struct Client {
    trace: Trace,
    display: DisplayCache,
    store: Arc<dyn Store>,

    helper_lock: Mutex<()>,
    panel_url: String,
    api_url: String,
    http: std::result::Result<reqwest::Client, reqwest::Error>,
    encryption_key: Mutex<Option<password::CachedKey>>,
    refreshed: Mutex<Option<Session>>,
    persist: std::sync::Mutex<()>,

    #[cfg(test)]
    clock: Option<i64>,
    #[cfg(test)]
    replies: std::sync::Mutex<std::collections::VecDeque<(String, serde_json::Value)>>,
}

impl Client {
    /// 不联网
    pub fn new(panel_url: impl Into<String>, api_url: impl Into<String>) -> Self {
        Self {
            store: Arc::new(KeyringStore),
            trace: |_, _, _, _| {},
            display: DisplayCache::default(),

            helper_lock: Mutex::new(()),
            panel_url: panel_url.into().trim_end_matches('/').to_owned(),
            api_url: api_url.into().trim_end_matches('/').to_owned(),
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(std::time::Duration::from_secs(10))
                .timeout(std::time::Duration::from_secs(20))
                .build(),
            encryption_key: Mutex::new(None),
            refreshed: Mutex::new(None),
            persist: std::sync::Mutex::new(()),

            #[cfg(test)]
            clock: None,
            #[cfg(test)]
            replies: Default::default(),
        }
    }

    pub fn with_trace(mut self, trace: Trace) -> Self {
        self.trace = trace;
        self
    }

    pub fn panel_url(&self) -> &str {
        &self.panel_url
    }
}

#[derive(Clone, Debug)]
pub struct SiteStatus {
    pub login_encryption: bool,
    pub password_login_enabled: bool,
    pub turnstile_check: bool,
}

/// 面板请求用 Bearer 访问令牌；刷新 Cookie 的 Path 是 `/api/user/auth`，不能拿它代替面板鉴权
#[derive(Clone, PartialEq, Eq)]
pub struct Session {
    pub user_id: i64,
    pub username: String,
    /// 只供管理员登录提醒，不作为授权依据；缺少上游 role 时为 false。
    pub admin: bool,
    pub sid: String,
    pub access_token: Secret,
    pub access_expires_at: i64,
    pub refresh_cookie: Secret,
    // 防止把 A 站点的会话传给 B 站点的 Client。
    origin: String,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("user_id", &self.user_id)
            .finish_non_exhaustive()
    }
}

/// 登录了但还要两步验证，这时还不算登录成功
#[derive(Clone, Debug)]
pub struct Pending {
    pub flow_token: Secret,
    pub expires_at: i64,
    pub methods: Vec<String>,
    origin: String,
}

#[derive(Clone, Debug)]
pub enum LoginOutcome {
    Done(Session),
    NeedVerification(Pending),
}

#[derive(Clone, Debug)]
pub struct HelperToken {
    pub limited: bool,
    pub id: i64,
    pub name: String,
    pub group: String,
}

/// 不能只看状态码，要同时看 expired_time、remain_quota、unlimited_quota
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenState {
    Enabled,
    Disabled,
    Expired,
    Exhausted,
}

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("请输入用户名和不超过 128 个字符的密码")]
    InvalidLoginInput,
    #[error("站点未开放密码登录")]
    PasswordLoginDisabled,
    #[error("请输入验证码")]
    MissingVerificationCode,
    #[error("登录验证未通过")]
    LoginRejected,
    #[error("两步验证未通过")]
    VerificationRejected,
    #[error("本地会话与服务器不匹配，请重新登录")]
    InvalidSession,
    #[error("请检查当前计划的授权或设备令牌")]
    PoolUnavailable,
    #[error("请先退出当前账号")]
    AlreadySignedIn,
    #[error("本机登录状态已变化，请重新读取")]
    SessionChanged,
    #[error("本次验证已失效，请重新登录")]
    VerificationEnded,
    #[error("登录已失效")]
    Unauthorized,
    #[error("账号已被禁用，请联系管理员")]
    AccountDisabled,
    #[error("本机卡片已清理，设备令牌未全部确认停用。请重试，或取消勾选后退出并在网页核对。")]
    TokenRetirementUnconfirmed,
    #[error("令牌已停用")]
    TokenDisabled,
    #[error("接口不兼容：{endpoint} 缺少或改了字段 {field}")]
    Incompatible { endpoint: String, field: String },
    #[error("请求太频繁，稍后再试")]
    RateLimited,
    #[error("网络错误：{0}")]
    Network(String),
    #[error("不支持的验证方式：{0}")]
    UnsupportedVerification(String),
    #[error("服务器拒绝：{0}")]
    Rejected(String),
    #[error(transparent)]
    Credentials(#[from] credentials::CredError),
}

pub type Result<T> = std::result::Result<T, ApiError>;
#[cfg(test)]
mod tests;

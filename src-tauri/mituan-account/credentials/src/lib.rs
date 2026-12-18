//! Session and device identity only. Provider keys stay in CC Switch.
use std::collections::HashMap;
use std::fmt;
use std::sync::Mutex;
pub const SERVICE: &str = "cc.ai6xer.mituanswitch.account";
/// 当前账号是哪个，内容是 `<服务器域名>/<用户ID>`，不是秘密
pub const CURRENT_ACCOUNT: &str = "device/current_account";

/// 秘密值：打印时只显示 `***`，要明文只能调 [`Secret::expose`]
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccountRef {
    pub host: String,
    pub user_id: i64,
}

impl AccountRef {
    fn encode(&self) -> String {
        format!("{}/{}", self.host, self.user_id)
    }

    fn decode(raw: &str) -> Option<Self> {
        let (host, id) = raw.rsplit_once('/')?;
        if host.is_empty() || host.contains('/') {
            return None;
        }
        Some(Self {
            host: host.to_string(),
            user_id: id.parse().ok()?,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Session,
    HelperKey,
    HelperKeyState,
    HelperTokenId,
    DeviceBinding(Tool),
    DeviceKey(Tool),
    DeviceGeneration(Tool),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Codex,
    Claude,
}

impl Tool {
    pub const ALL: [Tool; 2] = [Tool::Codex, Tool::Claude];
    pub fn pool_type(self) -> &'static str {
        match self {
            Tool::Codex => "gpt",
            Tool::Claude => "claude",
        }
    }
}

// 保留远端令牌身份，退出时删掉单独存放的密钥。调用方不能仅凭名称跨计划换绑。
#[derive(PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DeviceBinding {
    pub tool: Tool,
    pub plan_id: i64,
    pub token_id: i64,
    pub name: String,
    pub group: String,
    pub disabled: bool,
    /// ID of the retired predecessor. Pre-rotation bindings use the original name.
    #[serde(default)]
    pub generation: i64,
    #[serde(default)]
    pub limited: bool,
}

pub fn device_binding(
    store: &dyn Store,
    account: &AccountRef,
    tool: Tool,
) -> Result<Option<DeviceBinding>> {
    let name = account_entry(account, Kind::DeviceBinding(tool));
    let Some(raw) = store.get(&name)? else {
        return Ok(None);
    };
    serde_json::from_str::<DeviceBinding>(raw.expose())
        .ok()
        .filter(|v| {
            v.tool == tool
                && v.plan_id > 0
                && v.token_id > 0
                && !v.name.is_empty()
                && !v.group.is_empty()
        })
        .map(Some)
        .ok_or(CredError::Corrupt { name })
}

pub fn account_entry(account: &AccountRef, kind: Kind) -> String {
    let name = match kind {
        Kind::Session => "session",
        Kind::HelperKey => "helper_key",
        Kind::HelperKeyState => "helper_key_state",
        Kind::HelperTokenId => "helper_token_id",
        Kind::DeviceBinding(Tool::Codex) => "desktop/codex/binding",
        Kind::DeviceBinding(Tool::Claude) => "desktop/claude/binding",
        Kind::DeviceGeneration(Tool::Codex) => "desktop/codex/generation",
        Kind::DeviceGeneration(Tool::Claude) => "desktop/claude/generation",
        Kind::DeviceKey(Tool::Codex) => "desktop/codex/key",
        Kind::DeviceKey(Tool::Claude) => "desktop/claude/key",
    };
    format!("{}/{}", account.encode(), name)
}

#[derive(Debug, thiserror::Error)]
pub enum CredError {
    #[error("钥匙串不可用：{0}")]
    Keychain(String),
    #[error("钥匙串里的 {name} 内容不对")]
    Corrupt { name: String },
}

pub type Result<T> = std::result::Result<T, CredError>;

pub trait Store: Send + Sync {
    fn put(&self, name: &str, secret: &Secret) -> Result<()>;
    fn get(&self, name: &str) -> Result<Option<Secret>>;
    /// 条目不存在也算成功
    fn delete(&self, name: &str) -> Result<()>;
}

/// 系统钥匙串（macOS）或凭据库（Windows）
pub struct KeyringStore;

impl KeyringStore {
    fn entry(name: &str) -> Result<keyring::Entry> {
        // The upstream home override must isolate keychain entries just like the DB.
        // Keep the service and all ordinary account names unchanged.
        let scoped;
        let name = if let Some(home) = std::env::var_os("CC_SWITCH_TEST_HOME")
            .filter(|h| !h.to_string_lossy().trim().is_empty())
        {
            use std::hash::{DefaultHasher, Hash, Hasher};
            let mut hash = DefaultHasher::new();
            home.hash(&mut hash);
            scoped = format!("test/{:016x}/{name}", hash.finish());
            scoped.as_str()
        } else {
            name
        };
        keyring::Entry::new(SERVICE, name).map_err(|e| CredError::Keychain(e.to_string()))
    }
}

impl Store for KeyringStore {
    fn put(&self, name: &str, secret: &Secret) -> Result<()> {
        Self::entry(name)?
            .set_password(secret.expose())
            .map_err(|e| CredError::Keychain(e.to_string()))
    }

    fn get(&self, name: &str) -> Result<Option<Secret>> {
        match Self::entry(name)?.get_password() {
            Ok(value) => Ok(Some(Secret(value))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(CredError::Keychain(e.to_string())),
        }
    }

    fn delete(&self, name: &str) -> Result<()> {
        match Self::entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(CredError::Keychain(e.to_string())),
        }
    }
}

/// 测试用的内存实现，不碰系统钥匙串
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl Store for MemoryStore {
    fn put(&self, name: &str, secret: &Secret) -> Result<()> {
        self.0
            .lock()
            .unwrap()
            .insert(name.to_string(), secret.0.clone());
        Ok(())
    }

    fn get(&self, name: &str) -> Result<Option<Secret>> {
        Ok(self.0.lock().unwrap().get(name).cloned().map(Secret))
    }

    fn delete(&self, name: &str) -> Result<()> {
        self.0.lock().unwrap().remove(name);
        Ok(())
    }
}

pub fn set_current_account(store: &dyn Store, account: &AccountRef) -> Result<()> {
    store.put(CURRENT_ACCOUNT, &Secret(account.encode()))
}

pub fn current_account(store: &dyn Store) -> Result<Option<AccountRef>> {
    match store.get(CURRENT_ACCOUNT)? {
        None => Ok(None),
        Some(raw) => AccountRef::decode(raw.expose())
            .map(Some)
            .ok_or_else(|| CredError::Corrupt {
                name: CURRENT_ACCOUNT.to_string(),
            }),
    }
}

pub fn clear_current_account(store: &dyn Store) -> Result<()> {
    store.delete(CURRENT_ACCOUNT)
}

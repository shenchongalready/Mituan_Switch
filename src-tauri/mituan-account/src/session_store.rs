use credentials::{AccountRef, Kind, Secret, Store};
use serde::{Deserialize, Serialize};

use crate::{ApiError, Client, Result, Session};

// 不实现 Debug：序列化只写入 Store，不交给前端或文件。
#[derive(Serialize, Deserialize)]
struct StoredSession {
    version: u8,
    origin: String,
    user_id: i64,
    username: String,
    #[serde(default)]
    admin: bool,
    sid: String,
    access_token: String,
    access_expires_at: i64,
    refresh_cookie: String,
}

pub(crate) fn store_error() -> ApiError {
    // Store 的底层错误可能带条目内容，统一为可展示的固定提示。
    credentials::CredError::Keychain("无法读写会话，请检查系统凭据库".into()).into()
}

impl Client {
    pub(crate) fn account(&self, user_id: i64) -> Result<AccountRef> {
        let url = self.server_url()?;
        let host = match url.port() {
            Some(port) => format!("{}:{port}", url.host_str().unwrap()),
            None => url.host_str().unwrap().to_owned(),
        };
        Ok(AccountRef { host, user_id })
    }

    /// J1：调用方在登录、2FA 或任何会话方法返回后调用；生产用 KeyringStore，测试用 MemoryStore。
    pub fn save_session(&self, store: &dyn Store, session: &Session) -> Result<()> {
        self.check_session(session)?;
        let account = self.account(session.user_id)?;
        let entry = credentials::account_entry(&account, Kind::Session);
        let previous = store.get(&entry).map_err(|_| store_error())?;
        let saved = StoredSession {
            version: 1,
            origin: session.origin.clone(),
            user_id: session.user_id,
            username: session.username.clone(),
            admin: session.admin,
            sid: session.sid.clone(),
            access_token: session.access_token.expose().into(),
            access_expires_at: session.access_expires_at,
            refresh_cookie: session.refresh_cookie.expose().into(),
        };
        let json = serde_json::to_string(&saved).map_err(|_| store_error())?;
        store
            .put(&entry, &Secret::new(json))
            .map_err(|_| store_error())?;
        if credentials::set_current_account(store, &account).is_err() {
            let rollback = match previous {
                Some(value) => store.put(&entry, &value),
                None => store.delete(&entry),
            };
            rollback.map_err(|_| store_error())?;
            return Err(store_error());
        }
        Ok(())
    }

    pub fn load_session(&self, store: &dyn Store) -> Result<Option<Session>> {
        let Some(account) = credentials::current_account(store).map_err(|_| store_error())? else {
            return Ok(None);
        };
        self.load_account_session(store, &account)
    }

    pub(crate) fn load_account_session(
        &self,
        store: &dyn Store,
        account: &AccountRef,
    ) -> Result<Option<Session>> {
        if account.user_id <= 0 || account.host != self.account(account.user_id)?.host {
            return Ok(None);
        }
        let entry = credentials::account_entry(account, Kind::Session);
        let Some(raw) = store.get(&entry).map_err(|_| store_error())? else {
            return Ok(None);
        };
        let saved: StoredSession = serde_json::from_str(raw.expose()).map_err(|_| store_error())?;
        if saved.version != 1 || saved.user_id != account.user_id || saved.access_expires_at <= 0 {
            return Err(store_error());
        }
        let session = Session {
            origin: saved.origin,
            user_id: saved.user_id,
            username: saved.username,
            admin: saved.admin,
            sid: saved.sid,
            access_token: Secret::new(saved.access_token),
            access_expires_at: saved.access_expires_at,
            refresh_cookie: Secret::new(saved.refresh_cookie),
        };
        self.check_session(&session).map_err(|_| store_error())?;
        Ok(Some(session))
    }

    /// 命令层在每次会话方法返回后调用。会话被拒只清Session，账号被禁再拦截Key；不把已失效会话存回去。
    pub fn persist_session_result<T>(
        &self,
        store: &dyn Store,
        session: &Session,
        result: Result<T>,
    ) -> Result<T> {
        let _persist = self.persist.lock().map_err(|_| store_error())?;
        let current = self.load_session(store)?;
        if !current.as_ref().is_some_and(|s| {
            s.user_id == session.user_id && s.sid == session.sid && s.origin == session.origin
        }) {
            return Err(ApiError::SessionChanged);
        }
        if matches!(
            &result,
            Err(ApiError::Unauthorized | ApiError::AccountDisabled)
        ) {
            let account = self.account(session.user_id)?;
            if matches!(&result, Err(ApiError::AccountDisabled)) {
                store
                    .put(
                        &credentials::account_entry(&account, Kind::HelperKeyState),
                        &Secret::new("account_disabled"),
                    )
                    .map_err(|_| store_error())?;
                clear_device_keys(store, &account)?;
            }
            store
                .delete(&credentials::account_entry(&account, Kind::Session))
                .map_err(|_| store_error())?;
        } else if current.as_ref() != Some(session) {
            // A slower GET must never restore the cookie preceding a parallel refresh.
            let Ok(latest) = self.refreshed.try_lock() else {
                // The newer refresh owns persistence, even if its HTTP call is still in flight.
                return result;
            };
            if latest.as_ref().is_some_and(|new| {
                new.sid == session.sid
                    && new.user_id == session.user_id
                    && (new.access_token != session.access_token
                        || new.refresh_cookie != session.refresh_cookie)
            }) {
                return result;
            }
            self.save_session(store, session)?;
        }
        result
    }

    /// 退出成功后清理；保留 HelperTokenId、设备备份密钥和配置备份。
    pub fn clear_session(&self, store: &dyn Store, session: &Session) -> Result<()> {
        if session.origin != self.origin()? {
            return Err(ApiError::InvalidSession);
        }
        self.clear_account_credentials(store, &self.account(session.user_id)?)
    }

    /// 会话已过期时仍允许明确退出：清掉本面板当前账号的本地凭据，不动设备令牌ID和备份密钥。
    pub fn clear_current_credentials(&self, store: &dyn Store) -> Result<()> {
        if let Some(account) = credentials::current_account(store).map_err(|_| store_error())? {
            if account != self.account(account.user_id)? {
                return Err(ApiError::InvalidSession);
            }
            self.clear_account_credentials(store, &account)?;
        }
        Ok(())
    }

    fn clear_account_credentials(&self, store: &dyn Store, account: &AccountRef) -> Result<()> {
        // 先停止助手供钥。即使后续删除失败，也不能让残留的 Key 继续被取用。
        clear_device_keys(store, account)?;
        for kind in [Kind::HelperKeyState, Kind::HelperKey, Kind::Session] {
            store
                .delete(&credentials::account_entry(account, kind))
                .map_err(|_| store_error())?;
        }
        if credentials::current_account(store)
            .map_err(|_| store_error())?
            .as_ref()
            == Some(account)
        {
            credentials::clear_current_account(store).map_err(|_| store_error())?;
        }
        Ok(())
    }
}

fn clear_device_keys(store: &dyn Store, account: &AccountRef) -> Result<()> {
    for tool in credentials::Tool::ALL {
        store
            .delete(&credentials::account_entry(account, Kind::DeviceKey(tool)))
            .map_err(|_| store_error())?;
    }
    Ok(())
}

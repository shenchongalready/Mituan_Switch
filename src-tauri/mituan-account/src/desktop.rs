//! 米团桌面端的账号会话。调用者持有同一把账户锁，二次验证只保存在内存。
use credentials::{Kind, Secret, account_entry};
use serde::Serialize;

use crate::{ApiError, Client, LoginOutcome, Pending, Result, Session, session_store::store_error};

#[derive(Default)]
pub struct DesktopAuth {
    pending: Option<Pending>,
}

/// 唯一传给界面的身份数据。离线时不能用上次的账号信息授权。
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DesktopSession {
    SignedOut,
    VerificationRequired { expires_at: i64 },
    SignedIn { username: String },
    Offline,
    Expired,
    AccountDisabled,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteLogout {
    Confirmed,
    Unconfirmed,
    NoSession,
}

/// 只有本机凭据清理成功才返回。remote 仅描述面板会话，和设备令牌无关。
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct LogoutReceipt {
    pub remote: RemoteLogout,
}

impl DesktopAuth {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn cancel_verification(&mut self) {
        self.pending = None;
    }

    fn require_signed_out(&mut self, client: &Client) -> Result<()> {
        if client.load_session(client.store.as_ref())?.is_some() {
            self.cancel_verification();
            return Err(ApiError::AlreadySignedIn);
        }
        Ok(())
    }

    pub async fn login(
        &mut self,
        client: &Client,
        username: &str,
        password: &Secret,
    ) -> Result<DesktopSession> {
        self.cancel_verification();
        self.require_signed_out(client)?;
        match client.login(username.trim(), password).await? {
            LoginOutcome::NeedVerification(pending) => {
                let expires_at = pending.expires_at;
                self.pending = Some(pending);
                Ok(DesktopSession::VerificationRequired { expires_at })
            }
            LoginOutcome::Done(session) => self.finish(client, session).await,
        }
    }

    pub async fn verify(&mut self, client: &Client, code: &Secret) -> Result<DesktopSession> {
        self.require_signed_out(client)?;
        let pending = self.pending.as_ref().ok_or(ApiError::VerificationEnded)?;
        match client.verify_2fa(pending, code.expose().trim()).await {
            Ok(session) => self.finish(client, session).await,
            Err(error) => {
                if matches!(
                    error,
                    ApiError::VerificationEnded
                        | ApiError::Unauthorized
                        | ApiError::AccountDisabled
                ) {
                    self.cancel_verification();
                }
                Err(error)
            }
        }
    }

    async fn finish(&mut self, client: &Client, mut session: Session) -> Result<DesktopSession> {
        // 验证成功即消费本次流程。凭据库失败时不能再次使用同一验证码。
        self.cancel_verification();
        let saved = self.require_signed_out(client).and_then(|_| {
            // 已过期的面板会话仍可能有正在使用的工具凭据。换号必须先完整退出。
            if let Some(account) = current_account(client)?
                && account.user_id != session.user_id
            {
                return Err(ApiError::AlreadySignedIn);
            }
            client.save_session(client.store.as_ref(), &session)?;
            Ok(())
        });
        if let Err(error) = saved {
            // 避免遗留本机无法恢复的登录。失败时仍报告本地保存错误。
            let _ = client.logout(&mut session).await;
            return Err(error);
        }
        let username = session.username.clone();
        Ok(DesktopSession::SignedIn { username })
    }

    pub async fn restore(&mut self, client: &Client) -> Result<DesktopSession> {
        let store = client.store.as_ref();
        let disk = client.load_session(store)?;
        let Some(mut session) = disk.clone() else {
            return Ok(match &self.pending {
                Some(pending) => DesktopSession::VerificationRequired {
                    expires_at: pending.expires_at,
                },
                None => match current_account(client)? {
                    Some(account)
                        if helper_state(client, &account)?
                            .as_ref()
                            .is_some_and(|s| s.expose() == "account_disabled") =>
                    {
                        DesktopSession::AccountDisabled
                    }
                    Some(_) => DesktopSession::Expired,
                    None => DesktopSession::SignedOut,
                },
            });
        };
        self.cancel_verification();
        let result = client.verify_identity(&mut session).await;
        // 另一个进程可能已切换账号，或已为同一会话写入新的刷新凭据。
        if client.load_session(store)? != disk
            || current_account(client)?.is_some_and(|a| a.user_id != session.user_id)
        {
            self.reset();
            *client.refreshed.lock().await = None;
            return Err(ApiError::SessionChanged);
        }
        // /self 失败前也可能已轮换 Cookie。先检查会话归属、保存轮换或清理失效会话。
        let result = client.persist_session_result(store, &session, result);
        match result {
            Ok(()) => Ok(DesktopSession::SignedIn {
                username: session.username,
            }),
            Err(ApiError::Network(_)) => Ok(DesktopSession::Offline),
            Err(ApiError::Unauthorized | ApiError::AccountDisabled) => {
                *client.refreshed.lock().await = None;
                if matches!(result, Err(ApiError::AccountDisabled)) {
                    Ok(DesktopSession::AccountDisabled)
                } else {
                    Ok(DesktopSession::Expired)
                }
            }
            Err(error) => Err(error),
        }
    }

    /// The host must have finished restoring this owner's tools and removing cards.
    pub async fn logout_after_cleanup(
        &mut self,
        client: &Client,
        owner: Option<i64>,
        disable_tokens: Option<bool>,
    ) -> Result<LogoutReceipt> {
        self.cancel_verification();
        let store = client.store.as_ref();
        let account = current_account(client)?;
        if account.as_ref().map(|a| a.user_id) != owner {
            return Err(ApiError::SessionChanged);
        }
        if let Some(id) = owner.filter(|_| disable_tokens != Some(false)) {
            client
                .retire_bound_tokens(id)
                .await
                .map_err(|_| ApiError::TokenRetirementUnconfirmed)?;
        }
        // A stop can rotate the refresh cookie. Use the latest session on sign-out.
        if current_account(client)? != account {
            return Err(ApiError::SessionChanged);
        }
        let disk = client.load_session(store)?;
        let mut session = disk.clone();
        let remote = match &mut session {
            Some(session) => match client.logout(session).await {
                Ok(()) => RemoteLogout::Confirmed,
                Err(_) => RemoteLogout::Unconfirmed,
            },
            None => RemoteLogout::NoSession,
        };
        *client.refreshed.lock().await = None;
        // 远程请求期间如有另一进程换号，不清除新会话。
        if current_account(client)? != account || client.load_session(store)? != disk {
            self.reset();
            return Err(ApiError::SessionChanged);
        }
        client.clear_current_credentials(store)?;
        self.reset();
        Ok(LogoutReceipt { remote })
    }
}

fn current_account(client: &Client) -> Result<Option<credentials::AccountRef>> {
    let current = credentials::current_account(client.store.as_ref()).map_err(|_| store_error())?;
    if let Some(account) = &current
        && (account.user_id <= 0 || *account != client.account(account.user_id)?)
    {
        return Err(ApiError::SessionChanged);
    }
    Ok(current)
}

fn helper_state(client: &Client, account: &credentials::AccountRef) -> Result<Option<Secret>> {
    client
        .store
        .get(&account_entry(account, Kind::HelperKeyState))
        .map_err(|_| store_error())
}

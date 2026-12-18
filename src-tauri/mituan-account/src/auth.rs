use credentials::Secret;
use reqwest::{
    Method,
    cookie::{CookieStore, Jar},
    header::{AUTHORIZATION, COOKIE, HeaderMap, HeaderValue, ORIGIN, SET_COOKIE},
};
use serde_json::{Value, json};

use crate::{
    ApiError, Client, LoginOutcome, Pending, Result, Session, SiteStatus,
    transport::{Response, incompatible, integer, text},
};

const LOGIN: &str = "/api/user/login?turnstile=";
const VERIFY: &str = "/api/user/login/2fa";
const REFRESH: &str = "/api/user/auth/refresh";
const LOGOUT: &str = "/api/user/auth/logout";

fn invalid_local_session() -> ApiError {
    ApiError::Rejected("本地会话内容无效或与服务器不匹配，请重新登录".into())
}

impl Client {
    pub async fn status(&self) -> Result<SiteStatus> {
        let endpoint = "/api/status";
        let response = self
            .send(Method::GET, endpoint, HeaderMap::new(), None)
            .await?;
        let data = response.data(endpoint)?;
        let flag = |name| {
            data.get(name)
                .and_then(Value::as_bool)
                .ok_or_else(|| incompatible(endpoint, name))
        };
        Ok(SiteStatus {
            login_encryption: flag("password_login_encryption_enabled")?,
            password_login_enabled: flag("password_login_enabled")?,
            turnstile_check: flag("turnstile_check")?,
        })
    }

    pub async fn login(&self, username: &str, password: &Secret) -> Result<LoginOutcome> {
        let result = self.login_inner(username, password).await;
        if result.is_err() {
            *self.encryption_key.lock().await = None;
        }
        result
    }

    async fn login_inner(&self, username: &str, password: &Secret) -> Result<LoginOutcome> {
        if username.is_empty()
            || password.expose().is_empty()
            || password.expose().chars().count() > 128
        {
            return Err(ApiError::Rejected(
                "请输入用户名和不超过 128 个字符的密码".into(),
            ));
        }
        let status = self.status().await?;
        if !status.password_login_enabled {
            return Err(ApiError::Rejected("站点未开放密码登录".into()));
        }
        if status.turnstile_check {
            return Err(ApiError::UnsupportedVerification("Turnstile".into()));
        }
        // 和 api.ts 一样，passwordEncryptionEnabled 不上 wire；失败时不降级明文重试。
        let mut body = if status.login_encryption {
            self.encrypted_password(password.expose()).await?
        } else {
            json!({"password": password.expose()})
        };
        body["username"] = json!(username);
        let response = self
            .send(Method::POST, LOGIN, HeaderMap::new(), Some(body))
            .await?;
        let data = response.data(LOGIN)?;
        match data.get("require_verification") {
            Some(Value::Bool(true)) => Ok(LoginOutcome::NeedVerification(self.pending(data)?)),
            None | Some(Value::Bool(false)) => {
                Ok(LoginOutcome::Done(self.session(&response, LOGIN)?))
            }
            _ => Err(incompatible(LOGIN, "require_verification")),
        }
    }

    fn pending(&self, data: &Value) -> Result<Pending> {
        let flow_token = Secret::new(text(data, "flow_token", LOGIN)?);
        let expires_at = integer(data, "expires_at", LOGIN)?;
        if expires_at <= 0 {
            return Err(incompatible(LOGIN, "expires_at"));
        }
        let options = data
            .get("methods")
            .and_then(Value::as_array)
            .ok_or_else(|| incompatible(LOGIN, "methods"))?;
        let mut methods = Vec::new();
        for option in options {
            let name = text(option, "method", LOGIN)?;
            let available = option
                .get("available")
                .and_then(Value::as_bool)
                .ok_or_else(|| incompatible(LOGIN, "methods.available"))?;
            if available {
                methods.push(name.to_owned());
            }
        }
        if !methods.iter().any(|method| method == "2fa") {
            return Err(ApiError::UnsupportedVerification(
                "当前验证方式，首期仅支持 2FA".into(),
            ));
        }
        Ok(Pending {
            flow_token,
            expires_at,
            methods,
            origin: self.origin()?,
        })
    }

    pub async fn verify_2fa(&self, pending: &Pending, code: &str) -> Result<Session> {
        if pending.origin != self.origin()? {
            return Err(invalid_local_session());
        }
        if pending.expires_at <= 0 {
            return Err(incompatible(VERIFY, "expires_at"));
        }
        if !pending.methods.iter().any(|method| method == "2fa") {
            return Err(ApiError::UnsupportedVerification(
                "当前验证方式，首期仅支持 2FA".into(),
            ));
        }
        if code.is_empty() {
            return Err(ApiError::Rejected("请输入验证码".into()));
        }
        let response = self
            .send(
                Method::POST,
                VERIFY,
                HeaderMap::new(),
                Some(json!({"flow_token": pending.flow_token.expose(), "code": code})),
            )
            .await?;
        if response.has_code("AUTH_FLOW_INVALID")
            || response.has_code("SECURITY_VERIFICATION_LOCKED")
        {
            return Err(ApiError::VerificationEnded);
        }
        self.session(&response, VERIFY)
    }

    fn session(&self, response: &Response, endpoint: &str) -> Result<Session> {
        let data = response.data(endpoint)?;
        if text(data, "token_type", endpoint)? != "Bearer" {
            return Err(incompatible(endpoint, "token_type"));
        }
        let access_token = Secret::new(text(data, "access_token", endpoint)?);
        let access_expires_at = integer(data, "access_expires_at", endpoint)?;
        // 和上游 isAuthBundle 一样只验证格式；服务器负责有效期，本机可能有时钟偏差。
        if access_expires_at <= 0 {
            return Err(incompatible(endpoint, "access_expires_at"));
        }
        let sid = text(&data["session"], "sid", endpoint)?.to_owned();
        let user_id = integer(&data["user"], "id", endpoint)?;
        if user_id <= 0 {
            return Err(incompatible(endpoint, "user.id"));
        }
        let username = text(&data["user"], "username", endpoint)?.to_owned();
        let refresh_cookie = self.refresh_cookie(response, endpoint, &sid)?;
        let session = Session {
            user_id,
            username,
            admin: data["user"]["role"].as_i64().is_some_and(|role| role >= 10),
            sid,
            access_token,
            access_expires_at,
            refresh_cookie,
            origin: self.origin()?,
        };
        self.check_session(&session)?;
        Ok(session)
    }

    fn refresh_cookie(&self, response: &Response, endpoint: &str, sid: &str) -> Result<Secret> {
        let cookies = response.headers.get_all(SET_COOKIE);
        let mut count = 0;
        for header in &cookies {
            let raw = header
                .to_str()
                .map_err(|_| incompatible(endpoint, "Set-Cookie"))?;
            if raw
                .split(';')
                .next()
                .unwrap_or("")
                .starts_with("new_api_refresh=")
            {
                count += 1;
                if !raw.split(';').skip(1).any(|attribute| {
                    attribute
                        .trim()
                        .split_once('=')
                        .is_some_and(|(name, value)| {
                            name.eq_ignore_ascii_case("path") && value == "/api/user/auth"
                        })
                }) {
                    return Err(incompatible(endpoint, "refresh Cookie Path"));
                }
            }
        }
        if count != 1 {
            return Err(incompatible(endpoint, "refresh Cookie"));
        }
        // 使用 reqwest 自带的 Cookie 库核对域、路径、有效期，Jar 仅活在本次响应中。
        let jar = Jar::default();
        let url = self
            .server_url()?
            .join(endpoint)
            .map_err(|_| incompatible(endpoint, "URL"))?;
        jar.set_cookies(&mut cookies.iter(), &url);
        let refresh_url = self
            .server_url()?
            .join(REFRESH)
            .map_err(|_| incompatible(endpoint, "URL"))?;
        let header = jar
            .cookies(&refresh_url)
            .ok_or_else(|| incompatible(endpoint, "refresh Cookie"))?;
        let raw = header
            .to_str()
            .map_err(|_| incompatible(endpoint, "refresh Cookie"))?;
        let pair = raw
            .split(';')
            .map(str::trim)
            .find(|item| item.starts_with("new_api_refresh="))
            .ok_or_else(|| incompatible(endpoint, "refresh Cookie"))?;
        if !pair.starts_with(&format!("new_api_refresh={sid}.")) || pair.ends_with('.') {
            return Err(incompatible(endpoint, "refresh Cookie SID"));
        }
        Ok(Secret::new(pair))
    }

    pub(crate) fn check_session(&self, session: &Session) -> Result<()> {
        if session.origin != self.origin()?
            || session.user_id <= 0
            || session.username.is_empty()
            || session.sid.is_empty()
            || session.access_token.expose().is_empty()
            || !session
                .refresh_cookie
                .expose()
                .starts_with(&format!("new_api_refresh={}.", session.sid))
            || session.refresh_cookie.expose().contains(';')
        {
            return Err(invalid_local_session());
        }
        for value in [
            session.sid.as_str(),
            session.access_token.expose(),
            session.refresh_cookie.expose(),
        ] {
            HeaderValue::from_str(value).map_err(|_| invalid_local_session())?;
        }
        Ok(())
    }

    fn auth_headers(&self, session: &Session, bearer: bool) -> Result<HeaderMap> {
        self.check_session(session)?;
        let mut headers = HeaderMap::new();
        let mut insert = |name, value: &str| -> Result<()> {
            let mut header = HeaderValue::from_str(value).map_err(|_| invalid_local_session())?;
            header.set_sensitive(true);
            headers.insert(name, header);
            Ok(())
        };
        insert(COOKIE, session.refresh_cookie.expose())?;
        insert(
            reqwest::header::HeaderName::from_static("x-auth-session"),
            &session.sid,
        )?;
        insert(ORIGIN, &self.origin()?)?;
        if bearer {
            insert(
                AUTHORIZATION,
                &format!("Bearer {}", session.access_token.expose()),
            )?;
        }
        Ok(headers)
    }

    pub(crate) async fn refresh_session(&self, session: &mut Session) -> Result<()> {
        self.check_session(session)?;
        let mut latest = self.refreshed.lock().await;
        if let Some(cached) = latest.as_ref()
            && cached.sid == session.sid
            && cached.user_id == session.user_id
            && (cached.access_token != session.access_token
                || cached.refresh_cookie != session.refresh_cookie)
        {
            // 访问令牌过期也必须继承最新 Cookie，旧 Cookie 重用会导致服务器吊销整个会话。
            *session = cached.clone();
            if session.access_expires_at > self.now() {
                return Ok(());
            }
        }
        // rc.47 auth-session.ts 的竞争退避；不重试 429、网络错误或普通登录。
        for attempt in 0..=3 {
            let response = self
                .send(
                    Method::POST,
                    REFRESH,
                    self.auth_headers(session, false)?,
                    None,
                )
                .await?;
            if response.status == 409 && response.has_code("AUTH_REFRESH_RACE") {
                if let Some(delay) = [80, 200, 500].get(attempt) {
                    tokio::time::sleep(std::time::Duration::from_millis(*delay)).await;
                    continue;
                }
                return Err(ApiError::Network("会话刷新竞争，请稍后重试".into()));
            }
            if response.status == 401 {
                *latest = None;
                session.clear_secrets();
                return Err(if response.has_code("AUTH_USER_DISABLED") {
                    ApiError::AccountDisabled
                } else {
                    ApiError::Unauthorized
                });
            }
            let renewed = self.session(&response, REFRESH)?;
            if renewed.user_id != session.user_id || renewed.sid != session.sid {
                return Err(incompatible(REFRESH, "会话身份"));
            }
            *latest = Some(renewed.clone());
            *session = renewed;
            return Ok(());
        }
        unreachable!("last refresh race returns an error")
    }

    pub async fn logout(&self, session: &mut Session) -> Result<()> {
        for attempt in 0..=1 {
            let response = self
                .send(
                    Method::POST,
                    LOGOUT,
                    self.auth_headers(session, true)?,
                    None,
                )
                .await?;
            if attempt == 0 && response.status == 409 && response.has_code("AUTH_SESSION_MISMATCH")
            {
                // 刷新被拒不能证明服务端已处理退出。调用方仍可清理本地凭据。
                self.refresh_session(session).await?;
                continue;
            }
            response.success(LOGOUT)?;
            let mut latest = self.refreshed.lock().await;
            if latest
                .as_ref()
                .is_some_and(|cached| cached.sid == session.sid)
            {
                *latest = None;
            }
            session.clear_secrets();
            return Ok(());
        }
        unreachable!("second logout returns its result")
    }
}

impl Session {
    fn clear_secrets(&mut self) {
        self.access_token = Secret::new("");
        self.refresh_cookie = Secret::new("");
        self.access_expires_at = 0;
    }
}

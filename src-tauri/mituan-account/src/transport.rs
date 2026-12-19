use std::time::{SystemTime, UNIX_EPOCH};

use reqwest::{Method, Url, header::HeaderMap};
use serde_json::Value;

use crate::{ApiError, Client, Result};

// Ordinary panel responses are capped at 1 MiB. Radar includes score history.
const MAX_RESPONSE: usize = 1024 * 1024;
const MAX_RADAR_RESPONSE: usize = 6 * 1024 * 1024;

pub(crate) struct Response {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Value,
}

pub(crate) fn incompatible(endpoint: &str, field: &str) -> ApiError {
    ApiError::Incompatible {
        endpoint: endpoint.into(),
        field: field.into(),
    }
}

pub(crate) fn text<'a>(value: &'a Value, field: &str, endpoint: &str) -> Result<&'a str> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| incompatible(endpoint, field))
}

pub(crate) fn integer(value: &Value, field: &str, endpoint: &str) -> Result<i64> {
    value
        .get(field)
        .and_then(Value::as_i64)
        .ok_or_else(|| incompatible(endpoint, field))
}

impl Response {
    pub fn success(&self, endpoint: &str) -> Result<()> {
        if self.status == 401 && self.has_code("AUTH_USER_DISABLED") {
            return Err(ApiError::AccountDisabled);
        }
        match self.status {
            401 => return Err(ApiError::Unauthorized),
            429 => return Err(ApiError::RateLimited),
            500..=599 => return Err(ApiError::Network("服务暂时不可用".into())),
            200..=299 => {}
            _ => return Err(ApiError::Rejected("请求被拒绝，请重新确认登录状态".into())),
        }
        match self.body.get("success").and_then(Value::as_bool) {
            Some(true) => Ok(()),
            // 不透传服务器的 message/code：其中可能回显提交过的凭据。
            Some(false) => Err(match endpoint {
                crate::auth::LOGIN => ApiError::LoginRejected,
                crate::auth::VERIFY => ApiError::VerificationRejected,
                _ => ApiError::Rejected("请求未通过校验".into()),
            }),
            None => Err(incompatible(endpoint, "success")),
        }
    }

    pub fn data(&self, endpoint: &str) -> Result<&Value> {
        self.success(endpoint)?;
        self.body
            .get("data")
            .filter(|data| data.is_object())
            .ok_or_else(|| incompatible(endpoint, "data"))
    }

    pub fn has_code(&self, code: &str) -> bool {
        self.body.get("code").and_then(Value::as_str) == Some(code)
    }
}

impl Client {
    pub(crate) fn server_url(&self) -> Result<Url> {
        let url =
            Url::parse(&self.panel_url).map_err(|_| ApiError::Rejected("服务器地址无效".into()))?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err(ApiError::Rejected(
                "服务器地址须为不带路径、凭据或查询参数的 HTTPS 地址".into(),
            ));
        }
        Ok(url)
    }

    /// 后续 helper_provider／key_check 使用；绝不拿面板地址推导调用地址。
    pub fn api_base_url(&self) -> Result<String> {
        let url =
            Url::parse(&self.api_url).map_err(|_| ApiError::Rejected("调用地址无效".into()))?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/v1"
        {
            return Err(ApiError::Rejected(
                "调用地址须为不带凭据或查询参数的 HTTPS /v1 地址".into(),
            ));
        }
        Ok(url.to_string())
    }

    pub(crate) fn origin(&self) -> Result<String> {
        Ok(self.server_url()?.origin().ascii_serialization())
    }

    pub(crate) fn now(&self) -> i64 {
        #[cfg(test)]
        if let Some(now) = self.clock {
            return now;
        }
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
    }

    pub(crate) async fn send(
        &self,
        method: Method,
        endpoint: &str,
        headers: HeaderMap,
        body: Option<Value>,
    ) -> Result<Response> {
        let base = self.server_url()?;
        if !endpoint.starts_with("/api/") {
            return Err(ApiError::Rejected("客户端不支持该接口".into()));
        }
        let url = base
            .join(endpoint)
            .map_err(|_| incompatible(endpoint, "URL"))?;
        self.send_to_url(method, url, endpoint, headers, body).await
    }

    // 仅内部面板传输和固定的 /v1/models 使用；调用者先验证各自地址。
    pub(crate) async fn send_to_url(
        &self,
        method: Method,
        url: Url,
        endpoint: &str,
        headers: HeaderMap,
        body: Option<Value>,
    ) -> Result<Response> {
        #[cfg(test)]
        if self.panel_url == "https://example.invalid" {
            let step = self.replies.lock().unwrap().pop_front();
            if let Some((path, data)) = step {
                assert_eq!(path, endpoint);
                if endpoint.starts_with(crate::radar::PREFIX) {
                    assert_eq!(method, Method::GET);
                    assert_eq!(headers["authorization"], "Bearer fake");
                    assert!(body.is_none());
                }
                if let Some(status) = data["mock_status"].as_u64() {
                    return Ok(Response {
                        status: status as u16,
                        headers: HeaderMap::new(),
                        body: data["mock_body"].clone(),
                    });
                }
                if endpoint == "/api/token/?status_only=true" {
                    assert_eq!(method, Method::PUT);
                    assert_eq!(body, Some(serde_json::json!({"id":data["id"],"status":2})));
                }
                if data.get("disconnect") == Some(&Value::Bool(true)) {
                    return Err(ApiError::Network("simulated disconnect".into()));
                }
                let mut headers = HeaderMap::new();
                headers.insert(
                    "set-cookie",
                    "new_api_refresh=test.fake; Path=/api/user/auth; Secure; HttpOnly"
                        .parse()
                        .unwrap(),
                );
                return Ok(Response {
                    status: 200,
                    headers,
                    body: serde_json::json!({"success":true,"data":data}),
                });
            } else {
                panic!("Unexpected panel call {endpoint}")
            }
        }
        let stage = match endpoint.split('?').next().unwrap_or("") {
            "/api/status" => "status",
            "/api/user/login/encryption-key" => "challenge",
            "/api/user/login" => "login",
            "/api/user/login/2fa" => "verify",
            "/api/user/auth/refresh" => "refresh",
            "/api/subscription/self/managed" => "pools",
            "/api/user/auth/logout" => "logout",
            "/api/subscription/self/usage" => "usage",
            path if path.starts_with(crate::radar::PREFIX) => "radar",
            "/api/user/self" => "identity",
            "/api/token/" if method == Method::PUT => "retire",
            "/api/token/" if method == Method::POST => "issue",
            "/api/token/" if method == Method::GET => "lookup",
            path if path.starts_with("/api/token/") && path.ends_with("/key") => "fetch",
            _ => "other",
        };
        let start = std::time::Instant::now();
        let trace =
            |result, status| (self.trace)(stage, result, status, start.elapsed().as_millis());
        let http = self.http.as_ref().map_err(|_| {
            trace("init", 0);
            ApiError::Network("无法初始化 HTTP 客户端".into())
        })?;
        let mut request = http.request(method, url).headers(headers);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let mut response = request.send().await.map_err(|e| {
            trace(failure(&e), 0);
            network_error(e)
        })?;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let limit = if endpoint.starts_with(crate::radar::PREFIX) {
            MAX_RADAR_RESPONSE
        } else {
            MAX_RESPONSE
        };
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            trace("oversize", status);
            return Err(incompatible(endpoint, "响应大小"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| {
            trace("read_failed", status);
            network_error(e)
        })? {
            if bytes.len() + chunk.len() > limit {
                trace("oversize", status);
                return Err(incompatible(endpoint, "响应大小"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let body = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) if !(200..300).contains(&status) => Value::Null,
            Err(_) => {
                trace("invalid_json", status);
                return Err(incompatible(endpoint, "JSON 响应"));
            }
        };
        trace(
            if body["success"] == false {
                "rejected"
            } else {
                "received"
            },
            status,
        );
        Ok(Response {
            status,
            headers,
            body,
        })
    }
}

fn network_error(error: reqwest::Error) -> ApiError {
    let message = if error.is_timeout() {
        "连接超时，请稍后重试"
    } else {
        "连接失败，请检查网络和服务器地址"
    };
    ApiError::Network(message.into())
}

// reqwest errors may embed URLs. Only return static categories, even for chained I/O errors.
fn failure(e: &reqwest::Error) -> &'static str {
    use std::{error::Error, io::ErrorKind};
    if e.is_timeout() {
        return if e.is_connect() {
            "connect_timeout"
        } else {
            "request_timeout"
        };
    }
    let mut source = e.source();
    while let Some(cause) = source {
        if let Some(io) = cause.downcast_ref::<std::io::Error>() {
            match io.kind() {
                ErrorKind::ConnectionRefused => return "refused",
                ErrorKind::ConnectionReset => return "reset",
                ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable => return "unreachable",
                ErrorKind::UnexpectedEof => return "eof",
                _ => {}
            }
        }
        let detail = cause.to_string().to_ascii_lowercase();
        if detail.contains("dns") || detail.contains("lookup address") {
            return "dns";
        }
        if detail.contains("certificate") || detail.contains("tls") {
            return "tls";
        }
        source = cause.source();
    }
    if e.is_connect() {
        "connect_failed"
    } else {
        "send_failed"
    }
}

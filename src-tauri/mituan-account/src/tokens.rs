use std::collections::HashSet;

use credentials::{Kind, Secret, account_entry};
use reqwest::{
    Method,
    header::{AUTHORIZATION, HeaderMap, HeaderValue},
};
use serde_json::Value;

use crate::{
    ApiError, Client, HelperToken, Result, Session,
    session_store::store_error,
    transport::{Response, incompatible, integer},
};

const PAGE_SIZE: i64 = 100; // 上游 GetPageQuery 的上限。
const MAX_PAGES: i64 = 100; // AI 选定的客户端保护上限；超出时报错，不能当作未找到。

impl Client {
    pub(crate) async fn panel_request(
        &self,
        session: &mut Session,
        method: Method,
        endpoint: &str,
        body: Option<Value>,
    ) -> Result<Response> {
        self.check_session(session)?;
        if session.access_expires_at <= self.now() {
            self.refresh_session(session).await?;
        }
        for attempt in 0..=1 {
            let mut headers = HeaderMap::new();
            let mut value =
                HeaderValue::from_str(&format!("Bearer {}", session.access_token.expose()))
                    .map_err(|_| ApiError::Rejected("本地会话格式无效".into()))?;
            value.set_sensitive(true);
            headers.insert(AUTHORIZATION, value);
            let response = self
                .send(method.clone(), endpoint, headers, body.clone())
                .await?;
            if response.status != 401 || response.has_code("AUTH_USER_DISABLED") || attempt == 1 {
                return Ok(response);
            }
            self.refresh_session(session).await?;
        }
        unreachable!("second response returns")
    }
    pub(crate) async fn find_helper(
        &self,
        session: &mut Session,
        name: &str,
        group: &str,
        saved_id: Option<i64>,
        desktop: bool,
    ) -> Result<Option<HelperToken>> {
        let mut ids = HashSet::new();
        let mut found = None;
        let mut total = None;
        for page in 1..=MAX_PAGES {
            let endpoint = format!("/api/token/?p={page}&page_size={PAGE_SIZE}");
            let response = self
                .panel_request(session, Method::GET, &endpoint, None)
                .await?;
            let data = response.data(&endpoint)?;
            let count = integer(data, "total", &endpoint)?;
            let items = data
                .get("items")
                .and_then(Value::as_array)
                .ok_or_else(|| incompatible(&endpoint, "items"))?;
            if integer(data, "page", &endpoint)? != page
                || integer(data, "page_size", &endpoint)? != PAGE_SIZE
                || !(0..=PAGE_SIZE * MAX_PAGES).contains(&count)
                || total.is_some_and(|old| old != count)
                || items.len() as i64 != (count - (page - 1) * PAGE_SIZE).clamp(0, PAGE_SIZE)
            {
                return Err(incompatible(&endpoint, "分页内容变化，请重试"));
            }
            total = Some(count);
            for item in items {
                let id = integer(item, "id", &endpoint)?;
                if id <= 0
                    || !ids.insert(id)
                    || integer(item, "user_id", &endpoint)? != session.user_id
                {
                    return Err(incompatible(&endpoint, "令牌归属或重复 ID"));
                }
                let actual_name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .ok_or_else(|| incompatible(&endpoint, "name"))?;
                let actual_group = item
                    .get("group")
                    .and_then(Value::as_str)
                    .ok_or_else(|| incompatible(&endpoint, "group"))?;
                if saved_id == Some(id) && (actual_name != name || actual_group != group) {
                    if desktop {
                        return Err(ApiError::TokenDisabled);
                    }
                    return Err(ApiError::Rejected(
                        "已保存令牌与名称或分组设置不一致，请确认后再操作".into(),
                    ));
                }
                if actual_name != name {
                    continue;
                }
                if actual_group != group || found.is_some() {
                    if desktop {
                        return Err(ApiError::TokenDisabled);
                    }
                    return Err(ApiError::Rejected(
                        "同名令牌的分组不一致或有重复，请先在面板确认".into(),
                    ));
                }
                if desktop
                    && (saved_id.is_some_and(|old| old != id) || item["cross_group_retry"] != false)
                {
                    return Err(ApiError::TokenDisabled);
                }
                let state = crate::health::parse_token_state(item, &endpoint, self.now())?;
                if state != crate::TokenState::Enabled {
                    if !desktop && saved_id == Some(id) {
                        let account = self.account(session.user_id)?;
                        self.store
                            .put(
                                &account_entry(&account, Kind::HelperKeyState),
                                &Secret::new(state.storage_value()),
                            )
                            .map_err(|_| store_error())?;
                    }
                    return Err(ApiError::TokenDisabled);
                }
                found = Some(HelperToken {
                    limited: item["model_limits_enabled"] == true,
                    id,
                    name: name.into(),
                    group: group.into(),
                });
            }
            if page * PAGE_SIZE >= count {
                return Ok(found);
            }
        }
        Err(incompatible("/api/token/", "分页上限"))
    }
}
pub(crate) fn validate_key(key: &Secret) -> Result<()> {
    if key.expose().is_empty()
        || key.expose().bytes().any(|b| !b.is_ascii_graphic())
        || key.expose().contains('*')
    {
        return Err(incompatible("/api/token/:id/key", "key"));
    }
    HeaderValue::from_str(key.expose()).map_err(|_| incompatible("/api/token/:id/key", "key"))?;
    Ok(())
}

use crate::{
    Result, TokenState,
    transport::{incompatible, integer},
};
use serde_json::Value;
pub(crate) fn parse_token_state(data: &Value, endpoint: &str, now: i64) -> Result<TokenState> {
    let status = integer(data, "status", endpoint)?;
    let expires = integer(data, "expired_time", endpoint)?;
    let remaining = integer(data, "remain_quota", endpoint)?;
    let unlimited = data
        .get("unlimited_quota")
        .and_then(Value::as_bool)
        .ok_or_else(|| incompatible(endpoint, "unlimited_quota"))?;
    if !(1..=4).contains(&status) {
        return Err(incompatible(endpoint, "status"));
    }
    Ok(if status == 2 {
        TokenState::Disabled
    } else if status == 3 || (expires != -1 && expires < now) {
        TokenState::Expired
    } else if status == 4 || (!unlimited && remaining <= 0) {
        TokenState::Exhausted
    } else {
        TokenState::Enabled
    })
}

impl TokenState {
    pub fn storage_value(self) -> &'static str {
        match self {
            Self::Enabled => "enabled",
            Self::Disabled => "disabled",
            Self::Expired => "expired",
            Self::Exhausted => "exhausted",
        }
    }
}

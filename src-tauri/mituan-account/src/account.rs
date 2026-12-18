use reqwest::Method;

use crate::{
    ApiError, Client, Result, Session,
    transport::{incompatible, integer, text},
};

const WALLET: &str = "/api/user/self";

impl Client {
    async fn self_data(&self, session: &mut Session) -> Result<serde_json::Value> {
        let mut response = self
            .panel_request(session, Method::GET, WALLET, None)
            .await?;
        let data = response.data(WALLET)?;
        if integer(data, "id", WALLET)? != session.user_id {
            return Err(incompatible(WALLET, "id"));
        }
        match integer(data, "status", WALLET)? {
            1 => {}
            2 => return Err(ApiError::AccountDisabled),
            _ => return Err(incompatible(WALLET, "status")),
        }
        Ok(response.body["data"].take())
    }

    pub(crate) async fn verify_identity(&self, session: &mut Session) -> Result<()> {
        let data = self.self_data(session).await?;
        session.username = text(&data, "username", WALLET)?.into();
        session.admin = data["role"].as_i64().is_some_and(|role| role >= 10);
        Ok(())
    }
}

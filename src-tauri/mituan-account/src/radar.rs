//! MITUAN: one foreground request using the existing panel session.
use crate::{Client, Result, transport::incompatible};
use reqwest::Method;
use serde_json::Value;

pub(crate) const PREFIX: &str = "/api/subscription/self/radar/";

pub struct RadarRequest<'a> {
    section: &'a str,
    model: Option<&'a str>,
}

impl<'a> RadarRequest<'a> {
    pub fn parse(args: &'a Value) -> Option<Self> {
        let section = args["section"].as_str()?;
        let model = match section {
            "iq" | "speed" | "effort" | "mode" | "reset" => None,
            "curve" => Some(
                args["model"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())?,
            ),
            _ => return None,
        };
        Some(Self { section, model })
    }
}

impl Client {
    pub async fn radar(&self, request: RadarRequest<'_>) -> Result<Value> {
        let mut session = self.desktop_session()?;
        let mut endpoint = format!("{PREFIX}{}", request.section);
        if let Some(model) = request.model {
            let mut url = self.server_url()?;
            url.query_pairs_mut().append_pair("model", model);
            endpoint.push('?');
            endpoint.push_str(url.query().unwrap_or_default());
        }
        let result = self
            .panel_request(&mut session, Method::GET, &endpoint, None)
            .await
            .and_then(|mut response| {
                // Only validate the shared envelope. The UI owns the section schemas.
                let snapshot = response.data(&endpoint)?;
                if snapshot["data"].is_null()
                    || !snapshot["fetched_at"].is_i64()
                    || !snapshot["stale"].is_boolean()
                {
                    return Err(incompatible(&endpoint, "radar snapshot"));
                }
                let mut snapshot = response.body["data"].take();
                if let Some(fields) = snapshot.as_object_mut() {
                    fields.retain(|k, _| matches!(k.as_str(), "data" | "fetched_at" | "stale"));
                }
                Ok(snapshot)
            });
        self.persist_session_result(self.store.as_ref(), &session, result)
    }
}

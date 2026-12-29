//! MITUAN: public panel data only. Never use these fields for billing or authorization.
use crate::{Announcements, Client, Result, transport::Response};
use reqwest::{Method, header::HeaderMap};
use serde::Serialize;
use serde_json::{Number, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

pub(crate) const STATUS: &str = "/api/status";

#[derive(Clone, Default, Serialize)]
struct Display {
    quota_per_unit: Option<Number>,
    quota_display_type: Option<String>,
    usd_exchange_rate: Option<Number>,
    custom_currency_symbol: Option<String>,
    custom_currency_exchange_rate: Option<Number>,
}

impl Display {
    fn read(data: &Value) -> Self {
        // Treat missing or malformed values independently. Never copy unrelated status data.
        Self {
            quota_per_unit: data["quota_per_unit"].as_number().cloned(),
            quota_display_type: data["quota_display_type"].as_str().map(str::to_owned),
            usd_exchange_rate: data["usd_exchange_rate"].as_number().cloned(),
            custom_currency_symbol: data["custom_currency_symbol"].as_str().map(str::to_owned),
            custom_currency_exchange_rate: data["custom_currency_exchange_rate"]
                .as_number()
                .cloned(),
        }
    }
}

type Snapshot<T> = Arc<Mutex<Option<(Instant, T)>>>;

#[derive(Clone, Default)]
pub struct DisplayCache {
    rates: Snapshot<Display>,
    announcements: Snapshot<Announcements>,
}

#[derive(Serialize)]
pub struct DisplayView<T> {
    #[serde(flatten)]
    record: T,
    #[serde(flatten)]
    display: Display,
}

impl Client {
    pub fn with_display_cache(mut self, cache: DisplayCache) -> Self {
        self.display = cache;
        self
    }

    async fn fetch_status(&self) -> Result<Response> {
        self.send(Method::GET, STATUS, HeaderMap::new(), None).await
    }

    // Authentication always requests fresh flags. A failed refresh invalidates old rates.
    pub(crate) async fn public_status(&self) -> Result<Response> {
        let mut cached = self.display.rates.lock().await;
        *cached = None;
        let response = self.fetch_status().await?;
        let data = response.data(STATUS)?;
        *cached = Some((Instant::now(), Display::read(data)));
        // Reuse login/formatting reads, but never wait for a separate announcement fetch.
        if let Ok(mut notices) = self.display.announcements.try_lock() {
            *notices = Some((Instant::now(), Announcements::read(data)));
        }
        Ok(response)
    }

    pub async fn announcements(&self) -> Announcements {
        let mut cached = self.display.announcements.lock().await;
        if let Some((at, notices)) = cached.as_ref()
            && at.elapsed() < Duration::from_secs(300)
        {
            return notices.clone();
        }
        // Restored sessions may lack a login snapshot. Cache failures too, without
        // clearing rates or treating a public endpoint error as session expiry.
        let notices = self
            .fetch_status()
            .await
            .and_then(|response| response.data(STATUS).map(Announcements::read))
            .unwrap_or_default();
        *cached = Some((Instant::now(), notices.clone()));
        notices
    }

    async fn quota_display(&self) -> Display {
        if let Some((at, display)) = self.display.rates.lock().await.as_ref()
            && at.elapsed() < Duration::from_secs(60)
        {
            return display.clone();
        }
        // Restored sessions may have no login-time snapshot. Failure must not hide the ledger.
        if self.public_status().await.is_err() {
            return Display::default();
        }
        self.display
            .rates
            .lock()
            .await
            .as_ref()
            .map(|(_, d)| d.clone())
            .unwrap_or_default()
    }

    pub async fn display_pools(&self) -> Result<Vec<DisplayView<crate::PoolView>>> {
        let rows = self.list().await?;
        let display = self.quota_display().await;
        Ok(rows
            .into_iter()
            .map(|record| DisplayView {
                record,
                display: display.clone(),
            })
            .collect())
    }

    pub async fn display_usage(&self, plan: &str) -> Result<DisplayView<crate::Bill>> {
        let record = self.bill(plan).await?;
        Ok(DisplayView {
            record,
            display: self.quota_display().await,
        })
    }
}

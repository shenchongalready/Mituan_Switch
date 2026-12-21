//! MITUAN: updater 2.10 exits early on a 200 response containing HTML.
//! Check manifests one at a time. Download and verification never fall back.
use std::time::Duration;
use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::Update;

pub(crate) async fn check<R: Runtime>(app: &AppHandle<R>) -> Result<Option<Update>, String> {
    let endpoints: Vec<url::Url> = serde_json::from_value(
        app.config()
            .plugins
            .0
            .get("updater")
            .and_then(|cfg| cfg.get("endpoints"))
            .cloned()
            .ok_or("未配置更新地址")?,
    )
    .map_err(|e| e.to_string())?;
    // A mirror may still have the installed version after the other source has
    // published an update. Prefer the first upgrade, then any valid no-update.
    let mut no_update = false;
    let mut last_error = "未配置更新地址".to_owned();
    for endpoint in endpoints {
        let result = match crate::app_update::updater_builder(app)
            .endpoints(vec![endpoint])
            .and_then(|builder| builder.timeout(Duration::from_secs(10)).build())
        {
            Ok(updater) => updater.check().await,
            Err(e) => Err(e),
        };
        match result {
            Ok(Some(update)) => return Ok(Some(update)),
            Ok(None) => no_update = true,
            Err(e) => last_error = e.to_string(),
        }
    }
    if no_update {
        Ok(None)
    } else {
        Err(last_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{http::StatusCode, routing::get, Json, Router};
    use serde_json::json;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    // Use the locked plugin's real manifest parser. No downloads or live endpoints.
    async fn probe(first: &str, second: &str) -> Result<Option<String>, String> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let artifact = format!("{base}/unused");
        let manifest = move |version| {
            let body = json!({"version": version, "url": artifact, "signature": "unused"});
            get(move || async move { Json(body) })
        };
        let routes = Router::new()
            .route("/same", manifest("1.0.0"))
            .route("/new", manifest("1.0.1"))
            .route("/empty", get(|| async { StatusCode::NO_CONTENT }))
            .route("/bad", get(|| async { "invalid JSON" }));
        let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        let mut context = mock_context(noop_assets());
        context.package_info_mut().version = "1.0.0".parse().unwrap();
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({
                "dangerousInsecureTransportProtocol": true,
                "pubkey": "unused",
                "endpoints": [format!("{base}/{first}"), format!("{base}/{second}")]
            }),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let result = check(app.handle()).await;
        server.abort();
        result.map(|update| update.map(|item| item.version))
    }

    #[tokio::test]
    async fn same_version_does_not_hide_backup_update() {
        assert_eq!(
            probe("same", "new").await.unwrap().as_deref(),
            Some("1.0.1")
        );
    }

    #[tokio::test]
    async fn no_content_does_not_hide_backup_update() {
        assert_eq!(
            probe("empty", "new").await.unwrap().as_deref(),
            Some("1.0.1")
        );
    }

    #[tokio::test]
    async fn both_same_version_mean_no_update() {
        assert_eq!(probe("same", "same").await.unwrap(), None);
    }

    #[tokio::test]
    async fn no_update_beats_one_failure_in_either_order() {
        assert_eq!(probe("same", "bad").await.unwrap(), None);
        assert_eq!(probe("missing", "empty").await.unwrap(), None);
    }

    #[tokio::test]
    async fn only_failures_return_an_error() {
        assert!(probe("bad", "missing").await.is_err());
        assert_eq!(probe("bad", "new").await.unwrap().as_deref(), Some("1.0.1"));
    }
}

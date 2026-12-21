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
    let mut last_error = "未配置更新地址".to_owned();
    for endpoint in endpoints {
        let updater = crate::app_update::updater_builder(app)
            .endpoints(vec![endpoint])
            .and_then(|builder| builder.timeout(Duration::from_secs(10)).build())
            .map_err(|e| e.to_string())?;
        match updater.check().await {
            Ok(result) => return Ok(result), // 204 or a valid current version is authoritative
            Err(e) => last_error = e.to_string(),
        }
    }
    Err(last_error)
}

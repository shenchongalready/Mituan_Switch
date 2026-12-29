//! MITUAN: system maintenance alerts are independent of the window's unread dot.
use super::{gate, Account, AppState};
use crate::Database;
use mituan_account::Announcements;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
#[cfg(not(target_os = "macos"))]
use tauri_plugin_notification::NotificationExt;

const LAST_ID: &str = "mituan.announcements.last_notified_id";
const CHANGED: &str = "mituan-announcements-changed";

pub(crate) fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        use tokio::time::{interval_at, Instant, MissedTickBehavior};
        let mut timer = interval_at(
            Instant::now() + Duration::from_secs(60),
            Duration::from_secs(600),
        );
        timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            check(&app).await;
        }
    });
}

pub(super) async fn read_if_online(account: &Account) -> Option<Announcements> {
    if !gate::account_allowed("announcements") {
        return None;
    }
    // The request is public. Do not hold the logout lock over the network.
    account.client().refresh_announcements().await.ok()
}

async fn check(app: &AppHandle) {
    let account = app.state::<Account>();
    let Some(feed) = read_if_online(&account).await else {
        return;
    };
    let body = {
        let _session = account.read().await;
        if !gate::account_allowed("announcements") || !feed.enabled {
            return;
        }
        let Some(change) = advance(&app.state::<AppState>().db, &feed) else {
            return;
        };
        let _ = app.emit_to("main", CHANGED, ());
        change.body
    };
    let Some(body) = body else { return };
    const TITLE: &str = "Mituan Switch 维护公告";
    #[cfg(not(target_os = "macos"))]
    let _ = app.notification().builder().title(TITLE).body(body).show();
    #[cfg(target_os = "macos")]
    tauri::async_runtime::spawn(async move {
        // A pending system prompt must not stall polling or ask a second time.
        static PENDING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let Ok(_guard) = PENDING.try_lock() else {
            return;
        };
        if mac_allowed().await && gate::account_allowed("announcements") {
            // Use the plugin backend's async entry point. Its blocking variant
            // rejects delivery when the main run loop is busy handling UI events.
            let _ = notify_rust::Notification::new()
                .summary(TITLE)
                .body(&body)
                .show_async()
                .await;
        }
    });
}

// The desktop plugin's permission_state() always reports Granted in 2.4.0.
#[cfg(target_os = "macos")]
async fn mac_allowed() -> bool {
    use mac_usernotifications::{get_notification_settings, request_auth, AuthorizationStatus::*};
    match get_notification_settings()
        .await
        .map(|s| s.authorization_status)
    {
        Ok(NotDetermined) => request_auth().await.unwrap_or(false),
        Ok(Authorized | Provisional | Ephemeral) => true,
        _ => false,
    }
}

struct Change {
    body: Option<String>,
}

// One writer. Persist before notifying so a restart or denied permission cannot
// replay an alert. Announcement order is publication time, not necessarily ID.
fn advance(db: &Database, feed: &Announcements) -> Option<Change> {
    let latest = feed.items.iter().map(|item| item.id).max().unwrap_or(0);
    let previous = db
        .get_setting(LAST_ID)
        .ok()?
        .and_then(|s| s.parse::<i64>().ok());
    if previous.is_some_and(|id| latest <= id) {
        return None;
    }
    db.set_setting(LAST_ID, &latest.to_string()).ok()?;
    let previous = previous?;
    let mut maintenance = feed
        .items
        .iter()
        .filter(|n| n.id > previous && matches!(n.kind.as_str(), "warning" | "error"));
    let body = maintenance.next().map(|first| {
        let mut title = title(&first.content);
        let more = maintenance.count();
        if more > 0 {
            title.push_str(&format!(" 等 {} 条", more + 1));
        }
        title
    });
    Some(Change { body })
}

fn title(content: &str) -> String {
    use regex::Regex;
    use std::sync::LazyLock;
    static BREAK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>|</(?:p|div|li|h[1-6])>").unwrap());
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"<[^>]*>|!\[[^\]]*\]\([^)]*\)|\[([^\]]*)\]\([^)]*\)").unwrap()
    });
    static HIDDEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?is)<!--.*?-->|<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>")
            .unwrap()
    });
    let visible = HIDDEN.replace_all(content, "");
    let lines = BREAK.replace_all(&visible, "\n");
    let text = MARKUP.replace_all(&lines, "$1");
    let first = text
        .lines()
        .map(|s| {
            s.trim_start_matches([' ', '\t', '#', '>', '*', '-', '+'])
                .trim()
        })
        .find(|line| {
            !line.is_empty()
                && !(line.starts_with("/mituan/") && !line.contains(char::is_whitespace))
        })
        .unwrap_or("维护公告");
    first
        .split(" / ")
        .next()
        .unwrap_or(first)
        .trim()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '*' | '`' | '~'))
        .take(60)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use mituan_account::Announcement;

    fn feed(rows: &[(i64, &str, &str)]) -> Announcements {
        Announcements {
            enabled: true,
            items: rows
                .iter()
                .map(|&(id, kind, content)| Announcement {
                    id,
                    kind: kind.into(),
                    content: content.into(),
                    extra: String::new(),
                    published_at: id,
                })
                .collect(),
        }
    }

    #[test]
    fn first_run_records_max_id_and_does_not_replay_old_maintenance() {
        let db = Database::memory().unwrap();
        let existing = feed(&[(3, "warning", "旧公告"), (5, "error", "旧故障")]);
        assert!(advance(&db, &existing).is_none());
        assert_eq!(db.get_setting(LAST_ID).unwrap().as_deref(), Some("5"));
        assert!(advance(&db, &existing).is_none());
        assert!(advance(&db, &feed(&[(3, "warning", "旧公告")])).is_none());
        assert_eq!(db.get_setting(LAST_ID).unwrap().as_deref(), Some("5"));
    }

    #[test]
    fn features_and_models_refresh_the_window_without_system_notification() {
        let db = Database::memory().unwrap();
        assert!(advance(&db, &feed(&[])).is_none());
        let notices = feed(&[
            (3, "default", "功能"),
            (2, "ongoing", "模型"),
            (1, "success", "新增"),
        ]);
        assert!(advance(&db, &notices).unwrap().body.is_none());
        assert!(advance(&db, &notices).is_none());
    }

    #[test]
    fn new_maintenance_is_combined_once_and_only_uses_the_chinese_title() {
        let db = Database::memory().unwrap();
        db.set_setting(LAST_ID, "3").unwrap();
        let notices = feed(&[
            (8, "success", "功能"),
            (7, "error", "\n## **服务维护** / Maintenance\n详情"),
            (5, "warning", "较早"),
            (3, "warning", "旧"),
        ]);
        assert_eq!(
            advance(&db, &notices).unwrap().body.as_deref(),
            Some("服务维护 等 2 条")
        );
        assert!(advance(&db, &notices).is_none());
        let single = feed(&[(9, "warning", "<p>维护中</p><p>详情</p>")]);
        assert_eq!(
            advance(&db, &single).unwrap().body.as_deref(),
            Some("维护中")
        );
        assert_eq!(
            title("/mituan/status\n# **线路升级** <script>private()</script> / Maintenance"),
            "线路升级"
        );
        assert_eq!(title(&"测".repeat(70)), "测".repeat(60));
    }
}

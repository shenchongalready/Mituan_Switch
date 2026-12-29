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
        let mut state = PollState::default();
        loop {
            timer.tick().await;
            state.check(&app).await;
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

const TITLE: &str = "Mituan Switch 维护公告";

#[derive(Default)]
struct PollState {
    last_event: Option<i64>,
    #[cfg(target_os = "macos")]
    permission: mac::Permission,
}

impl PollState {
    async fn check(&mut self, app: &AppHandle) {
        if !gate::account_allowed("announcements") {
            return;
        }
        // Prompt on the first online tick, even when no new bulletin exists.
        #[cfg(target_os = "macos")]
        self.permission.prepare().await;

        let account = app.state::<Account>();
        let Some(feed) = read_if_online(&account).await else {
            return;
        };
        let state = app.state::<AppState>();
        let change = {
            let _session = account.read().await;
            if !gate::account_allowed("announcements") || !feed.enabled {
                return;
            }
            let Some(change) = advance(&state.db, &feed) else {
                return;
            };
            if self.observe(change.latest) {
                let _ = app.emit_to("main", CHANGED, ());
            }
            change
        };
        let Some(body) = change.body else { return };
        #[cfg(not(target_os = "macos"))]
        let _ = app.notification().builder().title(TITLE).body(body).show();
        #[cfg(target_os = "macos")]
        if self
            .permission
            .deliver(&body, || gate::account_allowed("announcements"))
            .await
        {
            let _ = state.db.set_setting(LAST_ID, &change.latest.to_string());
        }
    }

    // A retry of notification delivery must not trigger another frontend refresh.
    fn observe(&mut self, id: i64) -> bool {
        if self.last_event.is_some_and(|last| last >= id) {
            return false;
        }
        self.last_event = Some(id);
        true
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Duration, TITLE};
    use mac_usernotifications::{get_notification_settings, request_auth, AuthorizationStatus::*};
    use tokio::time::{sleep, timeout, Instant};

    #[derive(Default)]
    pub(super) struct Permission {
        requested: Option<Instant>,
    }

    // The plugin's desktop permission_state() always reports Granted in 2.4.0.
    async fn status() -> mac_usernotifications::AuthorizationStatus {
        match timeout(Duration::from_secs(5), get_notification_settings()).await {
            Ok(Ok(settings)) => settings.authorization_status,
            _ => Unknown,
        }
    }

    impl Permission {
        pub(super) async fn prepare(&mut self) {
            if self.requested.is_none() && status().await == NotDetermined {
                self.requested = Some(Instant::now());
                // The OS may leave the completion pending. Never block the feed on it.
                tauri::async_runtime::spawn(async {
                    let _ = request_auth().await;
                });
            }
        }

        pub(super) async fn deliver(&self, body: &str, online: impl Fn() -> bool) -> bool {
            loop {
                let auth = status().await;
                if !online() {
                    return false;
                }
                // Clicking the prompt may open Settings before the switch is enabled.
                let deciding = self
                    .requested
                    .is_some_and(|start| start.elapsed() < Duration::from_secs(120));
                match auth {
                    Authorized | Provisional | Ephemeral => {
                        return notify_rust::Notification::new()
                            .summary(TITLE)
                            .body(body)
                            .show_async()
                            .await
                            .is_ok();
                    }
                    NotDetermined | Denied if deciding => sleep(Duration::from_secs(2)).await,
                    Denied => return true, // Respect refusal, do not replay later.
                    _ => return false,     // Still undecided or unavailable. Keep the persisted ID.
                }
            }
        }
    }
}

struct Change {
    latest: i64,
    body: Option<String>,
}

fn advance(db: &Database, feed: &Announcements) -> Option<Change> {
    plan(db, feed, cfg!(target_os = "macos"))
}

// Only defer the cursor for a new Mac alert. Initial baseline, non-maintenance
// and Windows keep the original write-before-notify semantics.
fn plan(db: &Database, feed: &Announcements, defer_alert: bool) -> Option<Change> {
    let latest = feed.items.iter().map(|item| item.id).max().unwrap_or(0);
    let previous = db
        .get_setting(LAST_ID)
        .ok()?
        .and_then(|s| s.parse::<i64>().ok());
    if previous.is_some_and(|id| latest <= id) {
        return None;
    }
    let Some(previous) = previous else {
        db.set_setting(LAST_ID, &latest.to_string()).ok()?;
        return None;
    };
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
    if !defer_alert || body.is_none() {
        db.set_setting(LAST_ID, &latest.to_string()).ok()?;
    }
    Some(Change { latest, body })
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
    fn mac_alert_waits_for_authorization_and_delivery_without_repeating_the_event() {
        let db = Database::memory().unwrap();
        let mut state = PollState::default();
        assert!(plan(&db, &feed(&[(1, "error", "旧公告")]), true).is_none());
        let notices = feed(&[(3, "success", "模型"), (2, "warning", "维护 / Warning")]);
        let pending = plan(&db, &notices, true).unwrap();
        assert!(state.observe(pending.latest));
        assert_eq!(pending.body.as_deref(), Some("维护"));
        assert_eq!(db.get_setting(LAST_ID).unwrap().as_deref(), Some("1"));
        let retry = plan(&db, &notices, true).unwrap();
        assert!(!state.observe(retry.latest));
        assert_eq!(retry.body, pending.body);
        db.set_setting(LAST_ID, &retry.latest.to_string()).unwrap();
        assert!(plan(&db, &notices, true).is_none());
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
            plan(&db, &notices, false).unwrap().body.as_deref(),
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

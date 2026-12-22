//! MITUAN: process-local names and one-time migration. No writes to live tool files.
use crate::{database::Database, live::engine::DeviceStore, mode::state::LiveState};
use std::{fs, path::Path};

pub const LOG_NAME: &str = "mituan-switch";
const PORT: i64 = 25721;

pub fn log_name(dir: &Path) -> String {
    let old = dir.join("cc-switch.log");
    let new = dir.join(format!("{LOG_NAME}.log"));
    if old.symlink_metadata().is_ok_and(|m| m.is_file())
        && matches!(new.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    {
        if let Err(e) = fs::rename(old, new) {
            eprintln!("[MITUAN] cannot migrate diagnostic log: {}", e.kind());
        }
    }
    LOG_NAME.to_owned()
}

// Do not interpret corrupt or inaccessible state as "all direct".
pub(super) fn live() -> Option<LiveState> {
    match fs::read(DeviceStore::for_device().state_path()) {
        Ok(bytes) => serde_json::from_slice(&bytes).ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Default::default()),
        Err(_) => None,
    }
}

pub fn port(db: &Database) {
    if db.get_setting("mituan.port.v1").is_ok_and(|v| v.is_some()) {
        return;
    }
    if let Some(state) = live() {
        if let Err(e) = migrate(db, &state) {
            log::warn!("[MITUAN] deferred port migration: {e}");
        }
    }
}

fn migrate(db: &Database, live: &LiveState) -> rusqlite::Result<()> {
    if live
        .apps
        .values()
        .any(|s| s.mode_state().is_proxy() || s.attached || s.stack.enabled || s.pending.is_some())
    {
        return Ok(());
    }
    // See controller::startup_app: legacy enabled flags apply only before a local mode exists.
    if super::TOOLS.iter().any(|app| {
        app.spec().route_mode
            && live
                .apps
                .get(app.as_str())
                .and_then(|s| s.mode.as_ref())
                .is_none()
            && db.get_proxy_flags_sync(app).0
    }) {
        return Ok(());
    }
    let Ok(mut conn) = db.conn.lock() else {
        return Ok(());
    };
    let tx = conn.transaction()?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key='mituan.port.v1')
                       OR EXISTS(SELECT 1 FROM proxy_live_backup)",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    tx.execute(
        "UPDATE proxy_config SET listen_port=?1 WHERE listen_port=15721
                 AND (SELECT listen_port FROM proxy_config WHERE app_type='claude')=15721",
        [PORT],
    )?;
    tx.execute(
        "INSERT INTO settings(key,value) VALUES('mituan.port.v1','true')",
        [],
    )?;
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn log_migration_keeps_both_existing_and_rotated_logs() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let old = dir.join("cc-switch.log");
        let new = dir.join("mituan-switch.log");
        let history = dir.join("cc-switch.1.log");
        fs::write(&old, "first").unwrap();
        fs::write(&history, "history").unwrap();
        log_name(dir);
        assert!(!old.exists());
        fs::write(&old, "second").unwrap();
        log_name(dir);
        assert_eq!(fs::read_to_string(new).unwrap(), "first");
        assert_eq!(fs::read_to_string(old).unwrap(), "second");
        assert_eq!(fs::read_to_string(history).unwrap(), "history");
    }

    #[test]
    fn port_waits_for_direct_and_preserves_later_explicit_choice() {
        let db = Database::memory().unwrap();
        let mut live = LiveState::default();
        let ports = |port: i64| {
            db.conn
                .lock()
                .unwrap()
                .query_row(
                    "SELECT count(*) FROM proxy_config WHERE listen_port!=?1",
                    [port],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
        };
        live.apps.entry("codex".into()).or_default().stack.enabled = true;
        migrate(&db, &live).unwrap();
        assert_eq!(ports(15721), 0);
        live.apps.clear();
        live.apps.entry("claude".into()).or_default().mode = Some(crate::mode::state::Mode::Proxy);
        migrate(&db, &live).unwrap();
        assert_eq!(ports(15721), 0);
        live.apps.clear();
        db.set_proxy_flags_sync(&crate::AppType::Claude, true, false)
            .unwrap();
        migrate(&db, &live).unwrap();
        assert_eq!(ports(15721), 0);
        live.apps.entry("claude".into()).or_default().mode = Some(crate::mode::state::Mode::Direct);
        migrate(&db, &live).unwrap();
        assert_eq!(ports(PORT), 0);
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE proxy_config SET listen_port=15721", [])
            .unwrap();
        migrate(&db, &live).unwrap();
        assert_eq!(ports(15721), 0);
        let custom = Database::memory().unwrap();
        custom
            .conn
            .lock()
            .unwrap()
            .execute("UPDATE proxy_config SET listen_port=19991", [])
            .unwrap();
        migrate(&custom, &live).unwrap();
        assert_eq!(
            custom
                .conn
                .lock()
                .unwrap()
                .query_row("SELECT min(listen_port) FROM proxy_config", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            19991
        );
    }
}

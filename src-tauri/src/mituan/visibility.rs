//! Once per device/tool. A manual selection counts as handled even before install.
use super::*;
use crate::settings::{self, AppSettings, VisibleApps};
use std::collections::BTreeSet;

type Seen = BTreeSet<String>;

pub(crate) fn remember_manual(old: &AppSettings, new: &mut AppSettings) {
    new.mituan_visible_handled = old.mituan_visible_handled.clone();
    let before = old.visible_apps.clone().unwrap_or_default();
    let after = new.visible_apps.clone().unwrap_or_default();
    for tool in TOOLS {
        if before.is_visible(&tool) != after.is_visible(&tool) {
            new.mituan_visible_handled
                .get_or_insert_with(Seen::new)
                .insert(tool.as_str().into());
        }
    }
}

fn apply(settings: &mut AppSettings, installed: &[AppType]) -> bool {
    let old = settings.visible_apps.clone().unwrap_or_default();
    let first = settings.mituan_visible_handled.is_none();
    let seen = settings
        .mituan_visible_handled
        .get_or_insert_with(Seen::new);
    if first && TOOLS.iter().any(|a| !old.is_visible(a)) {
        // v1.0.0 didn't record which hidden tools were intentionally hidden.
        seen.extend(TOOLS.iter().map(|a| a.as_str().to_owned()));
        return true;
    }
    let mut changed = first;
    let mut next = json!(old);
    for tool in TOOLS {
        if installed.contains(&tool) {
            if seen.insert(tool.as_str().to_owned()) {
                next[tool.as_str()] = json!(true);
                changed = true;
            }
        } else if first && !installed.is_empty() {
            next[tool.as_str()] = json!(false);
        }
    }
    if changed {
        settings.visible_apps =
            Some(serde_json::from_value::<VisibleApps>(next).expect("VisibleApps round trip"));
    }
    changed
}

pub(super) fn record(installed: &[AppType]) -> bool {
    if !apply(&mut settings::get_settings(), installed) {
        return false;
    }
    if settings::mutate_settings(|s| {
        apply(s, installed);
    })
    .is_err()
    {
        log::warn!("[MITUAN] 无法保存工具显示设置");
        return false;
    }
    true
}

// MITUAN: share the upstream enabled list and the card detector. Only later
// visibility checks skip tools whose display choice has already been handled.
pub(super) fn installed(skip: Option<&Seen>) -> Vec<AppType> {
    crate::scope::enabled_apps()
        .filter(|app| !skip.is_some_and(|seen| seen.contains(app.as_str())))
        .filter(additive::installed)
        .collect()
}

pub(super) async fn detect() -> bool {
    tokio::task::spawn_blocking(|| {
        let seen = settings::get_settings().mituan_visible_handled;
        record(&installed(seen.as_ref()))
    })
    .await
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn showing(s: &AppSettings) -> Vec<AppType> {
        TOOLS
            .into_iter()
            .filter(|a| s.visible_apps.as_ref().unwrap().is_visible(a))
            .collect()
    }
    #[test]
    fn first_login_and_every_card_tool() {
        for tool in TOOLS {
            let mut s = AppSettings::default();
            apply(&mut s, std::slice::from_ref(&tool));
            assert_eq!(showing(&s), vec![tool]);
            assert!(s.managed_apps.is_none());
        }
    }
    #[test]
    fn newly_detected_only_once() {
        let mut s = AppSettings::default();
        apply(&mut s, &[AppType::Codex]);
        assert!(apply(&mut s, &[AppType::Claude]));
        assert!(!apply(&mut s, &[AppType::Claude]));
        assert_eq!(showing(&s), vec![AppType::Claude, AppType::Codex]);
    }
    #[test]
    fn hide_and_show_are_sticky_even_before_install() {
        let mut s = AppSettings::default();
        apply(&mut s, &[AppType::Codex, AppType::Claude]);
        for value in [true, false] {
            let old = s.clone();
            let v = s.visible_apps.as_mut().unwrap();
            v.kimi = value;
            v.claude = false;
            s.mituan_visible_handled = None; // front end saves only user fields
            remember_manual(&old, &mut s);
        }
        apply(&mut s, &[AppType::Claude, AppType::Kimi, AppType::Gemini]);
        assert_eq!(showing(&s), vec![AppType::Codex, AppType::Gemini]);
    }
    #[test]
    fn no_detection_keeps_all() {
        let mut s = AppSettings::default();
        apply(&mut s, &[]);
        assert_eq!(showing(&s), TOOLS);
        assert!(s.managed_apps.is_none());
    }
    #[test]
    fn upgrade_only_narrows_old_default() {
        for custom in [false, true] {
            let mut s = AppSettings::default();
            s.visible_apps = Some(VisibleApps {
                kimi: !custom,
                ..Default::default()
            });
            apply(&mut s, &[AppType::Codex]);
            apply(&mut s, &[AppType::Kimi]);
            assert_eq!(showing(&s).len(), if custom { 12 } else { 2 });
            assert_eq!(s.visible_apps.unwrap().kimi, !custom);
        }
    }
}

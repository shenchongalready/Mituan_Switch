//! MITUAN: gate user actions, never the local proxy, live files or mode controller.
use super::error::{AccountError, AccountResult};
use serde_json::Value;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::ipc::{Invoke, InvokeBody};
use tauri::{AppHandle, Emitter, Runtime};

// One desktop process, one account. Start closed, including cold-start links before setup.
// Never wait for the async account lock from the native menu thread.
const LOCKED: u8 = 0;
const LOCAL: u8 = 1;
const ONLINE: u8 = 2;
static ACCESS: AtomicU8 = AtomicU8::new(LOCKED);

pub(crate) fn locked() -> bool {
    ACCESS.load(Ordering::Acquire) == LOCKED
}

pub(crate) fn menu(texts: &crate::tray::TrayTexts) -> [(&'static str, &'static str); 2] {
    let quit = texts
        .quit
        .strip_suffix(" do Mituan Switch")
        .or_else(|| texts.quit.strip_suffix(" Mituan Switch"))
        .unwrap_or(texts.quit);
    [("show_main", texts.show_main), ("quit", quit)]
}

pub(crate) fn tray_allowed(id: &str) -> bool {
    matches!(id, "show_main" | "quit") || !locked()
}

pub(super) fn account_allowed(action: &str) -> bool {
    matches!(action, "restore" | "login" | "verify" | "cancel" | "logout")
        || ACCESS.load(Ordering::Acquire) == ONLINE
}

// Deny by default, including commands added by future upstream releases. Check the
// account action again under the async lock so a request queued behind logout cannot run.
pub(crate) fn guard<R: Runtime>(next: impl Fn(Invoke<R>) -> bool) -> impl Fn(Invoke<R>) -> bool {
    move |invoke| {
        let msg = &invoke.message;
        let allowed = match msg.command() {
            "mituan_account" => {
                msg.webview().label() == "main"
                    && matches!(msg.payload(), InvokeBody::Json(body)
                    if body["action"].as_str().is_some_and(account_allowed))
            }
            "get_init_error" | "set_window_theme" => true,
            _ => !locked(),
        };
        if allowed {
            next(invoke)
        } else {
            invoke.resolver.reject(AccountError::Unauthorized);
            true
        }
    }
}

pub(super) fn lost_session(error: AccountError) -> bool {
    matches!(
        error,
        AccountError::Unauthorized | AccountError::AccountDisabled | AccountError::SessionChanged
    )
}

pub(crate) fn focus_if_locked(focus: impl FnOnce()) -> bool {
    if !locked() {
        return false;
    }
    focus();
    true
}

fn transition(action: &str, result: &AccountResult<Value>) -> Option<u8> {
    match result {
        Ok(session) if matches!(action, "login" | "verify" | "restore") => {
            Some(match session["state"].as_str() {
                Some("signed_in") => ONLINE,
                // Only restore can establish that a stored session survived a network error.
                Some("offline") if action == "restore" => LOCAL,
                _ => LOCKED,
            })
        }
        Ok(_) if action == "logout" => Some(LOCKED),
        Err(error) if action == "restore" || lost_session(*error) => Some(LOCKED),
        _ => None,
    }
}

fn update(action: &str, result: &AccountResult<Value>) -> Option<bool> {
    let next = transition(action, result)?;
    let open = next != LOCKED;
    let was_open = ACCESS.swap(next, Ordering::AcqRel) != LOCKED;
    if was_open == open {
        return None;
    }
    if !open {
        if let Some(entry) = crate::deeplink::peek_pending_deeplink() {
            crate::deeplink::ack_pending_deeplink(entry.id);
        }
    }
    Some(open)
}

pub(super) fn sync(app: &AppHandle, action: &str, result: &AccountResult<Value>) {
    let Some(open) = update(action, result) else {
        return;
    };
    if !open {
        let _ = app.emit_to("main", "mituan-session-locked", ());
    }
    crate::tray::apply_tray_style(app);
}

#[cfg(test)]
#[path = "gate_tests.rs"]
mod tests;

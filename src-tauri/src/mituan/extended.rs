//! MITUAN: saving a card here never switches it. First login may separately activate Grok GPT.
use super::*;
pub(super) const PASSIVE: [AppType; 4] = [
    AppType::ClaudeDesktop,
    AppType::Gemini,
    AppType::Agy,
    AppType::GrokBuild,
];

pub(super) fn supports(app: &AppType, pool: &str) -> bool {
    CARD_TOOLS.contains(app) && (pool == "gpt" || (pool == "claude" && *app != AppType::Gemini))
}

pub(super) fn prefer_mini(app: &AppType) -> bool {
    matches!(
        app,
        AppType::ClaudeDesktop | AppType::WorkBuddy | AppType::Mcode
    )
}

pub(super) fn settings(app: &AppType, name: &str, key: &str, ids: &[String], gpt: bool) -> Value {
    let model = &ids[0];
    match app {
        AppType::Gemini => {
            json!({"env":{"GEMINI_API_KEY":key,"GOOGLE_GEMINI_BASE_URL":API,"GEMINI_MODEL":model},"config":{"model":{"name":model}}})
        }
        AppType::Agy => json!({"env":{"GEMINI_API_KEY":key,"GOOGLE_GEMINI_BASE_URL":API},
            "gateway":{"wireProtocol":"openai","models":ids,"defaultModel":model}}),
        AppType::GrokBuild => {
            // The native file always talks Responses. A Messages card is usable only via the router.
            let q = |v: &str| toml_edit::Value::from(v).to_string();
            let m = q(model);
            let endpoint = if gpt { format!("{API}/v1") } else { API.into() };
            json!({"config":format!("[models]\ndefault = {m}\nsession_summary = {m}\n\n[model.{m}]\nmodel = {m}\nbase_url = {}\nname = {}\napi_key = {}\napi_backend = \"responses\"\ncontext_window = 131072\n",q(&endpoint),q(name),q(key))})
        }
        _ => unreachable!(),
    }
}

pub(super) fn desktop(row: &mut Provider, model: &str) {
    use crate::provider::{ClaudeDesktopMode, ClaudeDesktopModelRoute};
    let meta = row.meta.get_or_insert_with(Default::default);
    meta.claude_desktop_mode = Some(ClaudeDesktopMode::Proxy);
    meta.claude_desktop_model_routes = crate::claude_desktop_config::DEFAULT_PROXY_ROUTES
        .iter()
        .map(|route| {
            (
                route.route_id.into(),
                ClaudeDesktopModelRoute {
                    model: model.into(),
                    label_override: Some(model.into()),
                    supports_1m: Some(false),
                },
            )
        })
        .collect();
}

// Do not authorize an implicit live rewrite during login or a retry.
pub(super) fn check_saved(
    s: &AppState,
    app: &AppType,
    card: &Provider,
    manual: bool,
) -> Result<()> {
    let rows = s.db.get_all_providers(app).map_err(err)?;
    for row in rows.values() {
        if row.id == card.id && manual {
            if current::provider_for(&s.db, app, Purpose::Direct)
                .map_err(err)?
                .as_deref()
                == Some(&card.id)
            {
                return Err("请先切回自己的卡片，再更新米团卡。".into());
            }
        } else if row.id.eq_ignore_ascii_case(&card.id)
            || row.name.trim().eq_ignore_ascii_case(card.name.trim())
        {
            return Err(format!(
                "已有「{}」，请核对原卡片或改名后再添加。",
                card.name
            ));
        }
    }
    Ok(())
}

// Check only the fields that upstream replaces when restoring a direct provider.
// Leave unrelated settings (plugins, editor preferences etc.) out of this decision.
pub(super) fn matches_live(app: &AppType, row: &Provider) -> Result<bool> {
    use crate::live::project::{
        agy::AgyProjection, gemini::GeminiProjection, grok::GrokProjection,
    };
    let live = ProviderService::read_live_settings(app.clone()).map_err(err)?;
    let config = &row.settings_config;
    Ok(match app {
        AppType::GrokBuild => {
            GrokProjection::of(&live, false).map_err(err)?.to_value()
                == GrokProjection::of(config, false).map_err(err)?.to_value()
        }
        AppType::Gemini => {
            let mut current = GeminiProjection::of(&live, false);
            let mut expected = GeminiProjection::of(config, false);
            current.env.sort();
            expected.env.sort();
            current.to_value() == expected.to_value()
                && live
                    .pointer("/config/security/auth/selectedType")
                    .and_then(Value::as_str)
                    == expected.selected_type
        }
        AppType::Agy => AgyProjection::of(config, false).top == AgyProjection::of(&live, false).top,
        _ => false,
    })
}

// A reserved-looking id may also have arrived via a local import. A digest
// identifies exactly the settings we wrote, without a second copy of the key.
fn slot(id: &str) -> String {
    format!("mituan.prepared.{id}")
}
fn digest(row: &Provider) -> String {
    additive::fingerprint(
        std::path::Path::new(&row.id),
        &json!([row.name, row.settings_config]),
    )
}
pub(super) fn owned(s: &AppState, row: &Provider) -> Result<bool> {
    let Some(stamp) = s.db.get_setting(&slot(&row.id)).map_err(err)? else {
        return Ok(false);
    };
    if stamp != digest(row) {
        return Err("米团卡片已更改，请保留现场并核对。".into());
    }
    Ok(true)
}
pub(super) fn release(s: &AppState, id: &str) -> Result<()> {
    s.db.conn
        .lock()
        .map_err(|_| "数据库正忙")?
        .execute("DELETE FROM settings WHERE key=?1", [slot(id)])
        .map_err(err)?;
    Ok(())
}
pub(super) fn persist(s: &AppState, a: AppType, p: Provider) -> Result<()> {
    let id = p.id.clone();
    let old = s.db.get_provider_by_id(&id, &a).map_err(err)?;
    if let Some(ref previous) = old {
        if !owned(s, previous)? {
            return Err("同名卡片不属于本次接入".into());
        }
        if a == AppType::Agy && previous.settings_config != p.settings_config {
            clear_agy_profile(previous)?;
        }
        ProviderService::update(s, a.clone(), None, p).map_err(err)?;
    } else {
        ProviderService::add_without_switching(s, a.clone(), p).map_err(err)?;
    }
    let result = (|| -> Result<()> {
        let row =
            s.db.get_provider_by_id(&id, &a)
                .map_err(err)?
                .ok_or("新卡片未写入")?;
        s.db.set_setting(&slot(&id), &digest(&row)).map_err(err)
    })();
    if result.is_err() {
        if let Some(old) = old {
            s.db.save_provider(&a, &old).map_err(err)?;
        } else {
            s.db.delete_provider(&a, &id).map_err(err)?;
        }
    }
    result
}

// "Open in terminal" creates an additional per-card Antigravity profile. Keep
// session data and unrelated keys, clearing only an intact gateway projection.
pub(super) fn clear_agy_profile(row: &Provider) -> Result<()> {
    use crate::live::patch::LivePatch;
    use crate::live::project::agy::{direct_patch, AgyProjection};
    let root = crate::agy_config::key_profile_dir(&row.id);
    let dir = root.join("config");
    let path = dir.join("config.json");
    let conflict = "Antigravity 私有网关配置已变化，请先核对。";
    if root.is_symlink() || dir.is_symlink() || path.is_symlink() {
        return Err(conflict.into());
    }
    if !path.try_exists().map_err(err)? {
        return Ok(());
    }
    let data = std::fs::read(&path).map_err(err)?;
    let actual: Value = serde_json::from_slice(&data).map_err(|_| conflict)?;
    let projection = AgyProjection::of(&row.settings_config, false);
    if actual.get("gateway").is_none() && actual.get("models").is_none() {
        return Ok(());
    }
    if !projection
        .top
        .iter()
        .all(|(key, v)| actual.get(key) == Some(v))
    {
        return Err(conflict.into());
    }
    let after = direct_patch(Some(&projection), &AgyProjection::default())
        .apply(&path, Some(&data))
        .map_err(err)?;
    if std::fs::read(&path).map_err(err)? != data {
        return Err(conflict.into());
    }
    crate::config::atomic_write_private(&path, &after).map_err(err)
}

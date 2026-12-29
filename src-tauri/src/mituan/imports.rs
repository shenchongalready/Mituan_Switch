//! MITUAN: imported default profiles retain their upstream id and live payload.
use super::*;
use crate::{
    database::{official_seed_for_app, Database},
    mode::state::LiveState,
};
use indexmap::IndexMap;

const ID: &str = "default";

// Model normalization invents three fallback keys and consumes SMALL_FAST_MODEL.
// Keep the live model shape on a default card split by the startup migration.
pub(crate) fn keep_imported_models(settings: &Value) -> bool {
    ProviderService::extract_common_config_snippet_from_settings(AppType::Claude, settings)
        .is_ok_and(|snippet| !snippet.is_empty() && snippet != "{}")
}

// The upstream Default route keeps an unused custom table (minus the key).
// Undo just our own table in the same guarded TOML write as the switch.
pub(crate) struct CodexReturn(toml_edit::Table);

pub(crate) fn codex_return(
    db: &Database,
    op: &str,
    target: Option<&str>,
    route: &crate::live::project::codex::RouteWrite,
) -> Option<CodexReturn> {
    if op != crate::mode::state::op::SWITCH
        || target != Some(ID)
        || !matches!(route, crate::live::project::codex::RouteWrite::Default)
    {
        return None;
    }
    let app = AppType::Codex;
    let from = current::direct_provider(db, &app).ok()??;
    if !reserved(&from.id) {
        return None;
    }
    let original = db.get_provider_by_id(ID, &app).ok()??;
    let config = |p: &Provider| {
        p.settings_config["config"]
            .as_str()?
            .parse::<toml_edit::DocumentMut>()
            .ok()
    };
    if config(&original)?
        .get("model_providers")
        .is_some_and(|v| v.get("custom").is_some())
    {
        return None;
    }
    CodexReturn::from_card(&from)
}

impl CodexReturn {
    pub(super) fn from_card(card: &Provider) -> Option<Self> {
        let row = card.settings_config["config"]
            .as_str()?
            .parse::<toml_edit::DocumentMut>()
            .ok()?;
        let mut expected = row
            .get("model_providers")?
            .get("custom")?
            .as_table()?
            .clone();
        expected.insert(
            "experimental_bearer_token",
            toml_edit::value(card_key(&card.settings_config)?),
        );
        Some(Self(expected))
    }

    pub(super) fn matches(&self, custom: &toml_edit::Table) -> bool {
        use toml_edit::Item;
        // The login-dependent flag is stamped at write time. The rest, including
        // the credential, must be an exact match. Leave any member edits alone.
        custom.len() == self.0.len() + 1
            && custom
                .get("requires_openai_auth")
                .and_then(Item::as_bool)
                .is_some()
            && self.0.iter().all(|(key, item)| {
                custom
                    .get(key)
                    .and_then(Item::as_value)
                    .zip(item.as_value())
                    .is_some_and(|(a, b)| crate::live::patch::toml::same_value(a, b))
            })
    }
}

impl crate::live::patch::toml::TomlDocPatch for CodexReturn {
    fn apply_to(
        &self,
        _: &std::path::Path,
        doc: &mut toml_edit::DocumentMut,
    ) -> std::result::Result<(), crate::live::patch::LiveWriteError> {
        use toml_edit::Item;
        let points_to_custom =
            |v: &Item| v.get("model_provider").and_then(Item::as_str) == Some("custom");
        if !points_to_custom(doc.as_item())
            || doc
                .get("profiles")
                .and_then(Item::as_table_like)
                .is_some_and(|profiles| profiles.iter().any(|(_, p)| points_to_custom(p)))
        {
            return Ok(());
        }
        let Some(rows) = doc
            .get_mut("model_providers")
            .and_then(Item::as_table_like_mut)
        else {
            return Ok(());
        };
        let Some(custom) = rows.get("custom").and_then(Item::as_table) else {
            return Ok(());
        };
        if self.matches(custom) {
            rows.remove("custom");
        }
        Ok(())
    }
}

fn official(app: &AppType, p: &Provider) -> bool {
    if p.id != ID || !p.settings_config.is_object() {
        return false;
    }
    let config = &p.settings_config;
    match app {
        AppType::Codex => {
            let text = config["config"].as_str().unwrap_or_default();
            // A retained ChatGPT login next to a custom endpoint is not proof of an official card.
            p.has_official_category()
                && crate::codex_config::extract_codex_base_url(text).is_none()
                && text.parse::<toml::Table>().is_ok_and(|doc| {
                    doc.get("model_provider")
                        .is_none_or(|v| v.as_str() == Some("openai"))
                        && !doc.contains_key("openai_base_url")
                })
                && crate::codex_config::extract_codex_api_key(config.get("auth"), Some(text))
                    .is_none()
        }
        AppType::Claude => {
            if config.get("apiKeyHelper").is_some()
                || config.get("env").is_some_and(|v| !v.is_object())
                || [
                    "ANTHROPIC_BASE_URL",
                    "ANTHROPIC_API_KEY",
                    "ANTHROPIC_AUTH_TOKEN",
                    "OPENROUTER_API_KEY",
                    "GOOGLE_API_KEY",
                    "CLAUDE_CODE_USE_BEDROCK",
                    "CLAUDE_CODE_USE_VERTEX",
                    "CLAUDE_CODE_USE_FOUNDRY",
                ]
                .iter()
                .any(|k| {
                    config["env"]
                        .get(*k)
                        .is_some_and(|v| v.as_str().is_none_or(|s| !s.trim().is_empty()))
                })
            {
                return false;
            }
            p.has_official_category()
                || std::fs::read(crate::config::get_claude_mcp_path())
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                    .and_then(|doc| {
                        crate::services::claude_account::identity::identity_from_profile(&doc)
                    })
                    .is_some()
        }
        _ => false,
    }
}

fn associated(live: &LiveState, a: &AppType, id: &str) -> bool {
    live.apps.get(a.as_str()).is_some_and(|s| {
        s.pending.is_some() || s.proxy_route.as_deref() == Some(id) || s.stack.is_member(id)
    })
}

// Only the stock, unreferenced template adjacent to an import is eligible. Never re-evaluate a
// retained card on a later run when a reference or historical usage entry may have disappeared.
fn remove_unused(
    db: &Database,
    app: &AppType,
    live: &LiveState,
) -> std::result::Result<(), AppError> {
    let Some(seed) = official_seed_for_app(app) else {
        return Ok(());
    };
    let id = seed.id;
    let Some(p) = db.get_provider_by_id(id, app)? else {
        return Ok(());
    };
    if p.name != seed.name
        || p.category.as_deref() != Some("official")
        || p.website_url.as_deref() != Some(seed.website_url)
        || p.icon.as_deref() != Some(seed.icon)
        || p.icon_color.as_deref() != Some(seed.icon_color)
        || p.created_at.is_none()
        || p.sort_index != Some(0)
        || p.notes.is_some()
        || p.in_failover_queue
        || Some(&p.settings_config)
            != serde_json::from_str::<Value>(seed.settings_config_json)
                .ok()
                .as_ref()
        || current::local_direct_pointer(app).as_deref() == Some(id)
        || associated(live, app, id)
        || db.get_setting(&restore_slot(app))?.as_deref() == Some(id)
    {
        return Ok(());
    }
    let pristine = db
        .conn
        .lock()
        .map_err(|_| AppError::Database("数据库正忙".into()))?
        .query_row(
            "SELECT meta=?3 AND NOT is_current AND
         NOT EXISTS(SELECT 1 FROM provider_endpoints WHERE app_type=?1 AND provider_id=?2) AND
         NOT EXISTS(SELECT 1 FROM provider_health WHERE app_type=?1 AND provider_id=?2) AND
         NOT EXISTS(SELECT 1 FROM proxy_request_logs WHERE app_type=?1 AND provider_id=?2) AND
         NOT EXISTS(SELECT 1 FROM stream_check_logs WHERE app_type=?1 AND provider_id=?2) AND
         NOT EXISTS(SELECT 1 FROM usage_daily_rollups WHERE app_type=?1 AND provider_id=?2)
         FROM providers WHERE app_type=?1 AND id=?2",
            rusqlite::params![
                app,
                id,
                json!(crate::provider::ProviderMeta::default()).to_string()
            ],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
    if pristine {
        db.delete_provider(app, id)?;
    }
    Ok(())
}

pub fn prepare(db: &Database) -> std::result::Result<Vec<AppType>, AppError> {
    let mut originals = vec![];
    for (app, name) in [
        (AppType::Claude, "Claude 官方（原有配置）"),
        (AppType::Codex, "OpenAI 官方（原有配置）"),
    ] {
        let Some(p) = db.get_provider_by_id(ID, &app)? else {
            continue;
        };
        if !official(&app, &p) {
            continue;
        }
        let flag = format!("mituan.original.{}", app.as_str());
        if db.get_setting(&flag)?.is_none() {
            let seed = official_seed_for_app(&app).expect("Claude and Codex have upstream seeds");
            let script = json!({"enabled":true,"language":"javascript","code":"","templateType":"official_subscription","autoQueryInterval":5});
            // Patch SQLite metadata only. No live write or serialization of auth/config.
            db.conn.lock().map_err(|_|AppError::Database("数据库正忙".into()))?.execute(
                "UPDATE providers SET category='official', name=CASE WHEN name='default' THEN ?2 ELSE name END,
                 website_url=coalesce(nullif(website_url,''),?3), icon=coalesce(icon,?4),
                 meta=json_insert(meta,'$.usage_script',json(?5)) WHERE app_type=?1 AND id='default'",
                rusqlite::params![app,name,seed.website_url,seed.icon,script.to_string()]
            ).map_err(|e|AppError::Database(e.to_string()))?;
            if let Some(live) = coexist::live() {
                remove_unused(db, &app, &live)?;
                db.set_setting(&flag, "true")?;
            }
        }
        originals.push(app);
    }
    Ok(originals)
}

fn gateway(app: &AppType, p: &Provider) -> bool {
    if p.id != ID || app.spec().additive || *app == AppType::ClaudeDesktop {
        return false;
    }
    let cfg = &p.settings_config;
    let base = match app {
        AppType::Codex => cfg["config"].as_str().and_then(|text| {
            crate::codex_config::extract_codex_base_url(text).or_else(|| {
                text.parse::<toml::Table>()
                    .ok()?
                    .get("openai_base_url")?
                    .as_str()
                    .map(str::to_owned)
            })
        }),
        AppType::Claude => cfg["env"]["ANTHROPIC_BASE_URL"].as_str().map(str::to_owned),
        AppType::Gemini | AppType::Agy => cfg["env"]["GOOGLE_GEMINI_BASE_URL"]
            .as_str()
            .map(str::to_owned),
        AppType::GrokBuild => cfg["config"]
            .as_str()
            .and_then(crate::grok_config::extract_base_url),
        _ => None,
    };
    let Some(base) = base else { return false };
    url::Url::parse(base.trim()).is_ok_and(|u| {
        u.origin().ascii_serialization() == API && u.username().is_empty() && u.password().is_none()
    })
}

// DTO only: this property is discarded on input. All switching and logout paths use the full DB.
pub fn present(db: &Database, app: &AppType, rows: &mut IndexMap<String, Provider>) {
    present_for_session(db, app, rows, !gate::locked());
}

// Login has succeeded, but gate::sync opens the UI only after the report is built.
// Use the post-switch list, and never interpret a missing or unreadable card as hidden.
pub(super) fn original_card_hidden(s: &AppState, app: &AppType, id: &str) -> bool {
    id == ID
        && ProviderService::list(s, app.clone()).is_ok_and(|mut rows| {
            let present = rows.contains_key(id);
            present_for_session(&s.db, app, &mut rows, true);
            present && !rows.contains_key(id)
        })
}

fn present_for_session(
    db: &Database,
    app: &AppType,
    rows: &mut IndexMap<String, Provider>,
    unlocked: bool,
) {
    let Some(p) = rows.get(ID) else { return };
    if gateway(app, p) {
        if !unlocked {
            return;
        }
        legacy_view(db, app, rows, coexist::live().as_ref());
    } else if matches!(app, AppType::Codex | AppType::Claude)
        && p.has_official_category()
        && official(app, p)
    {
        rows[ID]
            .meta
            .get_or_insert_with(Default::default)
            .mituan_origin = Some("official_original".into());
    }
}

pub fn is_legacy(row: &Provider) -> bool {
    row.meta
        .as_ref()
        .and_then(|meta| meta.mituan_origin.as_deref())
        == Some("legacy_mituan")
}

fn legacy_view(
    db: &Database,
    a: &AppType,
    rows: &mut IndexMap<String, Provider>,
    live: Option<&LiveState>,
) {
    let Some(p) = rows.get(ID) else { return };
    let safe = live.is_some_and(|l| {
        !associated(l, a, ID)
            && !p.in_failover_queue
            && current::provider_for(db, a, Purpose::Direct)
                .is_ok_and(|direct| direct.as_deref() != Some(ID))
            && rows.values().any(|other| {
                reserved(&other.id)
                    && (!matches!(a, AppType::GrokBuild | AppType::Codex)
                        || !other.id.contains("-claude-")
                        || l.apps
                            .get(a.as_str())
                            .is_some_and(|s| s.mode_state().is_proxy()))
            })
    });
    if safe {
        rows.shift_remove(ID);
    } else {
        // Reorder this response only. A later edit must not persist a synthetic sort index.
        let mut old = rows.shift_remove(ID).expect("import was present");
        old.meta.get_or_insert_with(Default::default).mituan_origin = Some("legacy_mituan".into());
        rows.insert(ID.into(), old);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn codex_return_leaves_modified_or_referenced_tables_alone() {
        use crate::live::patch::toml::TomlDocPatch;
        let patch = CodexReturn(
            "name='custom'\nexperimental_bearer_token='fixture'"
                .parse::<toml_edit::DocumentMut>()
                .unwrap()
                .into_table(),
        );
        for extra in [
            "name2='member'",
            "[profiles.work]\nmodel_provider='custom'",
            "[model_providers.custom.http_headers]\nTest='1'",
        ] {
            let text = format!("model_provider='custom'\n[model_providers.custom]\nname='custom'\nexperimental_bearer_token='fixture'\nrequires_openai_auth=false\n{extra}\n");
            let mut doc = text.parse::<toml_edit::DocumentMut>().unwrap();
            patch
                .apply_to(std::path::Path::new("config.toml"), &mut doc)
                .unwrap();
            assert_eq!(doc.to_string(), text);
        }
    }

    #[test]
    #[serial_test::serial]
    fn claude_login_only_not_custom_endpoint() {
        let home = crate::test_support::TestHome::new();
        let path = crate::config::get_claude_mcp_path();
        assert!(path.starts_with(home.path()));
        std::fs::write(path, r#"{"oauthAccount":{"accountUuid":"fixture"}}"#).unwrap();
        let app = AppType::Claude;
        for custom in [false, true] {
            let db = Database::memory().unwrap();
            let cfg = if custom {
                json!({"env":{"ANTHROPIC_BASE_URL":"https://other.invalid"}})
            } else {
                json!({"env":{}})
            };
            let p = Provider::with_id(ID.into(), ID.into(), cfg.clone(), None);
            db.save_provider(&app, &p).unwrap();
            db.init_default_official_providers().unwrap();
            let mut rows = db.get_all_providers(&app).unwrap();
            present(&db, &app, &mut rows);
            assert_eq!(rows.len(), if custom { 2 } else { 1 });
            assert_eq!(rows[ID].settings_config, cfg);
            if !custom {
                let v = json!(&rows[ID]);
                assert_eq!(v["meta"]["mituanOrigin"], "official_original");
                assert_eq!(
                    v["meta"]["usage_script"]["templateType"],
                    "official_subscription"
                );
                assert_eq!(v["meta"]["usage_script"]["enabled"], true);
                assert!(v["websiteUrl"].is_string());
            }
        }
    }
    #[test]
    #[serial_test::serial]
    fn upgrade_only_drops_pristine_unused_seed() {
        let _home = crate::test_support::TestHome::new();
        let a = AppType::Codex;
        let seed = crate::database::CODEX_OFFICIAL_PROVIDER_ID;
        for case in ["pristine", "changed", "selected", "restore", "used"] {
            let db = Database::memory().unwrap();
            let mut p = Provider::with_id(
                ID.into(),
                ID.into(),
                json!({"auth":{"tokens":{"id_token":"fixture"}},"config":""}),
                None,
            );
            p.category = Some("official".into());
            db.save_provider(&a, &p).unwrap();
            db.ensure_official_seed_by_id(seed, a.clone()).unwrap();
            db.set_setting("official_providers_seeded", "true").unwrap();
            match case {
                "changed" => {
                    let mut seed = db.get_provider_by_id(seed, &a).unwrap().unwrap();
                    seed.notes = Some("member edit".into());
                    db.save_provider(&a, &seed).unwrap()
                }
                "selected" => db.set_current_provider(&a, seed).unwrap(),
                "restore" => db.set_setting(&restore_slot(&a), seed).unwrap(),
                "used" => {
                    db.conn.lock().unwrap().execute("INSERT INTO usage_daily_rollups(date,app_type,provider_id,model) VALUES('2026-01-01','codex',?1,'fixture')",[seed]).unwrap();
                }
                _ => {}
            }
            db.init_default_official_providers().unwrap();
            assert_eq!(
                db.provider_exists(seed, &a).unwrap(),
                case != "pristine",
                "{case}"
            );
            let row = db.get_provider_by_id(ID, &a).unwrap().unwrap();
            assert_eq!(row.name, "OpenAI 官方（原有配置）");
            assert_eq!(row.settings_config, p.settings_config);
            assert!(row.meta.unwrap().usage_script.unwrap().enabled);
        }
    }
    #[test]
    #[serial_test::serial]
    fn legacy_direct_selection_stays_visible_until_switched_to_managed() {
        let _home = crate::test_support::TestHome::new();
        let db = Database::memory().unwrap();
        let state = LiveState::default();
        for a in [
            AppType::Codex,
            AppType::Claude,
            AppType::Gemini,
            AppType::GrokBuild,
            AppType::Agy,
        ] {
            let managed = make_card(
                &a,
                4,
                &super::super::tests::pool(true),
                &Secret::new("fake"),
            )
            .unwrap();
            let old =
                Provider::with_id(ID.into(), ID.into(), managed.settings_config.clone(), None);
            assert!(gateway(&a, &old));
            db.save_provider(&a, &old).unwrap();
            db.save_provider(&a, &managed).unwrap();
            db.set_current_provider(&a, ID).unwrap();
            let view = || {
                let mut rows = db.get_all_providers(&a).unwrap();
                legacy_view(&db, &a, &mut rows, Some(&state));
                rows
            };
            // A fresh device falls back to the database. Its local selection then wins.
            let rows = view();
            assert_eq!(rows.len(), 2);
            assert!(is_legacy(&rows[ID]));
            assert_eq!(rows.last().unwrap().0, ID);
            crate::settings::set_current_provider(&a, Some(&managed.id)).unwrap();
            assert!(!view().contains_key(ID));
            assert!(db.provider_exists(ID, &a).unwrap());
            crate::settings::set_current_provider(&a, Some(ID)).unwrap();
            assert!(is_legacy(&view()[ID]));
        }
    }

    #[test]
    #[serial_test::serial]
    fn legacy_view_keeps_dependencies_and_never_edits_import() {
        let _home = crate::test_support::TestHome::new();
        let db = Database::memory().unwrap();
        for a in [
            AppType::Codex,
            AppType::Claude,
            AppType::Gemini,
            AppType::GrokBuild,
            AppType::Agy,
        ] {
            let managed = make_card(
                &a,
                4,
                &super::super::tests::pool(true),
                &Secret::new("fake"),
            )
            .unwrap();
            let mut old = managed.clone();
            old.id = ID.into();
            old.name = ID.into();
            old.meta = None;
            assert!(gateway(&a, &old), "{a}");
            let mut rows = IndexMap::from([(ID.to_string(), old.clone())]);
            let mut state = LiveState::default();
            legacy_view(&db, &a, &mut rows, Some(&state));
            assert_eq!(json!(&rows[ID])["meta"]["mituanOrigin"], "legacy_mituan");
            rows.insert(managed.id.clone(), managed);
            state.apps.entry(a.as_str().into()).or_default().proxy_route = Some(ID.into());
            legacy_view(&db, &a, &mut rows, Some(&state));
            assert!(rows.contains_key(ID));
            state.apps.get_mut(a.as_str()).unwrap().proxy_route = None;
            state
                .apps
                .get_mut(a.as_str())
                .unwrap()
                .stack
                .members
                .push(ID.into());
            legacy_view(&db, &a, &mut rows, Some(&state));
            assert!(rows.contains_key(ID));
            state.apps.clear();
            legacy_view(&db, &a, &mut rows, Some(&state));
            assert!(!rows.contains_key(ID));
            assert_eq!(old.name, ID);
            assert!(old.meta.is_none());
            old.settings_config = serde_json::from_str(
                &old.settings_config
                    .to_string()
                    .replace(API, "https://api.ai6xer.cc.invalid"),
            )
            .unwrap();
            assert!(!gateway(&a, &old));
        }
    }
}

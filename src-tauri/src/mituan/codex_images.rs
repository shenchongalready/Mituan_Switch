//! Upgrade local Codex templates without issuing a key or replaying a switch.
use super::*;
use crate::{
    codex_config::get_codex_config_path,
    live::{
        engine::{digest, read_current, LiveFile},
        patch::{Guarded, WholeFile},
        project::codex::ACTOR_AUTHORIZATION_HEADER,
    },
    mode::{
        operation::{AppWrite, FileChange},
        state::{op, PendingTarget},
    },
};
use rusqlite::params;
use toml_edit::{DocumentMut, Item};

fn original_config(model: &str, gpt: bool) -> String {
    let ws = if gpt {
        "supports_websockets = true\n"
    } else {
        ""
    };
    format!("model_provider = \"custom\"\nmodel = \"{model}\"\n\n[model_providers.custom]\nname = \"custom\"\nbase_url = \"{API}/v1\"\nwire_api = \"responses\"\n{ws}")
}

pub(super) fn config(model: &str, gpt: bool) -> String {
    let mut text = original_config(model, gpt);
    text.push_str(&format!(
        "http_headers = {{ \"{ACTOR_AUTHORIZATION_HEADER}\" = \"mituan-switch\" }}\n"
    ));
    text
}

fn old_model(row: &Provider) -> Option<(&str, bool)> {
    let (user, rest) = row.id.strip_prefix(PREFIX)?.split_once("-codex-")?;
    let (pool, plan) = rest.split_once('-')?;
    let gpt = match (pool, row.meta.as_ref()?.api_format.as_deref()?) {
        ("gpt", "openai_responses") => true,
        ("claude", "anthropic") => false,
        _ => return None,
    };
    if ![user, plan].iter().all(|id| {
        id.parse::<i64>()
            .is_ok_and(|n| n > 0 && n.to_string() == *id)
    }) || row.has_official_category()
    {
        return None;
    }
    let settings = &row.settings_config;
    let model = settings["modelCatalog"]["models"][0]["model"].as_str()?;
    (settings["config"].as_str()? == original_config(model, gpt)).then_some((model, gpt))
}

// Cards predating the ownership receipt must still match the complete generated
// template. A reserved-looking id or an imported endpoint alone is insufficient.
fn legacy(row: &Provider, model: &str, gpt: bool) -> bool {
    let (display, modes) = if gpt {
        ("GPT", "直连、路由、聚合")
    } else {
        ("MiniMax", "路由、聚合")
    };
    let Some(suffix) = row.name.strip_prefix(&format!("米团 · {display}")) else {
        return false;
    };
    let settings = &row.settings_config;
    (suffix.is_empty() || suffix.starts_with(" · "))
        && row.notes.as_deref()
            == Some(format!("{display} 池{suffix}｜默认模型 {model}｜适用模式 {modes}").as_str())
        && settings.as_object().is_some_and(|v| v.len() == 3)
        && settings["auth"].as_object().is_some_and(|v| v.len() == 1)
        && settings["auth"]["OPENAI_API_KEY"]
            .as_str()
            .is_some_and(|k| k.starts_with("sk-") && k.len() > 3)
        && settings["modelCatalog"]
            .as_object()
            .is_some_and(|v| v.len() == 1)
        && settings["modelCatalog"]["models"]
            .as_array()
            .is_some_and(|models| {
                models.iter().all(|m| {
                    m.as_object().is_some_and(|v| v.len() == 1)
                        && m["model"].as_str().is_some_and(|v| {
                            !v.is_empty()
                                && v.bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
                        })
                })
            })
}

// Startup ATTACH always rebuilds the active proxy contract, including Stack.
// Only a settled direct selection needs an in-place edit. Do not rewrite auth,
// catalogs, selected model or other tables just to publish one header.
fn patch_direct(write: &AppWrite<'_>, row: &Provider, updated: &str) -> Result<()> {
    let path = get_codex_config_path();
    if path.is_symlink() {
        return Ok(());
    }
    let Some(before) = read_current(&path).map_err(err)? else {
        return Ok(());
    };
    let mut doc = crate::live::patch::toml::parse(&path, Some(&before)).map_err(err)?;
    if doc.get("model_provider").and_then(Item::as_str) != Some("custom") {
        return Ok(());
    }
    let Some(table) = doc
        .get_mut("model_providers")
        .and_then(|v| v.get_mut("custom"))
        .and_then(Item::as_table_mut)
    else {
        return Ok(());
    };
    if !imports::CodexReturn::from_card(row).is_some_and(|own| own.matches(table)) {
        return Ok(());
    }
    let template = updated.parse::<DocumentMut>().map_err(err)?;
    table.insert(
        "http_headers",
        template["model_providers"]["custom"]["http_headers"].clone(),
    );
    let patch = Guarded {
        expected_pre: digest(Some(&before)),
        then: WholeFile::Write(doc.to_string().into_bytes()),
    };
    write
        .run(
            op::APPLY,
            &[FileChange {
                file: LiveFile::private(path),
                patch: &patch,
            }],
            PendingTarget::default(),
        )
        .map_err(err)?;
    Ok(())
}

pub(crate) fn backfill(s: &AppState) -> Result<()> {
    let app = AppType::Codex;
    let _lock = controller::lock_settled_blocking(s, &app).map_err(err)?;
    let rows = s.db.get_all_providers(&app).map_err(err)?;
    for row in rows.values() {
        let Some((model, gpt)) = old_model(row) else {
            continue;
        };
        let slot = extended::slot(&row.id);
        let stamp = s.db.get_setting(&slot).map_err(err)?;
        let owned = match &stamp {
            Some(value) => *value == extended::digest(row),
            None => legacy(row, model, gpt),
        };
        if !owned {
            continue;
        }
        let live = coexist::live().ok_or("无法核实当前模式")?;
        let state = live.apps.get(app.as_str()).cloned().unwrap_or_default();
        let direct = gpt
            && crate::scope::app_enabled(&app)
            && !state.attached
            && !state.mode_state().is_proxy()
            && state.pending.is_none()
            && current::provider_for(&s.db, &app, Purpose::Direct)
                .map_err(err)?
                .as_deref()
                == Some(&row.id);
        let write = direct
            .then(|| AppWrite::begin(&s.db, app.as_str()))
            .transpose()
            .map_err(err)?;
        let updated = config(model, gpt);
        let mut next = row.clone();
        next.settings_config["config"] = json!(updated);

        // Change only this row and its matching receipt. Reject a concurrent
        // import instead of blessing any changed card with a fresh receipt.
        let mut conn = s.db.conn.lock().map_err(|_| "数据库正忙")?;
        let tx = conn.transaction().map_err(err)?;
        if tx
            .execute(
                "UPDATE providers SET settings_config=?1
             WHERE app_type='codex' AND id=?2 AND name=?3 AND settings_config=?4
               AND (SELECT value FROM settings WHERE key=?5) IS ?6",
                params![
                    next.settings_config.to_string(),
                    row.id,
                    row.name,
                    row.settings_config.to_string(),
                    slot,
                    stamp
                ],
            )
            .map_err(err)?
            != 1
        {
            return Err("卡片已更改".into());
        }
        tx.execute(
            "INSERT OR REPLACE INTO settings(key,value) VALUES(?1,?2)",
            params![slot, extended::digest(&next)],
        )
        .map_err(err)?;
        if let Some(write) = write {
            patch_direct(&write, row, &updated)?;
        }
        tx.commit().map_err(err)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mituan::tests::pool;
    use std::{fs, sync::Arc};

    fn old(owner: i64, gpt: bool) -> Provider {
        let pool = pool(gpt);
        let mut row = make_card(&AppType::Codex, owner, &pool, &Secret::new("sk-fixture")).unwrap();
        row.settings_config["config"] = json!(original_config(&pool.allowed_models[0], gpt));
        row
    }

    fn current(s: &AppState) -> (Provider, String) {
        let row = old(1, true);
        let app = AppType::Codex;
        save(s, app.clone(), row.clone()).unwrap();
        s.db.set_current_provider(&app, &row.id).unwrap();
        crate::settings::set_current_provider(&app, Some(&row.id)).unwrap();
        let path = get_codex_config_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let live = format!(
            "# member\nmodel_reasoning_effort = 'high'\n{}experimental_bearer_token = \"sk-fixture\"\nrequires_openai_auth = true\n",
            original_config("member-choice", true)
        );
        fs::write(&path, &live).unwrap();
        (row, live)
    }

    #[test]
    #[serial_test::serial]
    fn offline_upgrade_keeps_login_and_model_and_runs_once() {
        let home = crate::test_support::TestHome::new();
        let path = get_codex_config_path();
        assert!(path.starts_with(home.path()));
        let s = AppState::new(Arc::new(crate::Database::memory().unwrap()));
        let (row, before) = current(&s);
        let auth = crate::codex_config::get_codex_auth_path();
        let login = br#"{"auth_mode":"chatgpt","fixture":"untouched"}"#;
        fs::write(&auth, login).unwrap();
        let app = AppType::Codex;
        let legacy = old(2, true);
        s.db.save_provider(&app, &legacy).unwrap();
        let mini = old(1, false);
        save(&s, app.clone(), mini.clone()).unwrap();
        let legacy_mini = old(2, false);
        s.db.save_provider(&app, &legacy_mini).unwrap();
        let mut member = old(3, true);
        save(&s, app.clone(), member.clone()).unwrap();
        member.settings_config["auth"]["OPENAI_API_KEY"] = json!("sk-member");
        let mut manual = old(4, true);
        manual.id = "local".into();
        let mut imported = old(5, true);
        imported.name = "Imported".into();
        let untouched = [&member, &manual, &imported];
        for other in untouched {
            s.db.save_provider(&app, other).unwrap();
        }
        let get = |p: &Provider| s.db.get_provider_by_id(&p.id, &app).unwrap().unwrap();
        backfill(&s).unwrap();
        for (prior, gpt) in [
            (&row, true),
            (&legacy, true),
            (&mini, false),
            (&legacy_mini, false),
        ] {
            let after = get(prior);
            assert!(extended::owned(&s, &after).unwrap());
            let mut expected = prior.settings_config.clone();
            expected["config"] = json!(config(&pool(gpt).allowed_models[0], gpt));
            assert_eq!(after.settings_config, expected);
        }
        for other in untouched {
            assert_eq!(get(other).settings_config, other.settings_config);
        }
        assert!(extended::owned(&s, &get(&member)).is_err());
        let active = fs::read_to_string(&path).unwrap();
        assert_eq!(active, format!("{before}http_headers = {{ \"x-openai-actor-authorization\" = \"mituan-switch\" }}\n"));
        assert_eq!(fs::read(&auth).unwrap(), login);

        let changes = || {
            s.db.conn
                .lock()
                .unwrap()
                .query_row("SELECT total_changes()", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let writes = changes();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        backfill(&s).unwrap();
        assert_eq!(writes, changes());
        assert_eq!(modified, fs::metadata(&path).unwrap().modified().unwrap());
        // A later manual opt-out is not another old card.
        fs::write(&path, &before).unwrap();
        backfill(&s).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
    }

    #[test]
    #[serial_test::serial]
    fn minimax_backfill_rejects_edits_and_lookalikes() {
        let _home = crate::test_support::TestHome::new();
        let s = AppState::new(Arc::new(crate::Database::memory().unwrap()));
        let app = AppType::Codex;
        let mut changed = old(3, false);
        save(&s, app.clone(), changed.clone()).unwrap();
        let receipt = extended::digest(&changed);
        changed.settings_config["auth"]["OPENAI_API_KEY"] = json!("sk-member");
        let mut notes = old(4, false);
        notes.notes = None;
        let mut wrong_format = old(5, false);
        wrong_format.meta.as_mut().unwrap().api_format = Some("openai_responses".into());
        let mut wrong_pool = old(6, false);
        wrong_pool.id = wrong_pool.id.replace("-claude-", "-other-");
        let mut header = old(7, false);
        let config = header.settings_config["config"].as_str().unwrap();
        header.settings_config["config"] = json!(format!(
            "{config}http_headers = {{ X-OpenAI-Actor-Authorization = 'member' }}\n"
        ));
        let rows = [&changed, &notes, &wrong_format, &wrong_pool, &header];
        for row in rows {
            s.db.save_provider(&app, row).unwrap();
        }
        backfill(&s).unwrap();
        for row in rows {
            let after = s.db.get_provider_by_id(&row.id, &app).unwrap().unwrap();
            assert_eq!(after.settings_config, row.settings_config);
            assert_eq!(
                s.db.get_setting(&extended::slot(&row.id))
                    .unwrap()
                    .as_deref(),
                (row.id == changed.id).then_some(receipt.as_str())
            );
        }
    }

    #[test]
    #[serial_test::serial]
    fn minimax_route_and_stack_rebuild_on_startup_and_logout_removes_header() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        for stack in [false, true] {
            let home = crate::test_support::TestHome::new();
            let path = get_codex_config_path();
            assert!(path.starts_with(home.path()));
            let app = AppType::Codex;
            let s = AppState::new(Arc::new(crate::Database::memory().unwrap()));
            let mut proxy = rt.block_on(s.db.get_global_proxy_config()).unwrap();
            proxy.listen_port = 0;
            rt.block_on(s.db.update_global_proxy_config(proxy)).unwrap();
            let mut prior = old(1, true);
            prior.id = "prior".into();
            prior.settings_config["auth"]["OPENAI_API_KEY"] = json!("sk-original");
            save(&s, app.clone(), prior).unwrap();
            ProviderService::switch(&s, app.clone(), "prior").unwrap();
            let mini = old(4, false);
            save(&s, app.clone(), mini.clone()).unwrap();
            assert!(ProviderService::switch(&s, app.clone(), &mini.id).is_err());
            rt.block_on(controller::enter_with_route(
                &s,
                &app,
                stack,
                Some(&mini.id),
            ))
            .unwrap();
            // An update can leave the router attached. A normal exit detaches it.
            if stack {
                rt.block_on(controller::detach_all(&s));
            }
            let before = fs::read_to_string(&path).unwrap();
            assert!(!before.contains(ACTOR_AUTHORIZATION_HEADER));
            backfill(&s).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), before);
            rt.block_on(controller::startup(&s));
            assert!(current::mode_state(&app).attached);
            assert_eq!(
                current::provider_for(&s.db, &app, Purpose::InUse).unwrap(),
                Some(mini.id)
            );
            let doc = fs::read_to_string(&path)
                .unwrap()
                .parse::<toml::Table>()
                .unwrap();
            let table = &doc["model_providers"]["custom"];
            assert_eq!(
                table["http_headers"][ACTOR_AUTHORIZATION_HEADER].as_str(),
                Some("mituan-switch")
            );
            rt.block_on(cleanup(&s, 4)).unwrap();
            assert!(!fs::read_to_string(&path)
                .unwrap()
                .contains(ACTOR_AUTHORIZATION_HEADER));
        }
    }

    #[test]
    #[serial_test::serial]
    fn member_edits_are_not_overwritten_and_failed_receipts_roll_back() {
        for edit in ["header", "endpoint", "key", "receipt"] {
            let home = crate::test_support::TestHome::new();
            let path = get_codex_config_path();
            assert!(path.starts_with(home.path()));
            let s = AppState::new(Arc::new(crate::Database::memory().unwrap()));
            let (row, live) = current(&s);
            let before = match edit {
                "header" => {
                    format!("{live}http_headers = {{ X-OpenAI-Actor-Authorization = 'member' }}\n")
                }
                "endpoint" => live.replace(API, "https://member.invalid"),
                "key" => live.replace("sk-fixture", "sk-member"),
                _ => {
                    s.db.conn
                        .lock()
                        .unwrap()
                        .execute_batch(
                            "CREATE TRIGGER reject_receipt BEFORE INSERT ON settings
                         WHEN NEW.key LIKE 'mituan.prepared.%'
                         BEGIN SELECT RAISE(ABORT, 'fixture'); END;",
                        )
                        .unwrap();
                    live
                }
            };
            fs::write(&path, &before).unwrap();
            assert_eq!(backfill(&s).is_err(), edit == "receipt");
            let after =
                s.db.get_provider_by_id(&row.id, &AppType::Codex)
                    .unwrap()
                    .unwrap();
            assert!(extended::owned(&s, &after).unwrap());
            assert_eq!(
                after.settings_config == row.settings_config,
                edit == "receipt"
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), before);
        }
    }
}

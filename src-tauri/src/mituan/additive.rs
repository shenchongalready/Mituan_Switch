//! MITUAN: native multi-provider clients. Only our slots belong to this account.
//! ProviderService owns projection, persistence and per-file locking.
use super::*;
use crate::{mcode_config as mcode, qoder_config as qoder, qoder_models, zcode_config as zcode};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::PathBuf, time::Duration};

pub(super) const APPS: [AppType; 3] = [AppType::Qoder, AppType::Mcode, AppType::ZCode];
const UNKNOWN: &str = "无法确认本机供应商或模型，已保留原配置。";
const CONFLICT: &str = "本机已有同名供应商或模型，未覆盖。";
const WRITE: &str = "写入失败，已撤销本次追加。";
type Check<T> = std::result::Result<T, &'static str>;

pub(super) fn installed(app: &AppType) -> bool {
    let cmd = match app {
        AppType::ZCode => return crate::desktop_app::is_installed("ZCode"),
        AppType::Mcode if crate::desktop_app::is_installed("MiniMax Code") => return true,
        AppType::Qoder => qoder::command(qoder::current_edition()),
        _ => app.as_str(),
    };
    !crate::commands::tool_runs_in_wsl(cmd)
        && crate::commands::locate_detected_tool(cmd, Duration::from_secs(3)).is_ok()
}

pub(super) fn config(app: &AppType, gpt: bool, name: &str, key: &str, ids: &[String]) -> Value {
    let base = if gpt { format!("{API}/v1") } else { API.into() };
    if *app == AppType::Qoder {
        return json!({"displayName":name,"type":"openai-compatible",
            "protocol":if gpt {"openai-responses"} else {"anthropic"},
            "authType":if gpt {"bearer"} else {"api-key"},
            "baseUrl":base,"apiKey":key,"model":ids[0],
            "models":ids.iter().map(|m|json!({"model":m})).collect::<Vec<_>>()});
    }
    let models = ids
        .iter()
        .map(|id| (id.clone(), json!({"name":id})))
        .collect::<serde_json::Map<_, _>>();
    let options = json!({"baseURL":base,"apiKey":key});
    if *app == AppType::Mcode {
        json!({"kind":"custom","enabled":true,"name":name,"options":options,"models":models,
            "api":if gpt {"openai-responses"} else {"anthropic-messages"}})
    } else {
        json!({"kind":if gpt {"openai"} else {"anthropic"},"name":name,"options":options,"models":models})
    }
}

fn path(app: &AppType) -> PathBuf {
    match app {
        AppType::Qoder => qoder::data_dir(qoder::current_edition()).join("settings.json"),
        AppType::Mcode => mcode::config_path(),
        AppType::ZCode => zcode::get_zcode_provider_config_path(),
        _ => unreachable!(),
    }
}

fn contents(p: &std::path::Path) -> Check<Option<Vec<u8>>> {
    if !p.is_absolute() || p.parent().is_some_and(|d| d.is_symlink()) {
        return Err(UNKNOWN);
    }
    match p.symlink_metadata() {
        Ok(m) if m.is_file() => fs::read(p).map(Some).map_err(|_| UNKNOWN),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(UNKNOWN),
    }
}

// Read the complete native document, including providers that the upstream UI omits.
fn document(app: &AppType, bytes: Option<&[u8]>) -> Check<Value> {
    let Some(bytes) = bytes else {
        return Ok(json!({}));
    };
    let v: Value = match app {
        AppType::Mcode => serde_yaml::from_slice(bytes).map_err(|_| UNKNOWN)?,
        AppType::Qoder => {
            qoder_models::providers(qoder::current_edition()).map_err(|_| UNKNOWN)?;
            let text = std::str::from_utf8(bytes).map_err(|_| UNKNOWN)?;
            crate::jsonc_document::JsoncDocument::parse(text.trim_start_matches('\u{feff}'))
                .map_err(|_| UNKNOWN)?
                .value()
                .clone()
        }
        _ => serde_json::from_slice(bytes).map_err(|_| UNKNOWN)?,
    };
    if !v.is_object() {
        return Err(UNKNOWN);
    }
    Ok(v)
}

fn nodes<'a>(app: &AppType, doc: &'a Value) -> Check<BTreeMap<&'a str, &'a Value>> {
    let mut out = BTreeMap::new();
    if *app == AppType::ZCode {
        for key in [
            "/config",
            "/config/providerConfigRules",
            "/config/modelConfigRules",
        ] {
            if doc.pointer(key).is_some_and(|v| !v.is_object()) {
                return Err(UNKNOWN);
            }
        }
        for key in [
            "/config/providerOrder",
            "/config/modelConfigRules/providerModelRules",
            "/config/modelConfigRules/manualProviderModelRules",
        ] {
            if doc.pointer(key).is_some_and(|v| !v.is_array()) {
                return Err(UNKNOWN);
            }
        }
        if let Some(rules) = doc.pointer("/config/providerConfigRules/providerRules") {
            for rule in rules.as_array().ok_or(UNKNOWN)? {
                let id = rule["providerId"].as_str().ok_or(UNKNOWN)?;
                if out.insert(id, rule).is_some() || !rule["config"].is_object() {
                    return Err(UNKNOWN);
                }
            }
        }
    } else if let Some(map) = doc.get(if *app == AppType::Mcode {
        "custom_provider"
    } else {
        "providers"
    }) {
        for (k, v) in map.as_object().ok_or(UNKNOWN)? {
            if !v.is_object()
                || v.get("models").is_some_and(|m| {
                    if *app == AppType::Qoder {
                        !m.is_array()
                    } else {
                        !m.is_object()
                    }
                })
            {
                return Err(UNKNOWN);
            }
            out.insert(k.as_str(), v);
        }
    }
    Ok(out)
}

fn same(lhs: &str, rhs: &str) -> bool {
    lhs.trim().eq_ignore_ascii_case(rhs.trim())
}
// An exact provider/model ID, display name or qualified model in a selection
// also counts. Never infer ownership from a reserved-looking native id alone.
fn overlaps(v: &Value, names: &[&str]) -> bool {
    let hit = |s: &str| {
        names
            .iter()
            .any(|n| same(s, n) || s.rsplit_once('/').is_some_and(|(_, id)| same(id, n)))
    };
    match v {
        Value::Object(map) => map.iter().any(|(k, v)| hit(k) || overlaps(v, names)),
        Value::Array(arr) => arr.iter().any(|v| overlaps(v, names)),
        Value::String(s) => hit(s),
        _ => false,
    }
}
fn model_ids(p: &Provider) -> Vec<&str> {
    let m = &p.settings_config["models"];
    if let Some(map) = m.as_object() {
        map.keys().map(String::as_str).collect()
    } else {
        m.as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["model"].as_str())
            .collect()
    }
}

fn fingerprint(p: &std::path::Path, v: &Value) -> String {
    let mut data = v.clone();
    data.sort_all_objects();
    format!(
        "{:x}",
        Sha256::new()
            .chain_update(p.as_os_str().as_encoded_bytes())
            .chain_update([0])
            .chain_update(data.to_string())
            .finalize()
    )
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Receipt {
    // Exclude keys and raw configuration from the ownership record.
    location: String,
    slots: BTreeMap<String, String>,
    qoder_selection: Option<String>,
    qoder_model_object: bool,
}
fn slot(app: &AppType) -> String {
    format!("mituan.written.{}", app.as_str())
}

pub(super) struct Batch {
    pub app: AppType,
    path: PathBuf,
    before: Option<Vec<u8>>,
    old: Vec<Provider>,
    stamp: Option<String>,
    receipt: Receipt,
}

impl Batch {
    fn read(s: &AppState, app: &AppType) -> Check<Self> {
        let path = path(app);
        let before = contents(&path)?;
        let stamp = s.db.get_setting(&slot(app)).map_err(|_| UNKNOWN)?;
        let location = fingerprint(&path, &Value::Null);
        let receipt: Receipt = match &stamp {
            Some(x) => serde_json::from_str(x).map_err(|_| UNKNOWN)?,
            None => Receipt {
                location: location.clone(),
                ..Default::default()
            },
        };
        if receipt.location != location {
            return Err(UNKNOWN);
        }
        let old =
            s.db.get_all_providers(app)
                .map_err(|_| UNKNOWN)?
                .into_values()
                .collect();
        Ok(Self {
            app: app.clone(),
            path,
            before,
            old,
            stamp,
            receipt,
        })
    }
    fn verify(&self, doc: &Value, id: &str) -> Check<()> {
        let hash = self.receipt.slots.get(id).ok_or(UNKNOWN)?;
        if let Some(v) = nodes(&self.app, doc)?.get(id) {
            if &fingerprint(&self.path, v) != hash {
                return Err(CONFLICT);
            }
        }
        Ok(())
    }
    fn check(&self, cards: &[Provider], refresh: bool) -> Check<()> {
        let doc = document(&self.app, self.before.as_deref())?;
        let native = nodes(&self.app, &doc)?;
        if self.app == AppType::Qoder
            && doc
                .pointer("/model/name")
                .is_some_and(|v| v.as_str().is_none_or(|s| s.trim().is_empty()))
        {
            return Err(UNKNOWN);
        }
        for (i, row) in cards.iter().enumerate() {
            let mut names = model_ids(row);
            if names.is_empty() || names.iter().any(|id| id.trim().is_empty()) {
                return Err(UNKNOWN);
            }
            names.extend([row.id.as_str(), row.name.as_str()]);
            let existing = self.old.iter().any(|p| p.id == row.id);
            if refresh && existing {
                self.verify(&doc, &row.id)?;
                if self.app == AppType::Qoder
                    && doc
                        .pointer("/model/name")
                        .and_then(Value::as_str)
                        .and_then(|m| m.strip_prefix(&format!("{}/", row.id)))
                        .is_some_and(|id| !model_ids(row).contains(&id))
                {
                    return Err(CONFLICT);
                }
                if !native.contains_key(row.id.as_str()) {
                    return Err(UNKNOWN);
                }
            } else if existing || overlaps(&doc, &names) {
                return Err(CONFLICT);
            }
            if self.old.iter().chain(&cards[..i]).any(|p| {
                p.id != row.id
                    && (names.iter().any(|n| same(&p.name, n) || same(&p.id, n))
                        || overlaps(&p.settings_config, &names))
            }) || native
                .iter()
                .any(|(k, v)| **k != row.id && overlaps(v, &names))
            {
                return Err(CONFLICT);
            }
        }
        Ok(())
    }
}
fn save_receipt(s: &AppState, app: &AppType, stamp: Option<&str>) -> Check<()> {
    let key = slot(app);
    if let Some(value) = stamp {
        s.db.set_setting(&key, value).map_err(|_| WRITE)
    } else {
        s.db.conn
            .lock()
            .map_err(|_| WRITE)?
            .execute("DELETE FROM settings WHERE key=?1", [key])
            .map_err(|_| WRITE)?;
        Ok(())
    }
}

impl Batch {
    pub fn preflight(s: &AppState, a: &AppType, rows: &[Provider]) -> Check<Self> {
        let batch = Self::read(s, a)?;
        batch.check(rows, false)?;
        Ok(batch)
    }
    fn write(&mut self, s: &AppState, rows: &[Provider], remove: bool) -> Check<()> {
        let a = &self.app;
        let doc = document(a, self.before.as_deref())?;
        let first = self.receipt.slots.is_empty();
        if *a == AppType::Qoder {
            let edition = qoder::current_edition();
            if remove {
                let selected = qoder_models::current_model(edition).map_err(|_| UNKNOWN)?;
                if rows
                    .iter()
                    .any(|p| qoder_models::model_owner(&selected) == Some(&p.id))
                {
                    qoder_models::change_and_commit(
                        edition,
                        |v| {
                            if let Some(model) = &self.receipt.qoder_selection {
                                qoder_models::set_model_in(v, model)?;
                            } else if let Some(m) = v["model"].as_object_mut() {
                                m.remove("name");
                                if m.is_empty() && !self.receipt.qoder_model_object {
                                    v.as_object_mut().unwrap().remove("model");
                                }
                            }
                            Ok(())
                        },
                        || Ok(()),
                    )
                    .map_err(|_| WRITE)?;
                }
            } else if first {
                self.receipt.qoder_model_object = doc.get("model").is_some();
                self.receipt.qoder_selection = doc
                    .pointer("/model/name")
                    .map(|v| v.as_str().map(str::to_owned).ok_or(UNKNOWN))
                    .transpose()?;
            }
        }
        for p in rows {
            if remove {
                ProviderService::delete(s, a.clone(), &p.id).map_err(|_| WRITE)?;
                self.receipt.slots.remove(&p.id);
            } else if self.old.iter().any(|old| old.id == p.id) {
                ProviderService::update(s, a.clone(), None, p.clone()).map_err(|_| WRITE)?;
            } else {
                ProviderService::add(s, a.clone(), p.clone(), true).map_err(|_| WRITE)?;
            }
        }
        // MiniMax Code and ZCode own model selection; Qoder accepts an explicit
        // default only when no selection (including "auto") was present.
        if !remove && *a == AppType::Qoder && first && self.receipt.qoder_selection.is_none() {
            ProviderService::set_qoder_default(s, &rows[0].id, None).map_err(|_| WRITE)?;
        }
        let bytes = contents(&self.path)?;
        let after = document(a, bytes.as_deref())?;
        let live = nodes(a, &after)?;
        for p in rows {
            if s.db.provider_exists(&p.id, a).map_err(|_| WRITE)? == remove {
                return Err(WRITE);
            }
            if remove {
                let key = contains_key(&p.settings_config).ok_or(WRITE)?;
                if live.contains_key(p.id.as_str())
                    || (!key.is_empty() && after.to_string().contains(key))
                {
                    return Err(WRITE);
                }
            } else {
                let node = live.get(p.id.as_str()).ok_or(WRITE)?;
                let actual = if *a == AppType::ZCode {
                    node.pointer("/config/access/apiKey")
                        .and_then(Value::as_str)
                } else {
                    contains_key(node)
                };
                if actual.is_none() || actual != contains_key(&p.settings_config) {
                    return Err(WRITE);
                }
                self.receipt
                    .slots
                    .insert(p.id.clone(), fingerprint(&self.path, node));
            }
        }
        let stamp = serde_json::to_string(&self.receipt).map_err(|_| WRITE)?;
        save_receipt(
            s,
            a,
            (!self.receipt.slots.is_empty()).then_some(stamp.as_str()),
        )
    }
    fn restore(&self, s: &AppState, rows: &[Provider], written: &Option<Vec<u8>>) -> Check<()> {
        if contents(&self.path)? != *written {
            return Err(UNKNOWN);
        }
        if self.before != *written {
            if let Some(bytes) = &self.before {
                crate::config::atomic_write_private(&self.path, bytes).map_err(|_| UNKNOWN)?;
            } else {
                fs::remove_file(&self.path).map_err(|_| UNKNOWN)?;
            }
        }
        for row in rows {
            if let Some(old) = self.old.iter().find(|p| p.id == row.id) {
                s.db.save_provider(&self.app, old).map_err(|_| UNKNOWN)?;
            } else {
                s.db.delete_provider(&self.app, &row.id)
                    .map_err(|_| UNKNOWN)?;
            }
        }
        save_receipt(s, &self.app, self.stamp.as_deref())
    }
}

// Multi-file undo lives only for this operation. Never overwrite an intervening edit.
pub(super) fn commit(
    s: &AppState,
    mut changes: Vec<(Batch, Vec<Provider>)>,
    remove: bool,
) -> Check<()> {
    if changes.is_empty() {
        return Ok(());
    }
    secure(s).map_err(|_| UNKNOWN)?;
    let mut touched = vec![];
    let result = (|| {
        for (b, rows) in &mut changes {
            let current = Batch::read(s, &b.app)?;
            if current.path != b.path
                || current.before != b.before
                || current.stamp != b.stamp
                || rows.is_empty()
            {
                return Err(UNKNOWN);
            }
            if rows.iter().any(|p| {
                current.old.iter().any(|r| r.id == p.id) != b.old.iter().any(|r| r.id == p.id)
            }) {
                return Err(UNKNOWN);
            }
            if remove {
                let doc = document(&b.app, b.before.as_deref())?;
                for p in rows.iter() {
                    b.verify(&doc, &p.id)?;
                }
            } else {
                current.check(rows, true)?;
            }
            let outcome = b.write(s, rows, remove);
            touched.push(contents(&b.path));
            outcome?;
        }
        Ok(())
    })();
    if result.is_err() {
        let mut failed = false;
        for ((b, rows), bytes) in changes.iter().zip(touched).rev() {
            failed |= bytes.and_then(|v| b.restore(s, rows, &v)).is_err();
        }
        if failed {
            return Err("恢复未完成，请保留现场并联系管理员。");
        }
    }
    result
}

pub(super) fn manual(s: &AppState, app: &AppType, row: Provider) -> Check<()> {
    let b = Batch::read(s, app)?;
    commit(s, vec![(b, vec![row])], false)
}

pub(super) fn cleanup(s: &AppState, uid: i64) -> Check<()> {
    let mut changes = vec![];
    for a in APPS {
        if s.db.get_setting(&slot(&a)).map_err(|_| UNKNOWN)?.is_none() {
            continue;
        }
        let b = Batch::read(s, &a)?;
        let mut rows = vec![];
        for id in b
            .receipt
            .slots
            .keys()
            .filter(|id| id.starts_with(&tag(uid)))
        {
            rows.push(b.old.iter().find(|p| &p.id == id).ok_or(UNKNOWN)?.clone());
        }
        if !rows.is_empty() {
            changes.push((b, rows));
        }
    }
    commit(s, changes, true)
}

pub(super) fn ordered<'a>(app: &AppType, pools: &'a [PoolView]) -> Check<Vec<&'a PoolView>> {
    let mut items = vec![];
    for kind in if *app == AppType::Mcode {
        ["claude", "gpt"]
    } else {
        ["gpt", "claude"]
    } {
        let mut matches = pools.iter().filter(|p| p.authorized && p.pool_type == kind);
        if let Some(p) = matches.next() {
            if matches.next().is_some() || p.plan_id.is_none() || p.allowed_models.is_empty() {
                return Err("号池不唯一或模型未就绪，请手动添加。");
            }
            items.push(p);
        }
    }
    if items.is_empty() {
        return Err("暂无可用号池。");
    }
    Ok(items)
}

#[cfg(test)]
#[path = "additive_tests.rs"]
mod tests;

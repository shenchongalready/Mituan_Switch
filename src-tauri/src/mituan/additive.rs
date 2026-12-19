//! MITUAN: native multi-provider clients. Only our slots belong to this account.
//! ProviderService owns projection, persistence and per-file locking.
use super::*;
use crate::{mcode_config as mcode, qoder_config as qoder, qoder_models, zcode_config as zcode};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::PathBuf, time::Duration};

#[path = "native.rs"]
mod native;
pub(super) const APPS: [AppType; 6] = [
    AppType::Qoder,
    AppType::Mcode,
    AppType::ZCode,
    AppType::Kimi,
    AppType::WorkBuddy,
    AppType::Dsh,
];
const UNKNOWN: &str = "无法读取供应商或模型。请先备份工具配置，确认工具能正常打开并列出模型，再同步。仍失败请联系管理员。";
const CONFLICT: &str = "已保留改动。请先备份工具配置，在工具里选回自己的供应商和模型，再点「同步全部卡片」。若改过米团条目，请联系管理员。";
pub(super) const UNDO_FAILED: &str = "恢复未完成，请保留现场并联系管理员。";
pub(super) const WRITE: &str = "写入失败，已撤销本次追加。";
type Check<T> = std::result::Result<T, &'static str>;

pub(super) fn installed(app: &AppType) -> bool {
    let cmd = match app {
        AppType::ClaudeDesktop => return crate::desktop_app::is_installed("Claude"),
        AppType::GrokBuild => "grok",
        AppType::Dsh if crate::dsh_config::desktop_status().installed => return true,
        AppType::Agy if crate::agy_config::desktop_status().installed => return true,
        AppType::WorkBuddy => {
            return crate::workbuddy_config::is_app_installed(
                crate::workbuddy_config::current_edition(),
            )
        }
        AppType::ZCode => return crate::desktop_app::is_installed("ZCode"),
        AppType::Mcode if crate::desktop_app::is_installed("MiniMax Code") => return true,
        AppType::Qoder => qoder::command(qoder::current_edition()),
        _ => app.as_str(),
    };
    !crate::commands::tool_runs_in_wsl(cmd)
        && crate::commands::locate_detected_tool(cmd, Duration::from_secs(3)).is_ok()
}

// MITUAN: offline projection of vendor capabilities, never of keys or endpoints.
// A model name alone cannot identify its protocol or supported thinking modes.
fn kimi_model(gpt: bool, provider: &str, model: &str) -> Value {
    static CATALOG: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("kimi_catalog.json")).expect("validated Kimi catalog")
    });
    let protocol = if gpt {
        "openai-responses"
    } else {
        "anthropic-messages"
    };
    let mut row = CATALOG
        .get(format!("{protocol}/{model}"))
        .cloned()
        .unwrap_or_else(|| {
            // Unknown does not mean "disable thinking". Do not infer forced thinking or images.
            log::warn!("[MITUAN] Kimi capability fallback protocol={protocol} model={model:?}");
            json!({"max_context_size":131072,"capabilities":["tool_use","thinking"]})
        });
    row["provider"] = json!(provider);
    row["model"] = json!(model);
    row
}

pub(super) fn config(
    app: &AppType,
    gpt: bool,
    name: &str,
    key: &str,
    ids: &[String],
    id: &str,
) -> Value {
    let base = if gpt { format!("{API}/v1") } else { API.into() };
    if *app == AppType::WorkBuddy {
        return json!({"vendor":name,"url":format!("{API}/v1/chat/completions"),"apiKey":key,
            "models":ids.iter().map(|m|json!({"id":m,"supportsToolCall":true})).collect::<Vec<_>>()});
    }
    if *app == AppType::Kimi {
        return json!({"provider":{"type":if gpt{"openai_responses"}else{"anthropic"},"base_url":base,"api_key":key},
            "models":ids.iter().map(|m|(format!("{id}/{m}"),kimi_model(gpt, id, m))).collect::<serde_json::Map<_,_>>()});
    }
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
    if matches!(app, AppType::Mcode | AppType::Dsh) {
        json!({"kind":"custom","enabled":true,"name":name,"options":options,"models":models,
            "api":if gpt {"openai-responses"} else {"anthropic-messages"}})
    } else {
        json!({"kind":if gpt {"openai"} else {"anthropic"},"name":name,"options":options,"models":models})
    }
}

// Upstream expands these cards on read. Remove only exact, derivable copies
// for comparison; the ownership check still fingerprints the unmodified file.
pub(super) fn settings_match(app: &AppType, old: &Provider, new: &Provider) -> bool {
    let expected = &new.settings_config;
    if old.settings_config == *expected {
        return true;
    }
    if !matches!(app, AppType::Dsh | AppType::ZCode) {
        return false;
    }

    fn omit(fields: &mut serde_json::Map<String, Value>, key: &str, derived: &Value) {
        if fields.get(key) == Some(derived) {
            fields.remove(key);
        }
    }

    let mut read = old.settings_config.clone();
    let Some(fields) = read.as_object_mut() else {
        return false;
    };
    if *app == AppType::Dsh {
        fields.entry("enabled").or_insert(json!(true));
        fields.entry("kind").or_insert(json!("custom"));
        omit(fields, "displayName", &expected["name"]);
        omit(fields, "baseURL", &expected["options"]["baseURL"]);
        omit(fields, "apiKeyEnv", &json!(native::dsh_ref(&new.id)));
    }
    let empty = json!({});
    if let Some(options) = fields.get_mut("options").and_then(Value::as_object_mut) {
        omit(options, "headers", &empty);
    }
    if let Some(models) = fields.get_mut("models").and_then(Value::as_object_mut) {
        for (id, model) in models {
            let Some(m) = model.as_object_mut() else {
                return false;
            };
            omit(m, "limit", &empty);
            if *app == AppType::Dsh {
                omit(m, "id", &json!(id));
            }
        }
    }
    read == *expected
}

fn path(app: &AppType) -> PathBuf {
    match app {
        AppType::Qoder => qoder::data_dir(qoder::current_edition()).join("settings.json"),
        AppType::Mcode => mcode::config_path(),
        AppType::Kimi => crate::kimi_config::config_path(),
        AppType::WorkBuddy => crate::workbuddy_config::config_path(),
        AppType::Dsh => crate::dsh_config::credentials_path(),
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
    if matches!(app, AppType::Dsh | AppType::Kimi | AppType::WorkBuddy) {
        return native::doc(
            app,
            bytes.unwrap_or(if *app == AppType::WorkBuddy {
                b"{}"
            } else {
                b""
            }),
        );
    }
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
// Check provider identity separately from global model slots. Never scan
// unrelated strings (including credentials, selections or model labels).
fn check_identity(row: &Provider, id: &str, name: Option<&str>) -> Result<()> {
    if same(id, &row.id) {
        return Err(format!(
            "供应商标识「{}」已存在。请先备份配置，给自己的同名供应商更换标识后再同步。无法确认归属时请联系管理员，不要直接删除。",
            row.id
        ));
    }
    if name.is_some_and(|n| same(n, &row.name)) {
        return Err(format!(
            "供应商名称「{}」已存在。请先为自己的同名供应商改名，再到米团账号同步全部卡片。",
            row.name
        ));
    }
    Ok(())
}

// Our ZCode cards do not write per-model overrides. Upstream deletes both
// rule sets with the provider, so a matching rule belongs to someone else.
fn zcode_rule_owners(doc: &Value) -> impl Iterator<Item = &str> {
    ["providerModelRules", "manualProviderModelRules"]
        .into_iter()
        .filter_map(|key| doc["config"]["modelConfigRules"][key].as_array())
        .flatten()
        .filter_map(|rule| rule["providerId"].as_str())
}

fn model_ids(p: &Provider) -> Vec<&str> {
    let m = &p.settings_config["models"];
    if let Some(map) = m.as_object() {
        map.keys().map(String::as_str).collect()
    } else {
        m.as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["model"].as_str().or_else(|| v["id"].as_str()))
            .collect()
    }
}

pub(super) fn fingerprint(p: &std::path::Path, v: &Value) -> String {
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
    #[serde(default)]
    kimi_default: Option<String>,
    #[serde(default)]
    headless_added: bool,
}
fn slot(app: &AppType) -> String {
    format!("mituan.written.{}", app.as_str())
}

pub(super) struct Batch {
    pub app: AppType,
    path: PathBuf,
    before: Option<Vec<u8>>,
    related: native::Images,
    old: Vec<Provider>,
    stamp: Option<String>,
    receipt: Receipt,
    sync_only: bool,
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
            related: native::related(app)?,
            path,
            before,
            old,
            stamp,
            receipt,
            sync_only: false,
        })
    }
    fn verify(&self, doc: &Value, id: &str) -> Check<()> {
        native::verify(self, doc, id)?;
        let hash = self.receipt.slots.get(id).ok_or(UNKNOWN)?;
        if self.app == AppType::ZCode && zcode_rule_owners(doc).any(|owner| same(owner, id)) {
            return Err(CONFLICT);
        }
        if let Some(v) = nodes(&self.app, doc)?.get(id) {
            if &fingerprint(&self.path, v) != hash {
                return Err(CONFLICT);
            }
        }
        Ok(())
    }
    fn check(&self, cards: &[Provider], refresh: bool) -> Result<()> {
        let doc = document(&self.app, self.before.as_deref())?;
        let native = nodes(&self.app, &doc)?;
        if self.app == AppType::Qoder
            && doc
                .pointer("/model/name")
                .is_some_and(|v| v.as_str().is_none_or(|s| s.trim().is_empty()))
        {
            return Err(UNKNOWN.into());
        }
        for (i, row) in cards.iter().enumerate() {
            let models = model_ids(row);
            if models.is_empty() || models.iter().any(|id| id.trim().is_empty()) {
                return Err(UNKNOWN.into());
            }
            let existing = self.old.iter().any(|p| p.id == row.id);
            let updating = refresh && existing;
            native::check(self, row, &doc, &cards[..i], updating)?;
            if updating {
                self.verify(&doc, &row.id)?;
                if self.app == AppType::Qoder
                    && doc
                        .pointer("/model/name")
                        .and_then(Value::as_str)
                        .and_then(|m| m.strip_prefix(&format!("{}/", row.id)))
                        .is_some_and(|id| !models.contains(&id))
                {
                    return Err(CONFLICT.into());
                }
                if !native.contains_key(row.id.as_str()) {
                    return Err(UNKNOWN.into());
                }
            }
            let field = match self.app {
                AppType::Qoder | AppType::Dsh => "displayName",
                AppType::Mcode | AppType::Kimi | AppType::WorkBuddy => "name",
                _ => "providerName",
            };
            for (id, node) in &native {
                if !(updating && *id == row.id) {
                    check_identity(row, id, node[field].as_str())?;
                }
            }
            if self.app == AppType::ZCode && !updating {
                for owner in zcode_rule_owners(&doc).chain(
                    doc.pointer("/config/defaultModelSelection/providerId")
                        .and_then(Value::as_str),
                ) {
                    check_identity(row, owner, None)?;
                }
            }
            if self.app == AppType::Mcode {
                if let Some(builtins) = doc.get("provider") {
                    for (id, node) in builtins.as_object().ok_or(UNKNOWN)? {
                        check_identity(row, id, node["name"].as_str())?;
                    }
                }
            }
            for p in &self.old {
                if !(updating && p.id == row.id) {
                    check_identity(row, &p.id, Some(&p.name))?;
                    // The database stores normalized configs, including ZCode's name.
                    let key = if self.app == AppType::Qoder {
                        "displayName"
                    } else {
                        "name"
                    };
                    check_identity(row, &p.id, p.settings_config[key].as_str())?;
                }
            }
            for other in &cards[..i] {
                check_identity(row, &other.id, Some(&other.name))?;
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
    pub(super) fn sync(s: &AppState, app: &AppType, rows: &[Provider]) -> Result<Self> {
        let mut batch = Self::read(s, app)?;
        batch.sync_only = true;
        batch.check(rows, true)?;
        Ok(batch)
    }
    pub fn preflight(s: &AppState, a: &AppType, rows: &[Provider]) -> Result<Self> {
        let batch = Self::read(s, a)?;
        batch.check(rows, false)?;
        Ok(batch)
    }
    fn write(&mut self, s: &AppState, rows: &[Provider], remove: bool) -> Check<()> {
        let doc = document(&self.app, self.before.as_deref())?;
        native::prepare(self, rows, &doc, remove)?;
        let a = &self.app;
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
        if !self.sync_only
            && !remove
            && *a == AppType::Qoder
            && first
            && self.receipt.qoder_selection.is_none()
        {
            ProviderService::set_qoder_default(s, &rows[0].id, None).map_err(|_| WRITE)?;
        }
        if remove && *a == AppType::Dsh {
            native::forget_dsh(self, rows)?;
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
    fn restore(
        &self,
        s: &AppState,
        rows: &[Provider],
        written: &(Option<Vec<u8>>, native::Images),
    ) -> Check<()> {
        if contents(&self.path)? != written.0 || native::related(&self.app)? != written.1 {
            return Err(UNKNOWN);
        }
        for (path, old) in &self.related {
            if written.1.get(path) != Some(old) {
                native::undo(path, old)?;
            }
        }
        if self.before != written.0 {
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
                || current.related != b.related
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
                current.check(rows, true).map_err(|_| CONFLICT)?;
            }
            let outcome = b.write(s, rows, remove);
            touched.push(
                contents(&b.path).and_then(|v| native::related(&b.app).map(|extra| (v, extra))),
            );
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
            return Err(UNDO_FAILED);
        }
    }
    result
}

#[cfg(test)]
pub(super) fn check_work_models(
    s: &AppState,
    owner: i64,
    plan: &str,
    models: &[String],
) -> AccountResult<()> {
    let b = Batch::read(s, &AppType::WorkBuddy).map_err(|_| AccountError::CardWriteFailed)?;
    let doc = document(&b.app, b.before.as_deref()).map_err(|_| AccountError::CardWriteFailed)?;
    // Only ignore our own previous slot for this plan, never a different Mituan pool.
    let own = ["gpt", "claude"].map(|kind| format!("{}workbuddy-{kind}-{plan}", tag(owner)));
    let current = own
        .iter()
        .find(|id| b.receipt.slots.contains_key(*id))
        .map(String::as_str);
    for (index, model) in models.iter().enumerate() {
        if native::work_taken(&doc, model, current)
            || b.old.iter().any(|p| {
                Some(p.id.as_str()) != current && model_ids(p).iter().any(|m| same(m, model))
            })
        {
            return Err(AccountError::WorkBuddyModelConflict { index });
        }
    }
    Ok(())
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
    for kind in if extended::prefer_mini(app) {
        ["claude", "gpt"]
    } else {
        ["gpt", "claude"]
    } {
        if !extended::supports(app, kind) {
            continue;
        }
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

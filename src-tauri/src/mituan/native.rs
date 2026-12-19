//! MITUAN: project only the managed slots and their dependencies for ownership checks.
//! Actual provider writes use the upstream service, including DSH's per-file locks.
use super::*;
use crate::{dsh_config as dsh, workbuddy_config as wb};

pub(super) type Images = BTreeMap<PathBuf, Option<Vec<u8>>>;

pub(super) fn related(app: &AppType) -> Check<Images> {
    let paths = match app {
        AppType::Dsh => dsh::target_paths(),
        AppType::WorkBuddy => crate::settings::WorkBuddyEdition::ALL
            .into_iter()
            .map(wb::config_path_for)
            .filter(|p| *p != wb::config_path() && p.exists())
            .collect(),
        _ => return Ok(Images::new()),
    };
    paths
        .into_iter()
        .map(|p| Ok((p.clone(), contents(&p)?)))
        .collect()
}

pub(super) fn undo(path: &std::path::Path, before: &Option<Vec<u8>>) -> Check<()> {
    if let Some(data) = before {
        crate::config::atomic_write_private(path, data).map_err(|_| UNKNOWN)
    } else if path.exists() {
        fs::remove_file(path).map_err(|_| UNKNOWN)
    } else {
        Ok(())
    }
}

fn kimi_doc(bytes: &[u8]) -> Check<Value> {
    let d: Value =
        toml::from_str(std::str::from_utf8(bytes).map_err(|_| UNKNOWN)?).map_err(|_| UNKNOWN)?;
    let mut providers = json!({});
    if let Some(map) = d.get("providers") {
        for (id, p) in map.as_object().ok_or(UNKNOWN)? {
            if !p.is_object() {
                return Err(UNKNOWN);
            }
            providers[id] = json!({"provider":p,"name":p.get("name"),"models":{}});
        }
    }
    if let Some(map) = d.get("models") {
        for (alias, m) in map.as_object().ok_or(UNKNOWN)? {
            if let Some(id) = m["provider"].as_str() {
                providers[id]["models"][alias] = m.clone();
            }
        }
    }
    Ok(json!({"providers":providers,"aliases":d["models"],"default":d["default_model"]}))
}

fn work_doc(bytes: &[u8]) -> Check<Value> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| UNKNOWN)?
        .trim_start_matches('\u{feff}')
        .trim();
    let d: Value = if text.is_empty() || text == "null" {
        json!({})
    } else {
        serde_json::from_str(text).map_err(|_| UNKNOWN)?
    };
    let models = if d.is_array() {
        &d
    } else if d.is_object() {
        &d["models"]
    } else {
        return Err(UNKNOWN);
    };
    let mut providers = json!({});
    if !models.is_null() {
        for entry in models.as_array().ok_or(UNKNOWN)? {
            if let Some(owner) = entry[wb::OWNER_FIELD].as_str() {
                let node = &mut providers[owner];
                if node.is_null() {
                    *node = json!({"apiKey":entry["apiKey"],"name":entry["vendor"],"items":[]});
                }
                node["items"]
                    .as_array_mut()
                    .ok_or(UNKNOWN)?
                    .push(entry.clone());
            }
        }
    }
    Ok(json!({"providers":providers,"entries":models,"available":d.get("availableModels")}))
}

pub(super) fn dsh_ref(id: &str) -> String {
    format!(
        "CC_SWITCH_DSH_{}",
        id.replace('-', "_").to_ascii_uppercase()
    )
}

fn dsh_doc(bytes: &[u8]) -> Check<Value> {
    let refs: Value = if bytes.iter().all(u8::is_ascii_whitespace) {
        json!({})
    } else {
        let doc: serde_yaml::Value = serde_yaml::from_slice(bytes).map_err(|_| UNKNOWN)?;
        if doc["version"].as_u64() != Some(1) {
            return Err(UNKNOWN);
        }
        serde_json::to_value(&doc["refs"]).map_err(|_| UNKNOWN)?
    };
    if !refs.is_null() && !refs.is_object() {
        return Err(UNKNOWN);
    }
    let mut providers = json!({});
    let mut headless = false;
    for (p, content) in related(&AppType::Dsh)? {
        let Some(data) = content else { continue };
        let text = std::str::from_utf8(&data).map_err(|_| UNKNOWN)?;
        for e in dsh::entries(text).map_err(|_| UNKNOWN)? {
            if e["id"].as_str() == Some("credentials") && p == dsh::profile_path("headless") {
                headless = true
            }
            if e["id"].as_str() != Some("llm-pi-ai") || e["config"]["providers"].is_null() {
                continue;
            }
            for (id, node) in e["config"]["providers"].as_mapping().ok_or(UNKNOWN)? {
                let id = id.as_str().ok_or(UNKNOWN)?;
                let raw = serde_json::to_value(node).map_err(|_| UNKNOWN)?;
                let key = raw["apiKeyEnv"].as_str().unwrap_or_default();
                let item =
                    json!({"displayName":raw["displayName"],"apiKey":refs[key],"native":raw});
                if providers.get(id).is_some_and(|prior| prior != &item) {
                    if reserved(id) {
                        return Err(CONFLICT);
                    }
                    // Independent user profiles may define the same id with different settings.
                    // Retain every display name and reference for collision checks.
                    let n = providers.as_object().ok_or(UNKNOWN)?.len();
                    providers[format!("other:{n}:{id}")] = item;
                    continue;
                }
                providers[id] = item;
            }
        }
    }
    Ok(json!({"providers":providers,"refs":refs,"headless":headless}))
}
pub(super) fn doc(a: &AppType, b: &[u8]) -> Check<Value> {
    match a {
        AppType::Dsh => dsh_doc(b),
        AppType::Kimi => kimi_doc(b),
        AppType::WorkBuddy => work_doc(b),
        _ => unreachable!(),
    }
}

pub(super) fn work_taken(doc: &Value, model: &str, current: Option<&str>) -> bool {
    let mut present = false;
    for entry in doc["entries"].as_array().into_iter().flatten() {
        if entry["id"].as_str().is_some_and(|x| same(model, x)) {
            if current.is_none() || entry[wb::OWNER_FIELD].as_str() != current {
                return true;
            }
            present = true;
        }
    }
    // Upstream removes the id from availableModels on delete. Never claim a pre-existing reference.
    !present
        && doc["available"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|x| x.as_str().is_some_and(|x| same(model, x)))
}

fn work_conflict(row: &Provider, doc: &Value, old: &[Provider]) -> Option<usize> {
    model_ids(row).iter().position(|m| {
        work_taken(doc, m, Some(&row.id))
            || old
                .iter()
                .any(|p| p.id != row.id && model_ids(p).iter().any(|x| same(m, x)))
    })
}

pub(super) fn check(
    b: &Batch,
    row: &Provider,
    doc: &Value,
    prior: &[Provider],
    refresh: bool,
) -> Result<()> {
    match b.app {
        AppType::WorkBuddy => {
            if let Some(i) =
                work_conflict(row, doc, &b.old).or_else(|| work_conflict(row, doc, prior))
            {
                return Err(format!(
                    "模型「{}」已由其他供应商使用，请在 WorkBuddy 给自己的同名模型改名后再同步，无法改名时请联系管理员。",
                    model_ids(row)[i]
                ));
            }
            for e in doc["entries"].as_array().into_iter().flatten() {
                if e[wb::OWNER_FIELD].as_str() != Some(&row.id)
                    && e["vendor"].as_str().is_some_and(|v| same(v, &row.name))
                {
                    return Err(format!(
                        "供应商「{}」已存在，请在 WorkBuddy 给自己的同名供应商改名后再同步。",
                        row.name
                    ));
                }
            }
        }
        AppType::Kimi => {
            if !doc["default"].is_null() && !doc["default"].is_string() {
                return Err(UNKNOWN.into());
            }
            for alias in model_ids(row) {
                if (doc["aliases"].get(alias).is_some()
                    && (!refresh || doc["aliases"][alias]["provider"] != row.id))
                    || (!refresh && doc["default"] == alias)
                {
                    return Err(format!(
                        "模型别名「{alias}」已占用，请在 Kimi Code 给自己的同名别名改名，再选择原来的默认模型并同步。"
                    ));
                }
            }
        }
        AppType::Dsh => {
            let reference = dsh_ref(&row.id);
            if (!refresh && doc["refs"].get(&reference).is_some())
                || doc["providers"]
                    .as_object()
                    .ok_or(UNKNOWN)?
                    .iter()
                    .any(|(id, p)| id != &row.id && p["native"]["apiKeyEnv"] == reference)
            {
                return Err("DeepSeek Harness 中的密钥引用已占用，请保留配置并联系管理员。".into());
            }
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn verify(b: &Batch, doc: &Value, id: &str) -> Check<()> {
    if b.app == AppType::WorkBuddy {
        // Upstream removal visits both editions. An unclaimed copy must never be removed.
        for bytes in b.related.values().flatten() {
            if work_doc(bytes)?["providers"].get(id).is_some() {
                return Err(CONFLICT);
            }
        }
    }
    if b.app == AppType::Dsh {
        let reference = dsh_ref(id);
        if doc["providers"].get(id).is_none()
            || doc["providers"]
                .as_object()
                .ok_or(UNKNOWN)?
                .iter()
                .any(|(owner, p)| owner != id && p["native"]["apiKeyEnv"] == reference)
        {
            return Err(CONFLICT);
        }
    }
    Ok(())
}

pub(super) fn prepare(b: &mut Batch, rows: &[Provider], doc: &Value, remove: bool) -> Check<()> {
    match b.app {
        AppType::Kimi => {
            if !remove && b.receipt.slots.is_empty() {
                b.receipt.kimi_default = doc["default"].as_str().map(str::to_owned);
            }
            if remove
                && doc["default"]
                    .as_str()
                    .is_some_and(|k| rows.iter().any(|r| doc["aliases"][k]["provider"] == r.id))
            {
                let data = b.before.as_ref().ok_or(UNKNOWN)?;
                let mut table = std::str::from_utf8(data)
                    .map_err(|_| UNKNOWN)?
                    .parse::<toml_edit::DocumentMut>()
                    .map_err(|_| UNKNOWN)?;
                if let Some(original) = &b.receipt.kimi_default {
                    table["default_model"] = toml_edit::value(original);
                } else {
                    table.remove("default_model");
                }
                if contents(&b.path)? != b.before {
                    return Err(CONFLICT);
                }
                crate::config::atomic_write_private(&b.path, table.to_string().as_bytes())
                    .map_err(|_| WRITE)?;
            }
        }
        AppType::Dsh if !remove && b.receipt.slots.is_empty() => {
            b.receipt.headless_added = !doc["headless"].as_bool().unwrap_or(true)
                && dsh::profile_path("headless").exists();
        }
        _ => {}
    }
    Ok(())
}

// Upstream removes DSH's provider nodes but deliberately retains shared credential references.
pub(super) fn forget_dsh(b: &Batch, rows: &[Provider]) -> Check<()> {
    let _guard = DshLock::acquire(&b.path)?;
    let before = contents(&b.path)?;
    if before != b.before {
        return Err(CONFLICT);
    }
    let mut doc: serde_yaml::Value =
        serde_yaml::from_slice(before.as_deref().ok_or(UNKNOWN)?).map_err(|_| UNKNOWN)?;
    for row in rows {
        let reference = dsh_ref(&row.id);
        let key = doc["refs"]
            .as_mapping_mut()
            .ok_or(CONFLICT)?
            .remove(serde_yaml::Value::String(reference))
            .ok_or(CONFLICT)?;
        if key.as_str() != contains_key(&row.settings_config) {
            return Err(CONFLICT);
        }
    }
    let bytes = serde_yaml::to_string(&doc).map_err(|_| WRITE)?;
    crate::config::atomic_write_private(&b.path, bytes.as_bytes()).map_err(|_| WRITE)?;
    if b.receipt.headless_added && b.receipt.slots.is_empty() {
        let p = dsh::profile_path("headless");
        let _profile_lock = DshLock::acquire(&p)?;
        if let Some(data) = contents(&p)? {
            let text = std::str::from_utf8(&data).map_err(|_| UNKNOWN)?;
            let entries = dsh::entries(text).map_err(|_| UNKNOWN)?;
            let marker = serde_yaml::to_value(json!({"id":"credentials","disabled":false}))
                .map_err(|_| UNKNOWN)?;
            if entries.iter().filter(|v| **v == marker).count() == 1 {
                let token = serde_yaml::to_string(&vec![marker]).map_err(|_| UNKNOWN)?;
                if let Some(prefix) = text.strip_suffix(&token) {
                    crate::config::atomic_write_private(&p, prefix.as_bytes())
                        .map_err(|_| WRITE)?;
                }
            }
        }
    }
    Ok(())
}

// Use DSH’s exclusive <file>.lock convention for the two edits outside its provider writer.
struct DshLock(PathBuf);
impl DshLock {
    fn acquire(path: &std::path::Path) -> Check<Self> {
        use std::io::Write;
        let mut lock = path.as_os_str().to_owned();
        lock.push(".lock");
        let mut file = fs::File::create_new(&lock).map_err(|_| CONFLICT)?;
        let guard = Self(lock.into());
        writeln!(file, "{}", std::process::id()).map_err(|_| WRITE)?;
        Ok(guard)
    }
}
impl Drop for DshLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

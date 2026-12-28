//! Device-local provenance, committed by the same guarded writer as the live files.
//! Never open a path supplied by a provider. Only the fixed tool paths are writable.
use super::{current, reserved, AppError, AppType, Purpose};
use crate::{
    codex_config::{get_codex_config_path, get_codex_model_catalog_path},
    database::Database,
    live::{
        engine::{digest, read_current, LiveFile},
        patch::{Guarded, LivePatch, WholeFile},
        project::{claude::tombstone_sweep, codex::MODEL_CATALOG_JSON},
    },
    mode::{
        operation::{AppWrite, FileChange, OperationReport},
        state::{op, PendingTarget},
    },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::path::Path;

type Result<T> = std::result::Result<T, AppError>;

fn guarded(pre: Option<&[u8]>, then: WholeFile) -> Guarded {
    Guarded {
        expected_pre: digest(pre),
        then,
    }
}

fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    if path.is_symlink() {
        return Err(AppError::Message(
            "不能确认链接指向，已停止改写工具配置".into(),
        ));
    }
    Ok(read_current(path)?)
}

fn write_bytes(pre: Option<&[u8]>, bytes: Vec<u8>) -> Guarded {
    guarded(pre, WholeFile::Write(bytes))
}

fn catalog_ref(path: &Path, bytes: Option<&[u8]>) -> Result<Option<String>> {
    Ok(crate::live::patch::toml::parse(path, bytes)?
        .get(MODEL_CATALOG_JSON)
        .and_then(|i| i.as_str())
        .map(str::to_owned))
}

#[derive(Serialize, Deserialize)]
struct Catalog {
    owner: String,
    original: String,
    bytes: Option<String>,
    pointer: Option<String>,
    written: Option<String>,
}

fn corrupt(_: impl std::fmt::Display) -> AppError {
    AppError::Message("无法核实 Codex 模型目录备份，已保留现有配置".into())
}

pub(crate) fn codex(
    db: &Database,
    write: &AppWrite<'_>,
    op: &str,
    changes: &[FileChange<'_>],
    target: PendingTarget,
) -> Result<OperationReport> {
    let record = write.store.file("mituan-codex-catalog.json");
    let saved = read(&record)?;
    let next = target.pointer.as_deref();
    let entering = next.is_some_and(reserved);
    if !entering && saved.is_none() {
        return write.run(op, changes, target);
    }
    let path = get_codex_config_path();
    let file = get_codex_model_catalog_path();
    let old = read(&path)?;
    let pointer = catalog_ref(&path, old.as_deref())?;
    let mut snapshot = if let Some(data) = saved.as_deref() {
        serde_json::from_slice::<Catalog>(data).map_err(corrupt)?
    } else {
        let Some(original) = pointer.as_deref() else {
            return write.run(op, changes, target);
        };
        let Some(owner) =
            current::provider_for(db, &AppType::Codex, Purpose::Direct)?.filter(|s| !reserved(s))
        else {
            return write.run(op, changes, target);
        };
        let before = read(&file)?;
        Catalog {
            owner,
            original: original.into(),
            bytes: before.as_ref().map(|b| STANDARD.encode(b)),
            pointer: pointer.clone(),
            written: digest(before.as_deref()),
        }
    };
    let returning = next == Some(snapshot.owner.as_str());
    let mut output: Vec<_> = changes
        .iter()
        .filter(|c| c.file.path != file && c.file.path != path)
        .map(|c| FileChange {
            file: c.file.clone(),
            patch: c.patch,
        })
        .collect();
    let config_guard;
    if let Some(change) = changes.iter().find(|c| c.file.path == path) {
        let mut bytes = change.patch.apply(&path, old.as_deref())?;
        if pointer != snapshot.pointer || returning {
            // Preserve a replacement/removal in the live file, including on a later refresh.
            let keep = if pointer != snapshot.pointer {
                pointer.as_ref()
            } else {
                Some(&snapshot.original)
            };
            let mut doc = crate::live::patch::toml::parse(&path, Some(&bytes))?;
            match keep {
                Some(value) => doc[MODEL_CATALOG_JSON] = toml_edit::value(value.as_str()),
                None => {
                    doc.remove(MODEL_CATALOG_JSON);
                }
            }
            bytes = doc.to_string().into_bytes();
        } else {
            snapshot.pointer = catalog_ref(&path, Some(&bytes))?;
        }
        config_guard = write_bytes(old.as_deref(), bytes);
        output.push(FileChange {
            file: change.file.clone(),
            patch: &config_guard,
        });
    }
    let live = read(&file)?;
    let catalog_guard;
    if digest(live.as_deref()) == snapshot.written {
        let replacement = if returning {
            snapshot
                .bytes
                .as_ref()
                .map(|s| STANDARD.decode(s).map_err(corrupt))
                .transpose()?
        } else if let Some(change) = changes.iter().find(|c| c.file.path == file) {
            change.patch.apply_file(&file, live.as_deref())?
        } else {
            live.clone()
        };
        snapshot.written = digest(replacement.as_deref());
        catalog_guard = guarded(
            live.as_deref(),
            replacement.map_or(WholeFile::Delete, WholeFile::Write),
        );
        output.push(FileChange {
            file: LiveFile::shared(file),
            patch: &catalog_guard,
        });
    }
    let journal = guarded(
        saved.as_deref(),
        if returning {
            WholeFile::Delete
        } else {
            WholeFile::Write(serde_json::to_vec(&snapshot).map_err(corrupt)?)
        },
    );
    output.push(FileChange {
        file: LiveFile::private(record),
        patch: &journal,
    });
    write.run(op, &output, target)
}

const CLAUDE: &str = "mituan-claude-created";
pub(crate) fn claude(
    write: &AppWrite<'_>,
    op: &str,
    changes: &[FileChange<'_>],
    target: PendingTarget,
    keys: Option<&[String]>,
) -> Result<OperationReport> {
    let record = write.store.file(CLAUDE);
    let saved = read(&record)?;
    let [change] = changes else {
        return write.run(op, changes, target);
    };
    if saved.is_none() && !target.pointer.as_deref().is_some_and(reserved) {
        return write.run(op, changes, target);
    }
    let file = &change.file;
    let pre = read(&file.path)?;
    if saved.is_none() && pre.is_some() {
        return write.run(op, changes, target);
    }
    let bytes = change.patch.apply(&file.path, pre.as_deref())?;
    let settled = match keys {
        Some(keys) => tombstone_sweep(keys).apply(&file.path, Some(&bytes))?,
        None => bytes.clone(),
    };
    let unchanged = saved.as_deref() == digest(pre.as_deref()).as_deref().map(str::as_bytes);
    let marker = if unchanged {
        WholeFile::Write(crate::live::engine::sha256_hex(&settled).into_bytes())
    } else {
        WholeFile::Delete
    };
    let changes = [
        FileChange {
            file: file.clone(),
            patch: &write_bytes(pre.as_deref(), bytes),
        },
        FileChange {
            file: LiveFile::private(record),
            patch: &guarded(saved.as_deref(), marker),
        },
    ];
    write.run(op, &changes, target)
}

pub(super) fn finish_claude(db: &Database) -> Result<()> {
    use crate::services::provider::claude_direct;
    if !crate::live::engine::DeviceStore::for_device()
        .file(CLAUDE)
        .exists()
    {
        return Ok(());
    }
    claude_direct::settle_claude_tombstones()?;
    let write = AppWrite::begin(db, AppType::Claude.as_str())?;
    let record = write.store.file(CLAUDE);
    let Some(saved) = read(&record)? else {
        return Ok(());
    };
    let file = claude_direct::settings_file();
    let pre = read(&file.path)?;
    let drop_file = guarded(pre.as_deref(), WholeFile::Delete);
    let drop_record = guarded(Some(&saved), WholeFile::Delete);
    let mut changes = vec![];
    if pre.as_deref().is_some_and(|b| {
        let empty = serde_json::from_slice::<serde_json::Value>(b)
            .is_ok_and(|v| v == serde_json::json!({}) || v == serde_json::json!({"env":{}}));
        empty && crate::live::engine::sha256_hex(b).as_bytes() == saved
    }) {
        changes.push(FileChange {
            file,
            patch: &drop_file,
        });
    }
    changes.push(FileChange {
        file: LiveFile::private(record),
        patch: &drop_record,
    });
    write.run(op::APPLY, &changes, PendingTarget::default())?;
    Ok(())
}

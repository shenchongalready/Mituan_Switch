//! MITUAN: only the public announcement fields are allowed through IPC.
use crate::{Result, display::STATUS, transport::incompatible};
use chrono::DateTime;
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Default, Serialize)]
pub struct Announcements {
    pub enabled: bool,
    pub items: Vec<Announcement>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Announcement {
    pub id: i64,
    pub kind: String,
    pub content: String,
    pub published_at: i64,
    pub extra: String,
}

impl Announcement {
    fn read(row: &Value) -> Option<Self> {
        let content = row["content"].as_str()?;
        let kind = match row["type"].as_str() {
            Some(value @ ("ongoing" | "success" | "warning" | "error")) => value,
            _ => "default",
        };
        if content.trim().is_empty() {
            return None;
        }
        Some(Self {
            id: row["id"].as_i64()?,
            kind: kind.to_owned(),
            content: content.chars().take(4000).collect(),
            published_at: DateTime::parse_from_rfc3339(row["publishDate"].as_str()?)
                .ok()?
                .timestamp(),
            extra: row["extra"].as_str().unwrap_or_default().to_owned(),
        })
    }
}

impl Announcements {
    pub(crate) fn read(data: &Value) -> Result<Self> {
        match data["announcements_enabled"].as_bool() {
            Some(false) => return Ok(Self::default()),
            Some(true) => {}
            None => return Err(incompatible(STATUS, "announcements_enabled")),
        }
        let mut items: Vec<_> = data["announcements"]
            .as_array()
            .ok_or_else(|| incompatible(STATUS, "announcements"))?
            .iter()
            .filter_map(Announcement::read)
            .collect();
        items.sort_by_key(|item| std::cmp::Reverse(item.published_at));
        items.truncate(20);
        Ok(Self {
            enabled: true,
            items,
        })
    }
}

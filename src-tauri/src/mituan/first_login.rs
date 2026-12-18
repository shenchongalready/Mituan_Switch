//! MITUAN: bootstrap is a single explicit sign-in, never an effect of page load.
use super::*;
use crate::{live::engine::DeviceStore, mode::state};
use std::{path::Path, time::Duration};

const MANUAL: &str = "请到工具页核对后手动选择。";
const UNKNOWN: &str = "无法确认原配置，未自动切换";
const ROUTED: &str = "正在路由或聚合，已保留当前模式";
type Check<T> = std::result::Result<T, &'static str>;

fn tool(a: &AppType) -> &'static str {
    match a {
        AppType::Claude => "Claude Code",
        AppType::Codex => "Codex",
        _ => "OpenCode",
    }
}

// An existing device has already had a chance to choose providers in a previous release.
fn claim(s: &AppState) -> Result<bool> {
    const FLAG: &str = "mituan.first-login";
    if s.db.get_setting(FLAG).map_err(err)?.is_some() {
        return Ok(false);
    }
    let fresh = s.db.get_setting("mituan.device").map_err(err)?.is_none();
    // Consume before side effects. A failed or interrupted setup must not switch on re-login.
    s.db.set_setting(FLAG, "1").map_err(err)?;
    Ok(fresh)
}

fn exists(path: &Path) -> Check<bool> {
    match path.symlink_metadata() {
        Ok(m) if m.is_file() => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        _ => Err(UNKNOWN),
    }
}

// Check both before provisioning and immediately before the upstream switch. Never
// substitute the official seed for an unimported file or a broken routing state.
fn baseline(s: &AppState, a: &AppType) -> Check<(String, Value)> {
    if *a == AppType::OpenCode {
        let path = crate::opencode_config::get_opencode_config_path().map_err(|_| UNKNOWN)?;
        exists(&path)?;
        let config = crate::opencode_config::read_opencode_config().map_err(|_| UNKNOWN)?;
        if !config.is_object() || config.get("provider").is_some_and(|v| !v.is_object()) {
            return Err(UNKNOWN);
        }
        return Ok((String::new(), config));
    }
    if state::mode_state(&DeviceStore::for_device(), a.as_str())
        .map_err(|_| UNKNOWN)?
        .is_proxy()
        || s.proxy_service.live_has_proxy_placeholder(a)
    {
        return Err(ROUTED);
    }
    let id = original(s, a).map_err(|_| UNKNOWN)?;
    let row =
        s.db.get_provider_by_id(&id, a)
            .map_err(|_| UNKNOWN)?
            .ok_or(UNKNOWN)?;
    let live = match a {
        AppType::Claude if exists(&crate::config::get_claude_settings_path())? => {
            let v = ProviderService::read_live_settings(a.clone()).map_err(|_| UNKNOWN)?;
            let mut imported = v.clone();
            crate::services::provider::normalize_claude_models_in_value(&mut imported);
            if !v.is_object()
                || v.get("env").is_some_and(|e| !e.is_object())
                || imported != row.settings_config
            {
                return Err(UNKNOWN);
            }
            v
        }
        AppType::Codex
            if exists(&crate::codex_config::get_codex_config_path())?
                | exists(&crate::codex_config::get_codex_auth_path())? =>
        {
            let v = crate::codex_config::read_codex_live_settings().map_err(|_| UNKNOWN)?;
            let t: toml::Table = v["config"]
                .as_str()
                .ok_or(UNKNOWN)?
                .parse()
                .map_err(|_| UNKNOWN)?;
            if !v["auth"].is_object()
                || v["auth"] != row.settings_config["auth"]
                || v["config"] != row.settings_config["config"]
                || t.get("model_provider").is_some_and(|p| {
                    !p.as_str().is_some_and(|id| {
                        id == "openai"
                            || t.get("model_providers")
                                .and_then(|m| m.get(id))
                                .is_some_and(|v| v.is_table())
                    })
                })
            {
                return Err(UNKNOWN);
            }
            v
        }
        _ if id == format!("{}-official", a.as_str()) => Value::Null,
        _ => return Err(UNKNOWN),
    };
    Ok((id, live))
}

fn eligible(a: &AppType, kind: &str) -> bool {
    matches!(
        (a, kind),
        (AppType::Claude, "claude")
            | (AppType::Codex, "gpt")
            | (AppType::OpenCode, "gpt" | "claude")
    )
}

struct Target {
    app: AppType,
    prior: Check<(String, Value)>,
    defaults: Vec<(String, String)>,
}

impl Target {
    fn activate(&self, s: &AppState) -> Check<String> {
        let a = &self.app;
        let prior = self.prior.as_ref().map_err(|e| *e)?;
        if self.defaults.is_empty() {
            return Err("默认号池未就绪，未自动切换");
        }
        if &baseline(s, a)? != prior {
            return Err("原配置刚刚发生变化，未自动切换");
        }
        if *a == AppType::OpenCode {
            let mut names = vec![];
            for (id, name) in &self.defaults {
                if prior.1["provider"].get(id).is_some() {
                    return Err(UNKNOWN);
                }
                match ProviderService::switch(s, a.clone(), id) {
                    Ok(_) => names.push(name.as_str()),
                    Err(_) => names.push("有卡片写入失败，请手动检查"),
                }
            }
            return Ok(format!(
                "已保留原供应商和默认模型。添加结果：{}。",
                names.join("、")
            ));
        }
        let [(id, name)] = &self.defaults[..] else {
            return Err("默认号池不唯一，未自动切换");
        };
        let original =
            s.db.get_provider_by_id(&prior.0, a)
                .map_err(|_| UNKNOWN)?
                .ok_or(UNKNOWN)?;
        let result = ProviderService::switch(s, a.clone(), id).map_err(|_| "自动切换失败")?;
        let warning = if result.warnings.is_empty() {
            ""
        } else {
            "写入有警告，请在工具页检查。"
        };
        Ok(format!(
            "已直连「{name}」，原配置在「{}」。{warning}",
            original.name
        ))
    }
}

fn targets(s: &AppState) -> (Vec<Target>, Vec<String>) {
    let mut apps = vec![];
    let mut notes = vec![];
    for app in TOOLS {
        if crate::commands::tool_runs_in_wsl(app.as_str())
            || crate::commands::locate_detected_tool(app.as_str(), Duration::from_secs(3)).is_err()
        {
            notes.push(format!(
                "{}：未检测到可用的本机命令，安装后可手动添加。",
                tool(&app)
            ));
            continue;
        }
        apps.push(Target {
            prior: baseline(s, &app),
            app,
            defaults: vec![],
        });
    }
    (apps, notes)
}

pub(super) async fn setup(s: &AppState, client: &Client) -> Result<Vec<String>> {
    if !claim(s)? {
        return Ok(vec![]);
    }
    let state = s.clone();
    let (mut apps, mut notes) = tokio::task::spawn_blocking(move || targets(&state))
        .await
        .map_err(err)?;
    if apps.is_empty() {
        return Ok(notes);
    }
    let owner = client.owner().map_err(err)?.ok_or("请先登录")?;
    let device = device(s)?;
    let pools = client.list().await.map_err(err)?;
    for p in pools
        .iter()
        .filter(|p| p.authorized && !p.allowed_models.is_empty())
    {
        let Some(plan) = p.plan_id.as_deref() else {
            continue;
        };
        let (pool, key) = match client
            .provision(owner, plan, &device, &p.allowed_models)
            .await
        {
            Ok(pair) => pair,
            Err(e) => {
                log::warn!(
                    "[MITUAN] auto pool={} provision={}",
                    p.pool_type,
                    category(&e)
                );
                notes.push(format!(
                    "{}：未取得设备令牌，请用「添加或刷新」重试。",
                    p.title
                ));
                continue;
            }
        };
        for target in &mut apps {
            let app = &target.app;
            let row = make_card(app, owner, &pool, &key)?;
            let candidate = (row.id.clone(), row.name.clone());
            if store_card(s, app.clone(), row, "auto", pool.pool_type)
                .await
                .is_err()
            {
                notes.push(format!(
                    "{}：{} 卡片未确认写入，请用「添加或刷新」检查。",
                    tool(app),
                    pool.title
                ));
            } else if eligible(app, pool.pool_type) {
                target.defaults.push(candidate);
            }
        }
    }
    let state = s.clone();
    tokio::task::spawn_blocking(move || {
        for target in apps {
            let result = target.activate(&state);
            log::info!(
                "[MITUAN] auto tool={} activate={}",
                target.app.as_str(),
                result.as_ref().err().copied().unwrap_or("ok")
            );
            let summary = result.unwrap_or_else(|why| format!("{why}。{MANUAL}"));
            notes.push(format!("{}：{summary}", tool(&target.app)));
        }
        notes
    })
    .await
    .map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Database;

    #[test]
    fn first_login_matrix() {
        let Some(case) = std::env::var_os("MITUAN_FIRST_CASE") else {
            for kind in [
                "fresh", "import", "edited", "invalid", "route", "stack", "upgrade",
            ] {
                let home = tempfile::tempdir().unwrap();
                let child = std::process::Command::new(std::env::current_exe().unwrap())
                    .args([
                        "mituan::first_login::tests::first_login_matrix",
                        "--exact",
                        "--nocapture",
                    ])
                    .env("MITUAN_FIRST_CASE", kind)
                    .env("CC_SWITCH_TEST_HOME", home.path())
                    .env("HOME", home.path())
                    .env("XDG_CONFIG_HOME", home.path().join(".config"))
                    .current_dir(home.path())
                    .output()
                    .unwrap();
                assert!(
                    child.status.success(),
                    "{kind}: {}",
                    String::from_utf8_lossy(&child.stderr)
                );
            }
            return;
        };
        let home = std::env::current_dir().unwrap();
        assert_eq!(crate::config::get_home_dir().canonicalize().unwrap(), home);
        let case = case.to_str().unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let s = AppState::new(std::sync::Arc::new(Database::init().unwrap()));
        if case == "upgrade" {
            device(&s).unwrap();
            assert!(!claim(&s).unwrap());
            return;
        }
        assert!(claim(&s).unwrap());
        assert!(!claim(&s).unwrap());
        let mut g = rt.block_on(s.db.get_global_proxy_config()).unwrap();
        g.listen_port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        rt.block_on(s.db.update_global_proxy_config(g)).unwrap();
        let source = [
            (
                AppType::Claude,
                crate::config::get_claude_settings_path(),
                r#"{"env":{"ANTHROPIC_MODEL":"original"}}"#,
            ),
            (
                AppType::Codex,
                crate::codex_config::get_codex_config_path(),
                "model = 'original'\n",
            ),
            (
                AppType::OpenCode,
                crate::opencode_config::get_opencode_config_path().unwrap(),
                r#"{"model":"user/local","provider":{}}"#,
            ),
        ];
        if matches!(case, "import" | "invalid") {
            for (app, path, body) in &source {
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, if case == "invalid" { "{" } else { body }).unwrap();
                if case == "import" && *app != AppType::OpenCode {
                    assert!(ProviderService::import_default_config(&s, app.clone()).unwrap());
                }
            }
        }
        s.db.init_default_official_providers().unwrap();
        for (app, path, _) in source {
            let mut target = Target {
                app: app.clone(),
                prior: baseline(&s, &app),
                defaults: vec![],
            };
            for gpt in [true, false] {
                let pool = super::super::tests::pool(gpt);
                let row = make_card(&app, 4, &pool, &Secret::new("test-only")).unwrap();
                if eligible(&app, pool.pool_type) {
                    target.defaults.push((row.id.clone(), row.name.clone()));
                }
                rt.block_on(store_card(&s, app.clone(), row, "auto", pool.pool_type))
                    .unwrap();
            }
            if case == "edited" {
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(
                    &path,
                    if app == AppType::Codex {
                        "model = 'changed'"
                    } else {
                        r#"{"model":"changed"}"#
                    },
                )
                .unwrap();
            }
            if matches!(case, "route" | "stack") && app != AppType::OpenCode {
                rt.block_on(controller::enter_with_route(
                    &s,
                    &app,
                    case == "stack",
                    Some(&target.defaults[0].0),
                ))
                .unwrap();
                assert_eq!(target.activate(&s), Err(ROUTED));
                rt.block_on(controller::exit(&s, &app)).unwrap();
            } else if matches!(case, "edited" | "invalid") {
                let before = std::fs::read(&path).unwrap();
                assert!(target.activate(&s).is_err());
                assert_eq!(std::fs::read(&path).unwrap(), before);
            } else {
                target
                    .activate(&s)
                    .unwrap_or_else(|e| panic!("{}: {e}", app.as_str()));
                if app == AppType::OpenCode {
                    let v = crate::opencode_config::read_opencode_config().unwrap();
                    assert_eq!(v["provider"].as_object().unwrap().len(), 2);
                    if case == "import" {
                        assert_eq!(v["model"], "user/local");
                    }
                } else {
                    let id = current::provider_for(&s.db, &app, Purpose::Direct)
                        .unwrap()
                        .unwrap();
                    assert!(id.ends_with(if app == AppType::Codex {
                        "-gpt-17"
                    } else {
                        "-claude-27"
                    }));
                    assert_eq!(original(&s, &app).unwrap(), target.prior.unwrap().0);
                }
            }
        }
        if matches!(case, "fresh" | "import") {
            rt.block_on(cleanup(&s, 4)).unwrap();
            assert!(!claim(&s).unwrap());
        }
    }
}

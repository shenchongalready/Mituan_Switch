use super::*;
use crate::mituan::tests::pool;
use std::sync::Arc;

fn cards(app: &AppType) -> Vec<Provider> {
    let pools = [pool(false), pool(true)];
    ordered(app, &pools)
        .unwrap()
        .iter()
        .map(|p| make_card(app, 4, p, &Secret::new(format!("fixture-{}", p.pool_type))).unwrap())
        .collect()
}

#[test]
fn defaults_fallback_only_on_missing_entitlement() {
    for a in APPS {
        assert!(cards(&a)[0].id.contains(if a == AppType::Mcode {
            "-claude-"
        } else {
            "-gpt-"
        }));
        for g in [false, true] {
            let mut p = [pool(g), pool(!g)];
            p[0].authorized = false;
            assert_eq!(ordered(&a, &p).unwrap()[0].pool_type, p[1].pool_type);
            p[0].authorized = true;
            p[0].allowed_models.clear();
            assert!(ordered(&a, &p).is_err());
            assert!(ordered(&a, &[pool(g), pool(g)]).is_err());
        }
    }
}

#[test]
fn isolated_native_cards() {
    let Some(case) = std::env::var_os("MITUAN_NATIVE_CASE") else {
        for case in [
            "existing",
            "fresh",
            "collision",
            "add_failure",
            "delete_failure",
            "external",
            "refresh",
            "foreign",
            "changed",
            "selection",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
            cmd.args([
                "mituan::additive::tests::isolated_native_cards",
                "--exact",
                "--nocapture",
            ])
            .env("MITUAN_NATIVE_CASE", case)
            .env("HOME", dir.path())
            .env("CC_SWITCH_TEST_HOME", dir.path())
            .env("XDG_CONFIG_HOME", dir.path().join(".config"))
            .current_dir(dir.path());
            for key in [
                "QODERCN_CONFIG_DIR",
                "QODER_CONFIG_DIR",
                "MAVIS_DATA_DIR",
                "MINIMAX_DATA_DIR",
            ] {
                cmd.env_remove(key);
            }
            let out = cmd.output().unwrap();
            assert!(
                out.status.success(),
                "{case}: {} {}",
                String::from_utf8_lossy(&out.stderr),
                String::from_utf8_lossy(&out.stdout)
            );
            println!("native {case} ok");
        }
        return;
    };
    let case = case.to_str().unwrap();
    let s = AppState::new(Arc::new(crate::Database::init().unwrap()));
    let rt = tokio::runtime::Runtime::new().unwrap();
    let mut changes = vec![];
    let mut original = vec![];
    for a in APPS {
        let p = path(&a);
        assert!(p.starts_with(crate::config::get_home_dir()));
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        let member = match a {
            AppType::Qoder => {
                json!({"model":{"name":"local/mine","keep":true},"providers":{"local":{"models":[{"model":"mine"}]}}})
            }
            AppType::Mcode => {
                json!({"model":"local/mine","custom_provider":{"local":{"api":"openai-responses","models":{"mine":{}}}}})
            }
            _ => {
                json!({"config":{"providerOrder":["new-provider"],"defaultModel":"mine","providerConfigRules":{"providerRules":[{"providerId":"new-provider","config":{"personalModelIds":["mine"]}}]}}})
            }
        };
        if case != "fresh" {
            fs::write(&p, member.to_string()).unwrap();
        }
        original.push((a.clone(), contents(&p).unwrap(), member));
        let rows = cards(&a);
        if case == "foreign" {
            let member = Provider::with_id(rows[0].id.clone(), "member".into(), json!({}), None);
            s.db.save_provider(&a, &member).unwrap();
            assert!(Batch::preflight(&s, &a, &rows).is_err());
            rt.block_on(super::super::cleanup(&s, 4)).unwrap();
            assert!(s.db.provider_exists(&member.id, &a).unwrap());
            continue;
        }
        if case == "collision" {
            for conflict in [
                json!({"selected":"local/gpt-6.3-astra"}),
                json!({"entry":{"name":rows[0].name}}),
                json!({(rows[1].id.clone()):{}}),
            ] {
                fs::write(&p, conflict.to_string()).unwrap();
                assert!(Batch::preflight(&s, &a, &rows).is_err());
            }
            fs::write(&p, "{bad").unwrap();
            assert!(Batch::preflight(&s, &a, &rows).is_err());
            fs::write(&p, "{}").unwrap();
            s.db.save_provider(
                &a,
                &Provider::with_id("member".to_string(), rows[0].name.clone(), json!({}), None),
            )
            .unwrap();
            assert!(Batch::preflight(&s, &a, &rows).is_err());
            continue;
        }
        changes.push((Batch::preflight(&s, &a, &rows).unwrap(), rows));
    }
    if matches!(case, "collision" | "foreign") {
        return;
    }
    if case == "changed" {
        let file = path(&AppType::ZCode);
        fs::write(&file, "{}").unwrap();
        assert!(commit(&s, changes, false).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "{}");
        for (a, bytes, _) in original.iter().take(2) {
            assert_eq!(contents(&path(a)).unwrap(), *bytes);
            assert!(s.db.get_all_providers(a).unwrap().is_empty());
        }
        return;
    }
    if case == "add_failure" {
        s.db.conn.lock().unwrap().execute_batch("CREATE TRIGGER fail_second BEFORE INSERT ON providers WHEN NEW.app_type='mcode' BEGIN SELECT RAISE(ABORT, 'fixture'); END;").unwrap();
        assert!(commit(&s, changes, false).is_err());
        for (a, b, _) in original {
            assert_eq!(contents(&path(&a)).unwrap(), b);
            assert!(s.db.get_setting(&slot(&a)).unwrap().is_none());
            assert!(s.db.get_all_providers(&a).unwrap().is_empty());
        }
        return;
    }
    commit(&s, changes, false).unwrap();
    if case == "refresh" {
        for a in APPS {
            for p in cards(&a) {
                manual(&s, &a, p).unwrap();
            }
        }
    }
    let mut snapshots = vec![];
    for a in APPS {
        let bytes = contents(&path(&a)).unwrap();
        let doc = document(&a, bytes.as_deref()).unwrap();
        let native = nodes(&a, &doc).unwrap();
        for row in cards(&a) {
            let item = native[row.id.as_str()];
            let g = row.id.contains("-gpt-");
            let protocol = match a {
                AppType::Qoder => &item["protocol"],
                AppType::Mcode => &item["api"],
                _ => &item["config"]["api"]["type"],
            };
            assert_eq!(
                protocol,
                if g {
                    "openai-responses"
                } else if a == AppType::Qoder {
                    "anthropic"
                } else {
                    "anthropic-messages"
                }
            );
            assert!(overlaps(
                item,
                &[if g { "gpt-6.3-astra" } else { "MiniMax-M4" }]
            ));
            assert!(s.db.provider_exists(&row.id, &a).unwrap());
        }
        assert!(!s
            .db
            .get_setting(&slot(&a))
            .unwrap()
            .unwrap()
            .contains("fixture"));
        if a == AppType::Qoder {
            assert_eq!(
                doc["model"]["name"],
                if case == "fresh" {
                    "mituan-device-4-qoder-gpt-17/gpt-6.3-astra"
                } else {
                    "local/mine"
                }
            );
        }
        snapshots.push((a, bytes));
    }
    if case == "selection" {
        qoder_models::set_model(qoder::current_edition(), "auto").unwrap();
        original[0].2["model"]["name"] = json!("auto");
    }
    if case == "external" {
        let a = AppType::ZCode;
        let p = path(&a);
        let edited = fs::read_to_string(&p)
            .unwrap()
            .replace("sk-fixture-gpt", "member-replaced");
        fs::write(&p, &edited).unwrap();
        assert!(rt.block_on(super::super::cleanup(&s, 4)).is_err());
        assert_eq!(fs::read_to_string(p).unwrap(), edited);
        assert_eq!(contents(&path(&AppType::Qoder)).unwrap(), snapshots[0].1);
        return;
    }
    if case == "delete_failure" {
        s.db.conn.lock().unwrap().execute_batch("CREATE TRIGGER refuse BEFORE DELETE ON providers WHEN OLD.app_type='zcode' BEGIN SELECT RAISE(ABORT, 'fixture'); END;").unwrap();
        assert!(rt.block_on(super::super::cleanup(&s, 4)).is_err());
        for (a, b) in snapshots {
            assert_eq!(contents(&path(&a)).unwrap(), b);
            for row in cards(&a) {
                assert!(s.db.provider_exists(&row.id, &a).unwrap());
            }
        }
        s.db.conn
            .lock()
            .unwrap()
            .execute_batch("DROP TRIGGER refuse")
            .unwrap();
    }
    rt.block_on(super::super::cleanup(&s, 4)).unwrap();
    for (a, _, member) in original {
        let doc = document(&a, contents(&path(&a)).unwrap().as_deref()).unwrap();
        assert!(!doc.to_string().contains("mituan-device"));
        assert!(!doc.to_string().contains("fixture"));
        if case != "fresh" {
            for (key, val) in nodes(&a, &member).unwrap() {
                assert_eq!(nodes(&a, &doc).unwrap()[key], val);
            }
            assert_eq!(doc["model"], member["model"]);
            assert_eq!(
                doc["config"]["defaultModel"],
                member["config"]["defaultModel"]
            );
        } else if a == AppType::Qoder {
            assert!(doc.get("model").is_none())
        }
        assert!(s.db.get_setting(&slot(&a)).unwrap().is_none());
        for row in cards(&a) {
            assert!(!s.db.provider_exists(&row.id, &a).unwrap());
        }
    }
}

use super::*;

/// A grant owns its tunnel. The original kit owns the workspace and serializes
/// changes to its authorized keys and service definitions.
pub(super) fn owner(kit: &Kit) -> Result<Option<Kit>> {
    match fs::read_to_string(kit.download.join("resource-id")) {
        Ok(id) => Ok(Some(Kit::from_dir(kit_dir(&id)?)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(e)),
    }
}

fn label(kit: &Kit, mode: &str) -> String {
    if mode == "folder" {
        if let Ok(bytes) = fs::read(kit.root.join("owner.json")) {
            if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                if let Some(path) = v["folder"].as_str() {
                    return path.to_owned();
                }
            }
        }
    }
    format!("Ubuntu · {}", &kit.id[kit.id.len() - 6..])
}

pub(super) fn choices(grant: &Kit) -> Result<Vec<Value>> {
    let mode = automatic::data(grant)?["mode"].clone();
    let Ok(origin) = fs::read_to_string(grant.download.join("origin")) else {
        return Ok(Vec::new());
    };
    let mut list = Vec::new();
    for dir in fs::read_dir(
        grant
            .download
            .parent()
            .ok_or("Каталог ресурсов недоступен")?,
    )
    .map_err(err)?
    .flatten()
    {
        let path = dir.path();
        if path == grant.download
            || !fs::read_to_string(path.join("origin")).is_ok_and(|value| value.trim() == origin.trim())
            || path.join("resource-id").exists()
            || !path.join("connection.json").is_file()
        {
            continue;
        }
        let Ok(resource) = Kit::from_dir(path) else {
            continue;
        };
        if automatic::data(&resource).is_ok_and(|v| v["mode"] == mode) {
            list.push(
                json!({"id":resource.id,"label":label(&resource,mode.as_str().unwrap_or("")),"origin":fs::read_to_string(resource.download.join("origin")).ok()}),
            );
        }
    }
    list.sort_by_key(|v| v["label"].as_str().unwrap_or("").to_lowercase());
    Ok(list)
}

fn relay(grant: &Kit, resource: &Kit) -> String {
    if grant.id == resource.id {
        "gateway".into()
    } else {
        format!("link-{}", grant.id)
    }
}

fn unit(grant: &Kit, resource: &Kit) -> String {
    if grant.id == resource.id {
        "astralops-link.service".into()
    } else {
        format!("astralops-{}.service", grant.id)
    }
}

fn guest(resource: &Kit, args: &[&str], input: Option<&str>) -> Result<String> {
    let mut cmd = vec!["exec", &resource.id, "--", "sudo", "-n"];
    cmd.extend_from_slice(args);
    automatic::mp(&automatic::multipass(false)?, &cmd, input)
}

fn write_guest(resource: &Kit, path: &str, data: &str) -> Result<()> {
    guest(
        resource,
        &[
            "sh",
            "-ec",
            r#"printf '%s' "$1" > "$2""#,
            "write",
            data,
            path,
        ],
        None,
    )?;
    Ok(())
}

fn folder_keys(resource: &Kit, grant: &Kit, enabled: bool) -> Result<()> {
    let path = resource.root.join("authorized_keys");
    let keys = fs::read_to_string(&path).map_err(err)?;
    let mut lines: Vec<_> = keys
        .lines()
        .filter(|s| !s.trim().is_empty() && s.trim() != grant.public.trim())
        .collect();
    if enabled {
        lines.push(grant.public.trim());
    }
    fs::write(path, lines.join("\n") + "\n").map_err(err)?;
    resource.docker(&[
        "exec",
        "-T",
        "workspace",
        "install",
        "-m",
        "0644",
        "/etc/astralops/authorized_keys",
        "/run/sshd/authorized_keys",
    ])?;
    Ok(())
}

pub(super) fn attach(grant: &Kit, id: &str) -> Result<Value> {
    let _grant_lock = grant.lock()?;
    if !choices(grant)?.iter().any(|v| v["id"] == id) {
        return Err("Ресурс недоступен на этом ПК".into());
    }
    let resource = Kit::from_dir(kit_dir(id)?)?;
    let _lock = resource.lock()?;
    let mode = automatic::data(grant)?["mode"]
        .as_str()
        .ok_or("Нет типа ресурса")?
        .to_owned();
    if let Some(old) = owner(grant)? {
        if old.id != id {
            return Err("Подключение уже связано с другим ресурсом".into());
        }
    } else if grant.download.join("connection.json").exists() {
        return Err("Создайте отдельное подключение к ресурсу".into());
    }
    fs::write(grant.download.join("resource-id"), id).map_err(err)?;
    fs::write(resource.root.join("shared"), b"1").map_err(err)?;
    let (host, transport) = if mode == "folder" {
        let cfg_path = resource.root.join("compose.json");
        let mut cfg: Value =
            serde_json::from_slice(&fs::read(&cfg_path).map_err(err)?).map_err(err)?;
        let name = relay(grant, &resource);
        let mut extra = json!({});
        automatic::folder_gateway(grant, &mut extra)?;
        let mut service = extra["services"]["gateway"].take();
        service["volumes"] = json!([format!("{name}:/link")]);
        cfg["services"][&name] = service;
        cfg["volumes"][&name] = json!({});
        let tmp = cfg_path.with_extension("next");
        write_json(&tmp, &cfg)?;
        fs::rename(tmp, cfg_path).map_err(err)?;
        resource.docker(&["up", "-d", "--no-build", "workspace"])?;
        folder_keys(&resource, grant, true)?;
        resource.docker(&["up", "-d", "--build", &name])?;
        let key = resource.docker(&["exec", "-T", "workspace", "cat", "/keys/host.pub"])?;
        let mut transport = Err("Ключ соединения ещё не готов".to_string());
        for _ in 0..30 {
            transport = resource.docker(&["exec", "-T", &name, "cat", "/link/id.pub"]);
            if transport.is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        (key, transport?)
    } else {
        let name = unit(grant, &resource);
        let dir = format!("/link-{}", grant.id);
        let script = automatic::link_script(grant, "127.0.0.1:22")?.replace("/link", &dir);
        guest(&resource, &["install", "-d", "-m", "700", &dir], None)
            .map_err(|e| format!("Проверьте, что исходная Ubuntu запущена: {e}"))?;
        write_guest(&resource, &format!("{dir}/relay.sh"), &script)?;
        let contents=format!("[Unit]\nAfter=network-online.target\nWants=network-online.target\n[Service]\nExecStart=/bin/sh {dir}/relay.sh\nRestart=always\nRestartSec=2\n[Install]\nWantedBy=multi-user.target\n");
        write_guest(&resource, &format!("/etc/systemd/system/{name}"), &contents)?;
        guest(&resource, &["systemctl", "daemon-reload"], None)?;
        guest_key(&resource, grant, true)?;
        guest(&resource, &["systemctl", "enable", "--now", &name], None)?;
        let host = guest(
            &resource,
            &["cat", "/etc/ssh/ssh_host_ed25519_key.pub"],
            None,
        )?;
        let transport=guest(&resource,&["sh","-ec","for i in 1 2 3 4 5; do test ! -s \"$1/id.pub\" || exec cat \"$1/id.pub\"; sleep 1; done; exit 1","sh",&dir],None)?;
        (host, transport)
    };
    let local_label = label(&resource, &mode);
    let name = Path::new(&local_label)
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or(&local_label);
    automatic::finish(grant, name, &host, &transport)?;
    Ok(json!({"active":true,"automatic":mode}))
}

fn guest_key(resource: &Kit, grant: &Kit, enable: bool) -> Result<()> {
    let op = if enable { "add" } else { "remove" };
    guest(
        resource,
        &[
            "-u",
            "agent",
            "sh",
            "-ec",
            r#"umask 077
cd /home/agent/.ssh
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
awk -v k="$1" '$0 != k' authorized_keys > "$tmp"
if [ "$2" = add ]; then printf '%s\n' "$1" >> "$tmp"; fi
cat "$tmp" > authorized_keys"#,
            "sh",
            grant.public.trim(),
            op,
        ],
        None,
    )?;
    Ok(())
}

pub(super) fn managed(grant: &Kit, change: Option<bool>) -> Result<Option<Value>> {
    let linked = owner(grant)?;
    if linked.is_none() && !grant.root.join("shared").exists() {
        return Ok(None);
    }
    let resource = linked.as_ref().unwrap_or(grant);
    let _lock = resource.lock()?;
    let mode = automatic::data(resource)?["mode"].clone();
    let mut connecting = false;
    let active = if mode == "vm" {
        let name = unit(grant, resource);
        if let Some(enable) = change {
            if enable {
                automatic::mp(
                    &automatic::multipass(false)?,
                    &["start", &resource.id],
                    None,
                )?;
            }
            guest_key(resource, grant, enable)?;
            guest(
                resource,
                &[
                    "systemctl",
                    if enable { "enable" } else { "disable" },
                    "--now",
                    &name,
                ],
                None,
            )?;
        }
        let enabled = guest(resource, &["systemctl", "is-enabled", &name], None).is_ok();
        connecting = enabled && guest(resource, &["systemctl", "is-active", &name], None).is_err();
        enabled
    } else {
        let name = relay(grant, resource);
        if let Some(enable) = change {
            if enable {
                resource.docker(&["up", "-d", "--no-build", "workspace"])?;
            }
            if !enable {
                resource.docker(&["stop", &name])?;
            }
            folder_keys(resource, grant, enable)?;
            if enable {
                resource.docker(&["up", "-d", "--no-build", &name])?;
            }
        }
        resource
            .docker(&["ps", "--status", "running", "--services"])?
            .lines()
            .any(|n| n == name)
    };
    Ok(Some(
        json!({"active":active,"automatic":mode,"shared":true,"connecting":connecting,"settings":{"folder":label(resource,mode.as_str().unwrap_or(""))}}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires an isolated LOCALAPPDATA, Docker Desktop or Multipass"]
    fn shared_resource_lifecycle() {
        let sandbox = PathBuf::from(
            std::env::var_os("ASTRALOPS_SHARE_TEST_DIR").expect("set a fresh test directory"),
        );
        assert_eq!(
            std::env::var_os("LOCALAPPDATA").unwrap(),
            sandbox.as_os_str()
        );
        let mode = std::env::var("ASTRALOPS_SHARE_TEST_MODE").unwrap();
        assert!(matches!(mode.as_str(), "folder" | "vm"));
        set_portal(&tauri::Url::parse("https://127.0.0.1:9443").unwrap());
        let kit = |port: u16| {
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let id = format!("pc-{nonce:024x}");
            let dir = kit_dir(&id).unwrap();
            fs::create_dir_all(&dir).unwrap();
            let login = dir.join("testkey");
            assert!(Command::new("ssh-keygen")
                .args(["-q", "-t", "ed25519", "-N", "", "-C", &id, "-f"])
                .arg(&login)
                .status()
                .unwrap()
                .success());
            let public = fs::read_to_string(login.with_extension("pub")).unwrap();
            fs::write(dir.join("project-id"), &id).unwrap();
            fs::write(dir.join("authorized_keys"), &public).unwrap();
            automatic::save_config(
                &dir,
                &mode,
                &port.to_string(),
                &public
                    .split_whitespace()
                    .take(2)
                    .collect::<Vec<_>>()
                    .join(" "),
            )
            .unwrap();
            Kit::from_dir(dir).unwrap()
        };
        let resource = kit(26000);
        let grant = kit(26001);
        let folder = sandbox.join("test-project");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("sample.txt"), "shared folder fixture").unwrap();
        let check = std::panic::catch_unwind(|| {
            if mode == "folder" {
                start(
                    &resource,
                    folder.to_string_lossy().to_string(),
                    Ipv4Addr::LOCALHOST,
                    2222,
                    1,
                    512,
                )
                .unwrap();
            } else {
                automatic::vm(&resource).unwrap();
            }
            assert!(choices(&grant)
                .unwrap()
                .iter()
                .any(|r| r["id"] == resource.id));
            attach(&grant, &resource.id).unwrap();
            let receipt = |k: &Kit| -> Value {
                serde_json::from_slice(&fs::read(k.download.join("connection.json")).unwrap())
                    .unwrap()
            };
            assert_eq!(receipt(&resource)["hostKey"], receipt(&grant)["hostKey"]);
            assert_ne!(
                receipt(&resource)["transportKey"],
                receipt(&grant)["transportKey"]
            );
            if mode == "vm" {
                // Both loopback listener ports must reach the same guest sshd.
                let host = receipt(&resource)["hostKey"]
                    .as_str()
                    .unwrap()
                    .split_whitespace()
                    .take(2)
                    .collect::<Vec<_>>()
                    .join(" ");
                let keys = format!(
                    "{}\n{}\n",
                    receipt(&resource)["transportKey"].as_str().unwrap(),
                    receipt(&grant)["transportKey"].as_str().unwrap()
                );
                guest(
                    &resource,
                    &["useradd", "-m", "-s", "/bin/sh", "astralops-link"],
                    None,
                )
                .unwrap();
                for k in [&resource, &grant] {
                    let script = if k.id == resource.id {
                        "/usr/local/lib/astralops-link".to_owned()
                    } else {
                        format!("/link-{}/relay.sh", k.id)
                    };
                    let old = automatic::data(k).unwrap()["pin"]
                        .as_str()
                        .unwrap()
                        .to_owned();
                    let text = guest(&resource, &["cat", &script], None)
                        .unwrap()
                        .replace(&old, &host);
                    write_guest(&resource, &script, &text).unwrap();
                }
                write_guest(&resource, "/etc/ssh/astralops-test-keys", &keys).unwrap();
                guest(
                    &resource,
                    &["chmod", "644", "/etc/ssh/astralops-test-keys"],
                    None,
                )
                .unwrap();
                guest(
                    &resource,
                    &[
                        "/usr/sbin/sshd",
                        "-p",
                        "9444",
                        "-o",
                        "ListenAddress=127.0.0.1",
                        "-o",
                        "PidFile=/run/astral-test.pid",
                        "-o",
                        "AuthorizedKeysFile=/etc/ssh/astralops-test-keys",
                        "-o",
                        "AllowUsers=astralops-link",
                        "-o",
                        "UsePAM=yes",
                    ],
                    None,
                )
                .unwrap();
                guest(
                    &resource,
                    &[
                        "systemctl",
                        "restart",
                        &unit(&resource, &resource),
                        &unit(&grant, &resource),
                    ],
                    None,
                )
                .unwrap();
                guest(&resource,&["bash","-ec",r#"for port in 26000 26001; do ok=; for i in {1..15}; do if (read -t 2 -r line < /dev/tcp/127.0.0.1/$port && [[ $line == SSH-2.0-* ]]) 2>/dev/null; then ok=yes; break; fi; sleep 1; done; test "$ok" = yes; done"#],None).unwrap();
            }
            for (off, on) in [(&resource, &grant), (&grant, &resource)] {
                assert_eq!(managed(off, Some(false)).unwrap().unwrap()["active"], false);
                assert_eq!(managed(on, None).unwrap().unwrap()["active"], true);
                assert_eq!(managed(off, Some(true)).unwrap().unwrap()["active"], true);
            }
            if mode == "folder" {
                assert_eq!(
                    resource
                        .docker(&["exec", "-T", "workspace", "cat", "/workspace/sample.txt"])
                        .unwrap(),
                    "shared folder fixture"
                );
                assert_eq!(
                    resource
                        .docker(&["ps", "-q", "workspace"])
                        .unwrap()
                        .lines()
                        .count(),
                    1
                );
            }
        });
        if mode == "vm" {
            automatic::mp(
                &automatic::multipass(false).unwrap(),
                &["delete", "--purge", &resource.id],
                None,
            )
            .unwrap();
        } else {
            resource.docker(&["down", "-v", "--rmi", "local"]).unwrap();
        }
        if let Err(failure) = check {
            std::panic::resume_unwind(failure);
        }
    }
}

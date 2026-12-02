use super::*;
use std::io::Write;
use std::process::Stdio;

fn command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd
}

pub(super) fn multipass(install: bool) -> Result<PathBuf> {
    let exe = PathBuf::from(std::env::var_os("ProgramFiles").ok_or("Недоступен Program Files")?)
        .join("Multipass/bin/multipass.exe");
    if !exe.exists() && install {
        let result = command("winget.exe")
            .args([
                "install",
                "--id",
                "Canonical.Multipass",
                "--exact",
                "--source",
                "winget",
                "--silent",
                "--accept-source-agreements",
                "--accept-package-agreements",
                "--disable-interactivity",
            ])
            .status()
            .map_err(err)?;
        if !result.success() && !exe.exists() {
            return Err("Windows не завершила установку Multipass. Проверьте разрешение на установку и Hyper-V.".into());
        }
    }
    if !exe.exists() {
        return Err("Multipass недоступен".into());
    }
    Ok(exe)
}

pub(super) fn mp(exe: &Path, args: &[&str], input: Option<&str>) -> Result<String> {
    let mut cmd = command(exe);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if input.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd.spawn().map_err(err)?;
    if let Some(data) = input {
        child
            .stdin
            .take()
            .ok_or("stdin")?
            .write_all(data.as_bytes())
            .map_err(err)?;
    }
    let out = child.wait_with_output().map_err(err)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr)
            .chars()
            .rev()
            .take(900)
            .collect::<String>()
            .chars()
            .rev()
            .collect());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub(super) fn data(kit: &Kit) -> Result<Value> {
    serde_json::from_slice(&fs::read(kit.download.join("automatic.json")).map_err(err)?)
        .map_err(err)
}

pub(super) fn save_config(dir: &Path, mode: &str, port: &str, pin: &str) -> Result<()> {
    let p = port.parse::<u16>().map_err(err)?;
    let fields: Vec<_> = pin.split_whitespace().collect();
    if !(26000..30000).contains(&p)
        || !matches!(mode, "folder" | "vm")
        || fields.len() != 2
        || fields[0] != "ssh-ed25519"
        || fields[1].len() != 68
        || !fields[1]
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c))
    {
        return Err("Некорректные параметры окружения".into());
    }
    write_json(
        &dir.join("automatic.json"),
        &json!({"mode":mode,"port":p,"pin":pin}),
    )
}

// The destination is fixed by the resource implementation. No host paths or shell input come from the relay.
pub(super) fn link_script(kit: &Kit, target: &str) -> Result<String> {
    let cfg = data(kit)?;
    let url = tauri::Url::parse(portal().ok_or("Сборка не привязана к VPS")?).map_err(err)?;
    let host = url.host_str().ok_or("Не указан VPS")?;
    let port = cfg["port"].as_u64().ok_or("Не указан порт")?;
    let pin = cfg["pin"].as_str().ok_or("Нет ключа VPS")?;
    Ok(format!(
        r#"set -eu
umask 077
cd /link
test -s id || ssh-keygen -q -t ed25519 -N '' -f id
printf '%s\n' '[{host}]:9444 {pin}' > known_hosts
exec ssh -F /dev/null -NT -i /link/id -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=8 -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/link/known_hosts -p 9444 -R 127.0.0.1:{port}:{target} astralops-link@{host}"#
    ))
}

pub(super) fn folder_gateway(kit: &Kit, compose: &mut Value) -> Result<()> {
    let script = link_script(kit, "workspace:2222")?;
    compose["services"]["gateway"] = json!({"build":"./image","read_only":true,"cap_drop":["ALL"],
        "security_opt":["no-new-privileges:true"],"restart":"unless-stopped","pids_limit":32,
        "volumes":["link:/link"],"networks":["workspace","default"],
        "entrypoint":["/bin/sh","-c","while :; do /bin/sh -c \"$1\"; sleep 2; done","gateway",script]});
    compose["services"]["workspace"]["restart"] = json!("unless-stopped");
    compose["volumes"]["link"] = json!({});
    Ok(())
}

pub(super) fn finish(kit: &Kit, name: &str, host_key: &str, transport: &str) -> Result<()> {
    write_json(
        &kit.download.join("connection.json"),
        &json!({"device":kit.id,"name":name,
        "hostKey":host_key,"transportKey":transport}),
    )
}

pub(super) fn vm(kit: &Kit) -> Result<Value> {
    let _guard = kit.lock()?;
    let exe = multipass(true)?;
    let script = link_script(kit, "127.0.0.1:22")?;
    let unit="[Unit]\nAfter=network-online.target\nWants=network-online.target\n[Service]\nExecStart=/bin/sh /usr/local/lib/astralops-link\nRestart=always\nRestartSec=2\n[Install]\nWantedBy=multi-user.target\n";
    let config = json!({"users":["default",{"name":"agent","shell":"/bin/bash","lock_passwd":true,"ssh_authorized_keys":[kit.public.trim()]}],
        "write_files":[{"path":"/usr/local/lib/astralops-link","permissions":"0700","content":script},
        {"path":"/etc/systemd/system/astralops-link.service","content":unit}],
        "runcmd":[["install","-d","-m","700","/link"],["install","-d","-o","agent","-g","agent","/workspace"],
        ["systemctl","daemon-reload"],["systemctl","enable","--now","astralops-link.service"]]});
    let cloud = format!(
        "#cloud-config\n{}",
        serde_json::to_string(&config).map_err(err)?
    );
    let sizes = data(kit)?;
    let sizes = &sizes["resources"];
    let cpu = sizes[0].as_u64().unwrap_or(2).to_string();
    let ram = format!("{}G", sizes[1].as_u64().unwrap_or(2));
    let disk = format!("{}G", sizes[2].as_u64().unwrap_or(8));
    let list = mp(&exe, &["list", "--format", "json"], None)?;
    let list: Value = serde_json::from_str(&list).map_err(err)?;
    let exists = list["list"]
        .as_array()
        .ok_or("Нет списка виртуальных машин")?
        .iter()
        .any(|v| v["name"] == kit.id);
    if exists {
        mp(&exe, &["start", &kit.id], None)?;
    } else {
        mp(
            &exe,
            &[
                "launch",
                "24.04",
                "--name",
                &kit.id,
                "--cpus",
                &cpu,
                "--memory",
                &ram,
                "--disk",
                &disk,
                "--timeout",
                "900",
                "--cloud-init",
                "-",
            ],
            Some(&cloud),
        )?;
    }
    let key = mp(
        &exe,
        &[
            "exec",
            &kit.id,
            "--",
            "cat",
            "/etc/ssh/ssh_host_ed25519_key.pub",
        ],
        None,
    )?;
    let transport = mp(
        &exe,
        &["exec", &kit.id, "--", "sudo", "cat", "/link/id.pub"],
        None,
    )?;
    finish(kit, "Ubuntu", &key, &transport)?;
    Ok(json!({"active":true,"id":kit.id,"automatic":"vm"}))
}

pub(super) fn vm_status(kit: &Kit) -> Result<Value> {
    let exe = multipass(false)?;
    let list: Value =
        serde_json::from_str(&mp(&exe, &["list", "--format", "json"], None)?).map_err(err)?;
    let active = list["list"].as_array().is_some_and(|v| {
        v.iter()
            .any(|x| x["name"] == kit.id && x["state"] == "Running")
    });
    Ok(json!({"active":active,"id":kit.id,"automatic":"vm"}))
}
pub(super) fn stop_vm(kit: &Kit) -> Result<Value> {
    let exe = multipass(false)?;
    mp(&exe, &["stop", &kit.id], None)?;
    vm_status(kit)
}

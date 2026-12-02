mod automatic;
mod changes;
mod shared;
use serde_json::{json, Value};
use std::fs;
use std::net::Ipv4Addr;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Manager;

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

static PORTAL: std::sync::OnceLock<String> = std::sync::OnceLock::new();
pub fn set_portal(url: &tauri::Url) {
    let _ = PORTAL.set(url.origin().ascii_serialization());
}
fn portal() -> Option<&'static str> {
    PORTAL
        .get()
        .map(String::as_str)
        .or(option_env!("ASTRALOPS_DESKTOP_URL"))
}

struct Kit {
    id: String,
    public: String,
    root: PathBuf,
    download: PathBuf,
}

impl Kit {
    fn load() -> Result<Self> {
        let exe = std::env::current_exe().map_err(err)?;
        let download = exe
            .parent()
            .ok_or("Каталог приложения недоступен")?
            .to_owned();
        Self::from_dir(download)
    }
    fn from_dir(download: PathBuf) -> Result<Self> {
        let id = fs::read_to_string(download.join("project-id"))
            .map_err(|_| "Распакуйте ZIP целиком и откройте приложение из его папки.")?
            .trim()
            .to_owned();
        let public = fs::read_to_string(download.join("authorized_keys")).map_err(err)?;
        let parts: Vec<_> = public.split_whitespace().collect();
        if id.len() != 27
            || !id.starts_with("pc-")
            || !id[3..].bytes().all(|c| c.is_ascii_hexdigit())
            || parts.len() != 3
            || parts[0] != "ssh-ed25519"
            || parts[1].len() != 68
            || !parts[1]
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c))
            || parts[2] != id
        {
            return Err("Повреждён комплект подключения".into());
        }
        let root =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA недоступен")?)
                .join("AstralOps")
                .join("Shares")
                .join(&id);
        Ok(Self {
            id,
            public,
            root,
            download,
        })
    }
    fn docker(&self, args: &[&str]) -> Result<String> {
        let mut cmd = Command::new("docker");
        #[cfg(windows)]
        cmd.creation_flags(0x08000000)
            .args(["--host", "npipe:////./pipe/docker_engine"]);
        let out = cmd
            .current_dir(&self.root)
            .args(["compose", "-p", &self.id, "-f", "compose.json"])
            .args(args)
            .output()
            .map_err(|e| format!("Проверьте Docker Desktop: {e}"))?;
        if !out.status.success() {
            let log = String::from_utf8_lossy(&out.stderr);
            return Err(log
                .chars()
                .rev()
                .take(900)
                .collect::<String>()
                .chars()
                .rev()
                .collect());
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }
    fn lock(&self) -> Result<fs::File> {
        fs::create_dir_all(&self.root).map_err(err)?;
        let file = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(self.root.join("operation.lock"))
            .map_err(err)?;
        file.try_lock()
            .map_err(|_| "Другая операция с этой папкой ещё выполняется")?;
        Ok(file)
    }
    fn status(&self) -> Result<Value> {
        if let Some(state) = shared::managed(self, None)? {
            return Ok(state);
        }
        if self.download.join("automatic.json").exists() && automatic::data(self)?["mode"] == "vm" {
            return automatic::vm_status(self);
        }
        if !self.root.join("compose.json").exists() {
            return Ok(json!({"active":false,"id":self.id,"suggestedAddress":suggested_address()}));
        }
        let up = self.docker(&["ps", "--status", "running", "--services"])?;
        let owner: Value =
            serde_json::from_slice(&fs::read(self.root.join("owner.json")).map_err(err)?)
                .map_err(err)?;
        let active = up.lines().any(|s| s == "workspace") && up.lines().any(|s| s == "gateway");
        Ok(
            json!({"active":active,"id":self.id,"settings":owner,"automatic":if self.download.join("automatic.json").exists(){Some("folder")}else{None}}),
        )
    }
}

fn suggested_address() -> Option<String> {
    // Ask the OS which IPv4 interface it would use; connect sends no datagram.
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    let host = portal()
        .and_then(|s| tauri::Url::parse(s).ok())
        .and_then(|url| url.host_str().map(str::to_owned))?;
    socket.connect((host.as_str(), 9443)).ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}
fn valid_id(id: &str) -> bool {
    id.len() == 27 && id.starts_with("pc-") && id[3..].bytes().all(|c| c.is_ascii_hexdigit())
}
fn kit_dir(id: &str) -> Result<PathBuf> {
    if !valid_id(id) {
        return Err("Некорректный идентификатор".into());
    }
    Ok(
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA")?)
            .join("AstralOps")
            .join("Kits")
            .join(id),
    )
}
fn window_kit(win: &tauri::WebviewWindow) -> Result<Kit> {
    if let Some(id) = win.label().strip_prefix("share-") {
        Kit::from_dir(kit_dir(id)?)
    } else {
        Kit::load()
    }
}
pub fn open_owner(
    app: &tauri::AppHandle,
    id: &str,
    appearance: Option<&str>,
    key: Option<&str>,
    auto: Option<(&str, &str, &str)>,
) -> Result<()> {
    let dir = kit_dir(id)?;
    let origin = portal().ok_or("Нет адреса VPS")?;
    let binding = dir.join("origin");
    if dir.exists() {
        let saved = fs::read_to_string(&binding)
            .or_else(|_| {
                let base = dir
                    .parent()
                    .and_then(Path::parent)
                    .ok_or(std::io::ErrorKind::NotFound)?;
                fs::read_to_string(base.join("portal-origin.txt"))
            })
            .map_err(|_| "Не удалось подтвердить VPS этого проекта")?;
        if saved.trim() != origin {
            return Err("Проект принадлежит другому VPS".into());
        }
    }
    if let Some(public) = key {
        let parts: Vec<_> = public.split_whitespace().collect();
        if parts.len() != 3
            || parts[0] != "ssh-ed25519"
            || parts[1].len() != 68
            || !parts[1]
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c))
            || parts[2] != id
        {
            return Err("Некорректный публичный ключ".into());
        }
        fs::create_dir_all(&dir).map_err(err)?;
        if let Ok(existing) = fs::read_to_string(dir.join("authorized_keys")) {
            if existing.trim() != public.trim() {
                return Err("Ключ этого подключения изменился".into());
            }
        }
        fs::write(&binding, origin).map_err(err)?;
        fs::write(dir.join("project-id"), id).map_err(err)?;
        fs::write(dir.join("authorized_keys"), public).map_err(err)?;
    }
    if let Some((mode, port, pin)) = auto {
        automatic::save_config(&dir, mode, port, pin)?;
    }
    Kit::from_dir(dir)?;
    let label = format!("share-{id}");
    let appearance = appearance.filter(|v| matches!(*v, "light" | "dark" | "system"));
    if let Some(w) = app.get_webview_window(&label) {
        if let Some(mode) = appearance {
            w.eval(format!("window.dispatchEvent(new CustomEvent('astralops:appearance',{{detail:{}}}))", serde_json::json!(mode))).map_err(err)?;
        }
        w.show().map_err(err)?;
        return w.set_focus().map_err(err);
    }
    let window =
        tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("share.html".into()))
            .initialization_script(format!(
                "window.astralopsIntegrated=true;window.astralopsInitialAppearance={};window.astralopsCreate={};",
                serde_json::json!(appearance),
                serde_json::json!(auto.map(|(mode, _, _)| mode))
            ))
            .title(format!("AstralOps · Ресурс этого ПК для {origin}"))
            .inner_size(680., 720.)
            .build()
            .map_err(err)?;
    {
        let app = app.clone();
        let label = window.label().to_owned();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                changes::closed(&app, &label)
            }
        });
    }
    if auto.is_some() {
        let app = app.clone();
        let id = id.to_owned();
        window.on_window_event(move|event|{if matches!(event,tauri::WindowEvent::Destroyed){
            if let Some(main)=app.get_webview_window("main"){let _=main.eval(format!("window.dispatchEvent(new CustomEvent('astralops:create-cancelled',{{detail:{}}}))",json!(id)));}
        }});
    }
    Ok(())
}
fn local(win: &tauri::WebviewWindow) -> Result<()> {
    let url = win.url().map_err(err)?;
    if (win.label() == "share" || win.label().strip_prefix("share-").is_some_and(valid_id))
        && (url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
        && url.path() == "/share.html"
    {
        Ok(())
    } else {
        Err("Доступно только из локального окна".into())
    }
}

#[tauri::command]
async fn inspect(win: tauri::WebviewWindow) -> Result<Value> {
    local(&win)?;
    tauri::async_runtime::spawn_blocking(move || window_kit(&win)?.status())
        .await
        .map_err(err)?
}
#[tauri::command]
async fn pick_folder(win: tauri::WebviewWindow) -> Result<Option<String>> {
    local(&win)?;
    Ok(rfd::AsyncFileDialog::new()
        .set_title("Предоставить папку проекта")
        .pick_folder()
        .await
        .map(|p| p.path().to_string_lossy().to_string()))
}
fn write_json(path: &Path, value: &Value) -> Result<()> {
    fs::write(path, serde_json::to_vec_pretty(value).map_err(err)?).map_err(err)
}

fn start(
    kit: &Kit,
    folder: String,
    address: Ipv4Addr,
    port: u16,
    cpu: u16,
    ram: u32,
) -> Result<Value> {
    if port == 0
        || address.is_unspecified()
        || address.is_multicast()
        || !(1..=128).contains(&cpu)
        || !(128..=262144).contains(&ram)
    {
        return Err("Проверьте адрес, порт и лимиты CPU и памяти".into());
    }
    let _guard = kit.lock()?;
    let dir = fs::canonicalize(&folder).map_err(err)?;
    if !dir.is_dir()
        || dir.parent().is_none()
        || fs::canonicalize(&kit.root).map_err(err)?.starts_with(&dir)
        || fs::canonicalize(&kit.download)
            .map_err(err)?
            .starts_with(&dir)
    {
        return Err("Выберите отдельную рабочую папку. Корень диска и папка приложения недоступны для передачи.".into());
    }
    let canonical = dir.to_string_lossy();
    let source = canonical.strip_prefix(r"\\?\").unwrap_or(&canonical);
    if !Path::new(source).is_absolute() {
        return Err("Выберите папку на локальном диске".into());
    }
    if kit.root.join("compose.json").exists()
        && !kit
            .docker(&["ps", "--status", "running", "--services"])?
            .is_empty()
    {
        return Err("Сначала отключите прежнее подключение".into());
    }
    // Only the embedded first-party build context is given to Docker.
    let build = kit.root.join("image");
    fs::create_dir_all(&build).map_err(err)?;
    fs::write(
        build.join("Dockerfile"),
        include_bytes!("../../../../deploy/ssh-workspace/Dockerfile"),
    )
    .map_err(err)?;
    fs::write(
        build.join("sshd_config"),
        include_bytes!("../../../../deploy/ssh-workspace/sshd_config"),
    )
    .map_err(err)?;
    fs::write(
        build.join(".dockerignore"),
        "*\n!Dockerfile\n!sshd_config\n",
    )
    .map_err(err)?;
    fs::write(kit.root.join("authorized_keys"), &kit.public).map_err(err)?;
    let mut config = json!({
       "services":{"workspace":{"build":"./image","read_only":true,"security_opt":["no-new-privileges:true"],"pids_limit":256,"cpus":cpu,"mem_limit":format!("{ram}m"),
           "tmpfs":["/tmp:mode=1777","/run/sshd:mode=0755"],"networks":["workspace"],
           "volumes":[{"type":"bind","source":source.replace('$',"$$"),"target":"/workspace","bind":{"create_host_path":false}},
            "home:/home/agent","hostkeys:/keys",{"type":"bind","source":"./authorized_keys","target":"/etc/astralops/authorized_keys","read_only":true}]},
          "gateway":{"image":"alpine/socat@sha256:c95c67c1b4860a195bb2ea1351cb8388e1ec1bf4636633ccac7e0d19661ed5fe","read_only":true,"user":"65534:65534","cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],
            "command":["TCP-LISTEN:2222,reuseaddr,fork","TCP:workspace:2222"],"ports":[format!("{address}:{port}:2222")],"networks":["default","workspace"]}},
        "networks":{"workspace":{"internal":true}},"volumes":{"home":{},"hostkeys":{}}
    });
    let automatic_folder = kit.download.join("automatic.json").exists();
    if automatic_folder {
        automatic::folder_gateway(kit, &mut config)?;
    }
    write_json(&kit.root.join("compose.json"), &config)?;
    let mut settings =
        json!({"folder":folder,"address":address.to_string(),"port":port,"cpu":cpu,"ram":ram});
    write_json(&kit.root.join("owner.json"), &settings)?;
    let provision = (|| -> Result<()> {
        kit.docker(&["up", "-d", "--build"])?;
        let mut key = String::new();
        for _ in 0..30 {
            if let Ok(value) = kit.docker(&["exec", "-T", "workspace", "cat", "/keys/host.pub"]) {
                key = value;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
        if !key.starts_with("ssh-ed25519 ") {
            return Err("Не удалось получить ключ запущенного контейнера".into());
        }
        let connection = json!({"device":kit.id,"endpoint":format!("agent@{address}"),"port":port.to_string(),"hostKey":key});
        if automatic_folder {
            let transport = kit.docker(&["exec", "-T", "gateway", "cat", "/link/id.pub"])?;
            let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("Папка");
            automatic::finish(kit, name, &key, &transport)?;
        } else {
            write_json(&kit.download.join("connection.json"), &connection)?;
        }
        settings["hostKey"] = json!(key);
        write_json(&kit.root.join("owner.json"), &settings)
    })();
    if let Err(failure) = provision {
        let _ = kit.docker(&["down"]);
        return Err(failure);
    }
    kit.status()
}
#[tauri::command]
async fn offer(
    win: tauri::WebviewWindow,
    folder: String,
    address: String,
    port: u16,
    cpu: u16,
    ram: u32,
) -> Result<Value> {
    local(&win)?;
    let ip = address.parse().map_err(|_| "Введите IPv4-адрес этого ПК")?;
    tauri::async_runtime::spawn_blocking(move || {
        start(&window_kit(&win)?, folder, ip, port, cpu, ram)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn existing_resources(win: tauri::WebviewWindow) -> Result<Vec<Value>> {
    local(&win)?;
    shared::choices(&window_kit(&win)?)
}
#[tauri::command]
async fn share_existing(win: tauri::WebviewWindow, id: String) -> Result<Value> {
    local(&win)?;
    tauri::async_runtime::spawn_blocking(move || shared::attach(&window_kit(&win)?, &id))
        .await
        .map_err(err)?
}
#[tauri::command]
async fn create_selected(win: tauri::WebviewWindow, resources: Option<[u16; 3]>) -> Result<Value> {
    local(&win)?;
    let kit = window_kit(&win)?;
    if kit.download.join("resource-id").exists() {
        return Err(
            "Для этого подключения уже выбрано окружение. Повторите его подключение.".into(),
        );
    }
    let mode = automatic::data(&kit)?;
    if mode["mode"] == "vm" {
        let [cpu, ram, disk] = resources.unwrap_or([2, 2, 8]);
        if !(1..=32).contains(&cpu) || !(1..=128).contains(&ram) || !(8..=1024).contains(&disk) {
            return Err("Проверьте объём ресурсов виртуальной машины".into());
        }
        let mut cfg = mode;
        cfg["resources"] = json!([cpu, ram, disk]);
        write_json(&kit.download.join("automatic.json"), &cfg)?;
        return tauri::async_runtime::spawn_blocking(move || automatic::vm(&kit))
            .await
            .map_err(err)?;
    }
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("Выберите папку проекта")
        .pick_folder()
        .await
    else {
        return Ok(json!({"cancelled":true}));
    };
    let path = folder.path().to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        start(&kit, path, Ipv4Addr::LOCALHOST, 2222, 1, 512)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn restart_managed(win: tauri::WebviewWindow) -> Result<Value> {
    local(&win)?;
    tauri::async_runtime::spawn_blocking(move || {
        let kit = window_kit(&win)?;
        if let Some(state) = shared::managed(&kit, Some(true))? {
            return Ok(state);
        }
        let mode = automatic::data(&kit)?;
        if mode["mode"] == "vm" {
            return automatic::vm(&kit);
        }
        let _guard = kit.lock()?;
        if kit.root.join("shared").exists() {
            drop(_guard);
            return shared::managed(&kit, Some(true))?.ok_or("Ресурс недоступен".into());
        }
        kit.docker(&["up", "-d", "--no-build", "workspace", "gateway"])?;
        kit.status()
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn cancel_create(win: tauri::WebviewWindow) -> Result<()> {
    local(&win)?;
    if let Some(main) = win.app_handle().get_webview_window("main") {
        main.eval("window.dispatchEvent(new Event('astralops:create-cancelled'))")
            .map_err(err)?;
    }
    win.close().map_err(err)
}
#[tauri::command]
async fn return_connection(win: tauri::WebviewWindow) -> Result<()> {
    local(&win)?;
    let Some(id) = win.label().strip_prefix("share-") else {
        return Ok(());
    };
    let kit = window_kit(&win)?;
    let value: Value =
        serde_json::from_slice(&fs::read(kit.download.join("connection.json")).map_err(err)?)
            .map_err(err)?;
    if value["device"] != id {
        return Err("Некорректный проект".into());
    }
    let main = win
        .app_handle()
        .get_webview_window("main")
        .ok_or("Окно проектов закрыто")?;
    let origin = portal()
        .and_then(|s| tauri::Url::parse(s).ok())
        .ok_or("Нет адреса VPS")?
        .origin()
        .ascii_serialization();
    let data = json!({"connection":value,"deviceName":std::env::var("COMPUTERNAME").unwrap_or_else(|_|"Мой ПК".into())});
    main.eval(format!("if(location.origin==={origin:?}&&location.pathname==='/ui/vps.html')window.dispatchEvent(new CustomEvent('astralops:folder-ready',{{detail:{data}}}))")).map_err(err)?;
    main.set_focus().map_err(err)?;
    win.close().map_err(err)
}
#[tauri::command]
async fn revoke(win: tauri::WebviewWindow) -> Result<Value> {
    local(&win)?;
    tauri::async_runtime::spawn_blocking(move || {
        let kit = window_kit(&win)?;
        if let Some(state) = shared::managed(&kit, Some(false))? {
            return Ok(state);
        }
        let _guard = kit.lock()?;
        if kit.root.join("shared").exists() {
            drop(_guard);
            return shared::managed(&kit, Some(false))?.ok_or("Ресурс недоступен".into());
        }
        if kit.download.join("automatic.json").exists() && automatic::data(&kit)?["mode"] == "vm" {
            return automatic::stop_vm(&kit);
        }
        kit.docker(&["down"])?;
        kit.status()
    })
    .await
    .map_err(err)?
}
pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .manage(changes::Monitors::default())
        .invoke_handler(tauri::generate_handler![
            changes::project_changes,
            inspect,
            pick_folder,
            offer,
            revoke,
            return_connection,
            existing_resources,
            share_existing,
            create_selected,
            restart_managed,
            cancel_create
        ])
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "runs the full owner Docker build and local file mount"]
    fn folder_lifecycle() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let id = format!("pc-{nonce:024x}");
        let tmp = std::env::temp_dir().join(&id);
        let download = tmp.join("kit");
        let shared = tmp.join("project");
        fs::create_dir_all(&download).unwrap();
        fs::create_dir(&shared).unwrap();
        fs::write(shared.join("check.txt"), "owner fixture").unwrap();
        let keys = Command::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-C", &id, "-f"])
            .arg(download.join("testkey"))
            .status()
            .unwrap();
        assert!(keys.success());
        let kit = Kit {
            id,
            public: fs::read_to_string(download.join("testkey.pub")).unwrap(),
            root: tmp.join("state"),
            download,
        };
        let result = start(
            &kit,
            shared.to_string_lossy().to_string(),
            Ipv4Addr::LOCALHOST,
            39229,
            1,
            256,
        );
        let check = kit.docker(&[
            "exec",
            "-T",
            "-u",
            "1000:1000",
            "workspace",
            "cat",
            "/workspace/check.txt",
        ]);
        let cleanup = kit.docker(&["down", "-v", "--rmi", "local"]);
        assert_eq!(result.unwrap()["active"], true);
        assert_eq!(check.unwrap(), "owner fixture");
        cleanup.unwrap();
        assert_eq!(kit.status().unwrap()["active"], false);
        fs::remove_dir_all(tmp).unwrap();
    }
}

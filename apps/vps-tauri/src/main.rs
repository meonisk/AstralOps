#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::webview::PageLoadEvent;
use tauri::{Manager, WebviewWindowBuilder};

#[cfg(windows)]
fn fill_login(win: tauri::WebviewWindow, origin: String) {
    use std::os::windows::process::CommandExt;
    std::thread::spawn(move || {
        let Some(dir) = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from) else {
            return;
        };
        let base = dir.join("AstralOps");
        let profile = tauri::Url::parse(&origin).ok().and_then(|u| {
            let ip = u.host_str()?.parse::<std::net::Ipv4Addr>().ok()?;
            (origin == format!("https://{ip}:9443"))
                .then(|| base.join("servers").join(ip.to_string()))
        });
        let secrets = if let Some(path) = profile.filter(|p| p.join("portal.dpapi").is_file()) {
            path
        } else if std::fs::read_to_string(base.join("portal-origin.txt"))
            .ok()
            .as_deref()
            .map(str::trim)
            == Some(origin.as_str())
        {
            base
        } else {
            return;
        };
        let script = r#"$ErrorActionPreference='Stop'
function ReadSecret($n){$p=Join-Path $env:ASTRALOPS_PROFILE ($n+'.dpapi'); if(Test-Path -LiteralPath $p){[net.networkcredential]::new('',(Get-Content -LiteralPath $p|ConvertTo-SecureString)).Password}else{''}}
@{password=(ReadSecret 'portal');setup=(ReadSecret 'portal-setup')} | ConvertTo-Json -Compress"#;
        let Ok(out) = std::process::Command::new("powershell.exe")
            .env_remove("PSModulePath")
            .env("ASTRALOPS_PROFILE", secrets)
            .creation_flags(0x08000000)
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .output()
        else {
            return;
        };
        if !out.status.success() {
            return;
        }
        let Ok(values) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
            return;
        };
        let script = format!(
            r#"(()=>{{if(location.origin!=={origin:?}||location.pathname!=="/login"||window!==top)return;const f=document.querySelector('form[action="/login"]');if(!f)return;const saved={values};for(const n of ["password","setup"]){{const el=f.elements.namedItem(n);if(el&&!el.value&&saved[n])el.value=saved[n]}}if(f.elements.code)f.elements.code.focus();else if(f.elements.setup?.value && f.elements.password.value && !document.querySelector('[role=alert]'))f.requestSubmit()}})()"#
        );
        let _ = win.eval(&script);
    });
}

fn selected_server() -> Result<Option<tauri::Url>, Box<dyn std::error::Error>> {
    if let Some(url) = option_env!("ASTRALOPS_DESKTOP_URL") {
        return Ok(Some(url.parse()?));
    }
    let base = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA")?)
        .join("AstralOps");
    let profile = base.join("selected-server.txt");
    let setup = std::env::current_exe()?.with_file_name("AstralOps-Setup.exe");
    if (!profile.is_file() || std::env::args().any(|a| a == "--setup")) && setup.is_file() {
        if !std::process::Command::new(setup).status()?.success() {
            std::process::exit(0);
        }
    }
    if !profile.is_file() {
        return Ok(None);
    }
    Ok(Some(std::fs::read_to_string(profile)?.trim().parse()?))
}

#[cfg(windows)]
fn start_folder_observer() -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    let Some(base) = std::env::var_os("LOCALAPPDATA") else { return Ok(()) };
    let dir = std::path::PathBuf::from(base).join("AstralOps").join("observer").join(env!("CARGO_PKG_VERSION"));
    std::fs::create_dir_all(&dir)?;
    let script = dir.join("watch-folders.ps1");
    std::fs::write(dir.join("folder-snapshot.pl"), include_bytes!("../../../deploy/portable/folder-snapshot.pl"))?;
    std::fs::write(&script, include_bytes!("../../../deploy/portable/watch-folders.ps1"))?;
    std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-File"])
        .arg(script).creation_flags(0x08000000).spawn()?;
    Ok(())
}

fn main() {
    astralops_folder::configure(tauri::Builder::default())
        .setup(|app|{
            let mut cfg=app.config().app.windows[0].clone();
            let server=selected_server()?;
            if let Some(ref url)=server{
                if url.scheme()!="https" || !url.username().is_empty()||url.password().is_some(){return Err("Expected an HTTPS server".into())}
                #[cfg(windows)]
                if let Err(e) = start_folder_observer() { eprintln!("Folder observer: {e}"); }
                astralops_folder::set_portal(url);
                cfg.title=format!("AstralOps · {}",url.host_str().unwrap_or("VPS"));
                cfg.url=tauri::WebviewUrl::External(url.clone());
            }
            let mut builder=WebviewWindowBuilder::from_config(app,&cfg)?;
            if let Some(server)=server{
                let origin=server.origin().ascii_serialization();
                let allowed=origin.clone();
                let app_handle=app.handle().clone();
                builder=builder.initialization_script(format!("if(location.origin==={origin:?})Object.assign(window,{{astralopsDesktop:true,astralopsQuickCreate:true}});"))
                  .on_navigation(move|url|{
                    if url.origin().ascii_serialization()!=allowed {return false}
                    if url.path()!="/desktop/folder"{return true}
                    let query:std::collections::HashMap<_,_>=url.query_pairs().into_owned().collect();
                    if let Some(id)=query.get("id").cloned(){
                        let app=app_handle.clone();let appearance=query.get("appearance").cloned();let key=query.get("key").cloned();let config=query.get("mode").cloned().zip(query.get("port").cloned()).zip(query.get("pin").cloned());
                        tauri::async_runtime::spawn(async move{
                            if let Err(error)=astralops_folder::open_owner(&app,&id,appearance.as_deref(),key.as_deref(),config.as_ref().map(|((m,p),k)|(m.as_str(),p.as_str(),k.as_str()))){
                                if let Some(w)=app.get_webview_window("main"){let _=w.eval(format!("window.dispatchEvent(new CustomEvent('astralops:folder-error',{{detail:{}}}))",serde_json::json!(error)));}
                            }
                        });
                    }
                    false
                  })
                  .on_page_load(move|win,event|{
                    if event.event()==PageLoadEvent::Finished && event.url().origin().ascii_serialization()==origin && event.url().path()=="/ui/vps.html" {
                        let js=include_str!(concat!(env!("OUT_DIR"), "/fallback.js"));
                        let _=win.eval(format!("{{const expectedOrigin={origin:?};{js}}}"));
                    }
                    #[cfg(windows)]
                    if event.event()==PageLoadEvent::Finished && event.url().origin().ascii_serialization()==origin && event.url().path()=="/login"{
                        fill_login(win,origin.clone());
                    }
                  });
            }
            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!()).expect("AstralOps VPS startup failed");
}

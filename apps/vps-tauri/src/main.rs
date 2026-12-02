#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(server) = option_env!("ASTRALOPS_DESKTOP_URL") {
                let url = tauri::Url::parse(server)?;
                if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some()
                {
                    return Err(
                        "ASTRALOPS_DESKTOP_URL must be an HTTPS address without credentials".into(),
                    );
                }
                app.get_webview_window("main")
                    .ok_or("missing main window")?
                    .navigate(url)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("AstralOps VPS startup failed");
}

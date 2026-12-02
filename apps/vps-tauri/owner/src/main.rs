#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    astralops_folder::configure(tauri::Builder::default())
        .run(tauri::generate_context!())
        .expect("AstralOps folder window failed");
}

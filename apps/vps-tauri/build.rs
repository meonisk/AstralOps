fn main() {
    println!("cargo:rerun-if-env-changed=ASTRALOPS_DESKTOP_URL");
    tauri_build::build()
}

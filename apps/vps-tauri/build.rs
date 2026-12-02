fn main() {
    println!("cargo:rerun-if-env-changed=ASTRALOPS_DESKTOP_URL");
    println!("cargo:rerun-if-changed=bundle-panel.mjs");
    println!("cargo:rerun-if-changed=../desktop/dist");
    let status = std::process::Command::new("node")
        .arg("bundle-panel.mjs")
        .arg(std::env::var_os("OUT_DIR").unwrap())
        .status()
        .expect("Node is required to package the desktop panel");
    assert!(status.success(), "Build the desktop web assets before packaging");
    tauri_build::build()
}

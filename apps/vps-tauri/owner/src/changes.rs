use super::*;
use notify::{
    event::{ModifyKind, RenameMode},
    EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

const LIMIT: usize = 400;
#[derive(Default)]
struct Log {
    entries: VecDeque<Value>,
    truncated: bool,
}
struct Monitor {
    _watcher: RecommendedWatcher,
    log: Arc<Mutex<Log>>,
}
#[derive(Default)]
pub(super) struct Monitors(Mutex<HashMap<String, Monitor>>);

impl Monitor {
    fn new(folder: &Path) -> Result<Self> {
        let root = fs::canonicalize(folder).map_err(err)?;
        let base = root.clone();
        let log = Arc::new(Mutex::new(Log::default()));
        let target = Arc::clone(&log);
        let mut watcher =
            notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
                let Ok(mut log) = target.lock() else { return };
                let Ok(event) = result else {
                    log.truncated = true;
                    return;
                };
                if event.need_rescan() {
                    log.truncated = true;
                }
                let kind = match event.kind {
                    EventKind::Create(_) => "Создан",
                    EventKind::Remove(_) => "Удалён",
                    EventKind::Modify(ModifyKind::Name(RenameMode::From)) => "Прежнее имя",
                    EventKind::Modify(ModifyKind::Name(_)) => "Переименован",
                    EventKind::Modify(_) => "Изменён",
                    _ => return,
                };
                for path in event.paths {
                    let Ok(rel) = path.strip_prefix(&base) else {
                        continue;
                    };
                    if rel.as_os_str().is_empty() {
                        continue;
                    }
                    let time = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64;
                    let entry = json!({"time":time,"kind":kind,"path":rel.to_string_lossy()});
                    if log.entries.len() == LIMIT {
                        log.entries.pop_front();
                        log.truncated = true;
                    }
                    log.entries.push_back(entry);
                }
            })
            .map_err(err)?;
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(err)?;
        Ok(Self {
            _watcher: watcher,
            log,
        })
    }
}
#[tauri::command]
pub(super) fn project_changes(
    win: tauri::WebviewWindow,
    state: tauri::State<'_, Monitors>,
) -> Result<Value> {
    local(&win)?;
    let mut monitors = state.0.lock().map_err(err)?;
    if !monitors.contains_key(win.label()) {
        let kit = window_kit(&win)?;
        if automatic::data(&kit)?["mode"] != "folder" {
            return Err("Выберите общую папку".into());
        }
        let resource = shared::owner(&kit)?.unwrap_or(kit);
        let config: Value =
            serde_json::from_slice(&fs::read(resource.root.join("owner.json")).map_err(err)?)
                .map_err(err)?;
        let folder = Path::new(config["folder"].as_str().ok_or("Нет папки")?);
        monitors.insert(win.label().to_owned(), Monitor::new(folder)?);
    }
    let log = monitors
        .get(win.label())
        .ok_or("Журнал закрыт")?
        .log
        .lock()
        .map_err(err)?;
    Ok(json!({"entries":log.entries,"truncated":log.truncated}))
}
pub(super) fn closed(app: &tauri::AppHandle, label: &str) {
    if let Ok(mut map) = app.state::<Monitors>().0.lock() {
        map.remove(label);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn watches_nested_file() {
        let root = std::env::temp_dir().join(format!("astral-watch-{}", std::process::id()));
        fs::create_dir_all(root.join("sub")).unwrap();
        let monitor = Monitor::new(&root).unwrap();
        fs::write(root.join("sub/sample.txt"), "test").unwrap();
        let mut seen = false;
        for _ in 0..50 {
            seen = monitor
                .log
                .lock()
                .unwrap()
                .entries
                .iter()
                .any(|e| e["path"].as_str().unwrap_or("").ends_with("sample.txt"));
            if seen {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        drop(monitor);
        fs::remove_file(root.join("sub/sample.txt")).unwrap();
        fs::remove_dir(root.join("sub")).unwrap();
        fs::remove_dir(root).unwrap();
        assert!(seen);
    }
}

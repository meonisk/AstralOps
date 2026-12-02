const $ = (id) => document.getElementById(id);
const invoke = (name, args) => window.__TAURI__.core.invoke(name, args);
let active = false;
function busy(locked) {
  for (const id of ["pick", "address", "port", "cpu", "ram", "start"])
    $(id).disabled = locked || active;
  $("stop").disabled = locked;
}
let watching = false;
async function watchChanges() {
  if (watching) return;
  watching = true;
  $("changes").hidden = false;
  async function poll() {
    try {
      const log = await invoke("project_changes");
      $("change-state").textContent = log.truncated ? "Показаны последние события. Часть истории пропущена." : "Наблюдение с момента открытия окна.";
      const items = log.entries.slice().reverse().map(e => {
        const li = document.createElement("li");
        li.textContent = new Date(e.time).toLocaleTimeString() + " · " + e.kind + " · " + e.path;
        return li;
      });
      $("change-list").replaceChildren(...items);
    } catch (e) { $("change-state").textContent = String(e); }
    setTimeout(poll, 1200);
  }
  await poll();
}
function render(result) {
  active = result.active;
  if (window.astralopsIntegrated && result.automatic) {
    if (result.automatic === "folder" && !window.astralopsCreate) void watchChanges();
    $("folder-settings").style.display = "none";
    document.querySelector("h1").textContent =
      result.automatic === "vm" ? "Виртуальная машина" : "Папка проекта";
    document.querySelector("main>p").textContent =
      result.settings?.folder || "Ubuntu на этом компьютере";
    if (result.shared) { $("stop").textContent = "Отключить этот VPS"; $("restart").textContent = "Подключить этот VPS"; }
    $("connected").hidden = true;
    $("status").textContent = active
      ? "Окружение работает."
      : "Окружение остановлено.";
    if (result.connecting) $("status").textContent = "Доступ включён. Соединяемся с VPS…";
    $("stop").hidden = !active;
    $("restart").hidden = active;
    return;
  }
  if (!result.settings && result.suggestedAddress && !$("address").value)
    $("address").value = result.suggestedAddress;
  if (result.settings)
    for (const id of ["folder", "address", "port", "cpu", "ram"])
      $(id).value = result.settings[id];
  $("status").textContent = active
    ? "Доступ включён. Задачи используют ресурсы этого ПК."
    : "Доступ выключен.";
  $("key").value = result.settings?.hostKey || "";
  $("connected").hidden = !active;
  $("manual-import").hidden = Boolean(window.astralopsIntegrated);
  $("return").hidden = !window.astralopsIntegrated || !active;
  $("stop").hidden = !active && !result.settings;
}
async function run(action, message) {
  busy(true);
  $("error").textContent = "";
  $("status").textContent = message;
  try {
    const result = await action();
    render(result);
    if (result.active && message.startsWith("����������"))
      await invoke("return_connection");
  } catch (e) {
    $("error").textContent = String(e);
    $("status").textContent = "Проверьте параметры и повторите операцию.";
  } finally {
    busy(false);
  }
}
$("pick").onclick = async () => {
  try {
    const path = await invoke("pick_folder");
    if (path) $("folder").value = path;
  } catch (e) {
    $("error").textContent = String(e);
  }
};
$("key").onfocus = () => $("key").select();
$("folder-settings").onsubmit = (e) => {
  e.preventDefault();
  if (!$("folder").value) {
    $("error").textContent = "Сначала выберите папку проекта.";
    return;
  }
  run(
    () =>
      invoke("offer", {
        folder: $("folder").value,
        address: $("address").value,
        port: Number($("port").value),
        cpu: Number($("cpu").value),
        ram: Number($("ram").value),
      }),
    "Подготовка Docker-контейнера. Первая сборка может занять несколько минут…",
  );
};
$("return").onclick = () =>
  invoke("return_connection").catch(
    (e) => ($("error").textContent = String(e)),
  );
$("restart").onclick = () =>
  run(() => invoke("restart_managed"), "Запуск окружения…");
$("stop").onclick = () => run(() => invoke("revoke"), "Остановка контейнера…");
if (window.astralopsCreate) {
  $("folder-settings").hidden = true;
  $("folder-settings").style.display = "none";
  document.querySelector("h1").textContent =
    window.astralopsCreate === "vm" ? "Создание Ubuntu" : "Папка проекта";
  document.querySelector("main>p").textContent =
    window.astralopsCreate === "vm"
      ? "Выберите ресурсы Ubuntu на этом ПК."
      : "Файлы останутся в выбранной папке на этом ПК.";
  $("status").textContent =
    window.astralopsCreate === "vm"
      ? "Подготовка виртуальной машины. Первая загрузка образа занимает несколько минут…"
      : "Выберите папку в системном диалоге…";
  const create = (resources) => invoke("create_selected", {resources})
    .then(async (result) => {
      if (result.cancelled) {
        await invoke("cancel_create");
        return;
      }
      await invoke("return_connection");
    })
    .catch((error) => {
      $("error").textContent = String(error);
      $("status").textContent = "Создание не завершено.";
    });
  async function chooseResource() {
    const choices = await invoke("existing_resources");
    const vm = window.astralopsCreate === "vm";
    if (!choices.length) {
      if (vm) $("vm-settings").style.display = "grid";
      else await create(null);
      return;
    }
    $("status").textContent = "";
    document.querySelector("h1").textContent = vm ? "Выберите Ubuntu" : "Выберите рабочую папку";
    document.querySelector("main>p").textContent =
      "Можно предоставить этому VPS уже существующее окружение. Оба VPS получат доступ к одним и тем же файлам и процессам.";
    const box = document.createElement("section");
    $("status").before(box);
    for (const resource of choices) {
      const button = document.createElement("button");
      button.textContent = resource.origin ? resource.label + " · " + new URL(resource.origin).host : resource.label;
      button.type = "button";
      button.onclick = async () => {
        for (const b of box.querySelectorAll("button")) b.disabled = true;
        $("status").textContent = "Подключаем этот VPS к выбранному окружению…";
        try {
          await invoke("share_existing", {id: resource.id});
          await invoke("return_connection");
        } catch (e) {
          $("error").textContent = String(e);
          $("status").textContent = "";
          for (const b of box.querySelectorAll("button")) b.disabled = false;
        }
      };
      box.append(button);
    }
    const add = document.createElement("button");
    add.textContent = vm ? "Создать другую Ubuntu" : "Выбрать другую папку…";
    add.onclick = () => {
      box.remove();
      if (vm) $("vm-settings").style.display = "grid";
      else void create(null);
    };
    box.append(add);
  }
  chooseResource().catch(e => { $("error").textContent = String(e); });
  if (window.astralopsCreate === "vm") {
    const form = $("vm-settings");

    $("status").textContent = "";
    form.onsubmit = async e => {
      e.preventDefault();
      const button = form.querySelector("button");
      button.disabled = true;
      $("error").textContent = "";
      $("status").textContent = "Создаём Ubuntu. Первая загрузка может занять несколько минут…";
      try { await create(["vm-cpu","vm-ram","vm-disk"].map(id => $(id).valueAsNumber)); }
      finally { button.disabled = false; }
    };
  }

} else {
  run(() => invoke("inspect"), "Проверка комплекта…");
}

const $ = (id) => document.getElementById(id);
const invoke = (name, args) => window.__TAURI__.core.invoke(name, args);
let active = false;
function busy(locked) {
  for (const id of ["pick", "address", "port", "cpu", "ram", "start"])
    $(id).disabled = locked || active;
  $("stop").disabled = locked;
}
function render(result) {
  active = result.active;
  if (window.astralopsIntegrated && result.automatic) {
    $("folder-settings").style.display = "none";
    document.querySelector("h1").textContent =
      result.automatic === "vm" ? "Виртуальная машина" : "Папка проекта";
    document.querySelector("main>p").textContent =
      result.settings?.folder || "Ubuntu на этом компьютере";
    $("connected").hidden = true;
    $("status").textContent = active
      ? "Окружение работает."
      : "Окружение остановлено.";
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
  if (window.astralopsCreate === "vm") {
    const form = $("vm-settings");
    form.style.display = "grid";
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
  } else { create(null); }

} else {
  run(() => invoke("inspect"), "Проверка комплекта…");
}

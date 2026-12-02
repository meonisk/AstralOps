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
document.querySelector("form").onsubmit = (e) => {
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
$("stop").onclick = () => run(() => invoke("revoke"), "Остановка контейнера…");
run(() => invoke("inspect"), "Проверка комплекта…");

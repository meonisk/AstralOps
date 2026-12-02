(() => {
  const key = "astralops.appearance";
  const choices = { light: "Светлая", dark: "Тёмная", system: "Системная" };
  const valid = value => Object.hasOwn(choices, value);
  const media = matchMedia("(prefers-color-scheme: dark)");
  function saved() {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  let mode = "light";
  function apply(value, persist = false) {
    mode = valid(value) ? value : "light";
    if (persist) { try { localStorage.setItem(key, mode); } catch {} }
    document.documentElement.dataset.appearance = mode;
    document.documentElement.dataset.theme = mode === "system" ? (media.matches ? "dark" : "light") : mode;
    document.querySelectorAll("astral-appearance select").forEach(select => { select.value = mode; });
  }
  apply(window.astralopsInitialAppearance || saved());
  media.addEventListener("change", () => { if (mode === "system") apply(mode); });
  addEventListener("storage", event => { if (!event.key || event.key === key) apply(saved()); });
  addEventListener("astralops:appearance", event => { if (valid(event.detail)) apply(event.detail); });
  if (!customElements.get("astral-appearance")) {
    customElements.define("astral-appearance", class extends HTMLElement {
      connectedCallback() {
        if (this.firstChild) return;
        const label = document.createElement("label");
        label.append("Тема");
        const select = document.createElement("select");
        select.setAttribute("aria-label", "Тема оформления");
        select.title = "Оформление приложения";
        for (const [value,name] of Object.entries(choices)) select.add(new Option(name,value));
        select.value = mode;
        select.onchange = () => apply(select.value, true);
        label.append(select);
        this.append(label);
      }
    });
  }
})();

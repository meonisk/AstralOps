<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { SlidersHorizontal, ChevronDown, ChevronRight, ArrowLeft, Check, X } from "@lucide/vue";
import type { PrivateCLI } from "@astralops/protocol";
import type { AgentPrefs, AgentCatalog } from "./vpsChatTypes";

const props = defineProps<{
  client: PrivateCLI;
  catalog: AgentCatalog;
  value: AgentPrefs;
  disabled: boolean;
  open: boolean;
}>();
const emit = defineEmits<{ toggle: []; change: [settings: AgentPrefs] }>();
const model = computed(() =>
  props.catalog.models.find((m) =>
    props.value.model ? m.id === props.value.model : m.isDefault,
  ),
);
const autoModel = computed(() => {
  const automatic = props.catalog.models.find((m) => m.isDefault);
  return automatic && automatic.id !== "default"
    ? automatic.label + " · по умолчанию"
    : "По умолчанию в CLI";
});
const defaultMode = computed(() =>
  props.client === "codex" ? "Спросить при запросе" : "Правила CLI",
);
const mode = computed(
  () =>
    props.catalog.modes.find((m) => m.id === props.value.mode)?.label ||
    props.value.mode ||
    defaultMode.value,
);
const efforts = computed(() => [
  ...new Set([
    ...(model.value?.efforts || []),
    ...(props.value.effort ? [props.value.effort] : []),
  ]),
]);
const effortLabels: Record<string, string> = {
  none: "Без рассуждения",
  minimal: "Минимальный",
  low: "Низкий",
  medium: "Средний",
  high: "Высокий",
  xhigh: "Очень высокий",
  max: "Максимальный",
};
type Field = keyof AgentPrefs;
type Choice = { id:string; label:string; help:string };
const fields: {key:Field; label:string; help:string}[] = [
  { key:"model", label:"Модель", help:"Какой моделью агент ответит на следующее сообщение." },
  { key:"mode", label:"Разрешения", help:"Когда CLI запрашивает подтверждение действий." },
  { key:"effort", label:"Глубина рассуждения", help:"Сколько усилий модель потратит на обдумывание ответа." },
];
const active = ref<Field>();
const query = ref("");
const search = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const section = ref<HTMLElement>();
const activeField = computed(() => fields.find(f => f.key === active.value));
const choices = computed<Choice[]>(() => {
  const key = active.value;
  if (!key) return [];
  let rows: Choice[];
  if (key === "model") {
    rows = [{id:"", label:autoModel.value, help:"Использовать модель по умолчанию из профиля CLI."},
      ...props.catalog.models.filter(m => m.id !== "default" || props.value.model === "default").map(m => ({
        id:m.id, label:m.label, help:m.efforts?.length
          ? "Уровни рассуждения: " + m.efforts.map(v => effortLabels[v] || v).join(", ") + "."
          : "Модель из каталога CLI · " + m.id,
      }))];
  } else if (key === "mode") {
    rows = [{id:"",label:defaultMode.value,help:"Использовать правила подтверждения из профиля CLI."},
      ...props.catalog.modes.map(m => ({ id:m.id, label:m.label, help:modeHelp[m.id] || "Режим разрешений CLI · " + m.id }))];
  } else {
    rows = [{id:"",label:"Как в CLI",help:"Использовать уровень модели по умолчанию."},
      ...efforts.value.map(id => ({id,label:effortLabels[id] || id,help:"Применить уровень " + id + " к следующему запросу."}))];
  }
  const saved = props.value[key];
  if (saved && !rows.some(row => row.id === saved)) rows.push({id:saved,label:saved,help:"Ранее сохранённое значение этой переписки."});
  const q = query.value.trim().toLowerCase();
  return rows.filter(row => (row.label + " " + row.id).toLowerCase().includes(q));
});
const modeHelp: Record<string,string> = {
  auto:"Агент автоматически проверяет запросы разрешений.",
  manual:"Запрашивать решение пользователя.",
  acceptEdits:"Разрешить агенту принимать правки файлов.",
  plan:"Планировать работу перед изменением файлов.",
};
function fieldValue(key:Field) {
  if (key === "model") return model.value?.label || props.value.model || "Как в CLI";
  if (key === "mode") return mode.value;
  return effortLabels[props.value.effort] || props.value.effort || "Как в CLI";
}
async function openField(key:Field) {
  active.value = key;
  query.value = "";
  await nextTick();
  search.value?.focus({preventScroll:true});
  const current = list.value?.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (list.value && current) list.value.scrollTop += current.getBoundingClientRect().top - list.value.getBoundingClientRect().top;
}
async function back() {
  const key = active.value;
  active.value = undefined;
  await nextTick();
  section.value?.querySelector<HTMLButtonElement>('[data-field="'+key+'"]')?.focus({preventScroll:true});
}
function choose(id:string) {
  const key = active.value;
  if (!key || props.disabled) return;
  if (props.value[key] !== id)
    emit("change", {...props.value, [key]:id, ...(key==="model" ? {effort:""} : {})});
  void back();
}
function navigate(e:KeyboardEvent) {
  if (e.key === "Escape" && active.value) {
    e.stopPropagation();
    e.preventDefault();
    void back();
    return;
  }
  if (!active.value || !["ArrowDown","ArrowUp","PageDown","PageUp"].includes(e.key)) return;
  const rows = Array.from(list.value?.querySelectorAll<HTMLButtonElement>("button:enabled") || []);
  if (!rows.length) return;
  e.preventDefault();
  const idx = rows.indexOf(document.activeElement as HTMLButtonElement);
  const step = e.key.startsWith("Page") ? Math.max(1,Math.floor(list.value!.clientHeight / rows[0].offsetHeight)) : 1;
  rows[Math.min(rows.length-1,Math.max(0,idx + (e.key.endsWith("Down") ? step : -step)))].focus();
}
watch(() => props.open, open => { if (!open) active.value = undefined; });
</script>
<template>
  <button type="button" class="composer-tool settings-toggle" :aria-expanded="open" aria-controls="composer-settings"
    :aria-label="'Настройки агента · ' + (model?.label || value.model || 'Модель CLI') + ' · ' + mode"
    :title="(model?.label || value.model || 'Модель CLI') + ' · ' + mode" @click="emit('toggle')">
    <SlidersHorizontal :size="15" /><span>{{ model?.label || value.model || "Модель CLI" }}</span><ChevronDown :size="13" />
  </button>
  <section v-if="open" ref="section" id="composer-settings" class="composer-panel agent-settings"
    aria-label="Настройки агента" @keydown="navigate">
    <div class="palette-head">
      <button v-if="active" type="button" class="settings-back" aria-label="Назад к настройкам" @click="back"><ArrowLeft :size="16" /></button>
      <strong>{{ activeField?.label || "Настройки агента" }}</strong>
      <button type="button" class="palette-close" aria-label="Закрыть настройки" @click="emit('toggle')"><X :size="15" /></button>
    </div>
    <template v-if="active">
      <input ref="search" v-model="query" type="search" aria-label="Поиск значения" placeholder="Найти значение…"
        @keydown.enter.prevent="choices.length === 1 && choose(choices[0].id)" />
      <div ref="list" class="settings-scroll">
        <button v-for="row in choices" :key="row.id" type="button" class="settings-row"
          :title="row.help" :disabled="disabled" :aria-pressed="value[active] === row.id" @click="choose(row.id)">
          <span><strong>{{ row.label }}</strong><small>{{ row.help }}</small></span><Check v-if="value[active] === row.id" :size="16" />
        </button>
        <p v-if="!choices.length">Совпадений нет.</p>
      </div>
    </template>
    <div v-else class="settings-scroll">
      <template v-for="f in fields" :key="f.key">
        <button v-if="f.key !== 'effort' || efforts.length" type="button" class="settings-row"
          :data-field="f.key" :title="f.help" @click="openField(f.key)">
          <span><strong>{{ f.label }}</strong><small>{{ f.help }}</small></span>
          <span class="settings-current">{{ fieldValue(f.key) }}</span><ChevronRight :size="15" />
        </button>
      </template>
    </div>
    <small class="palette-detail">{{ disabled ? "Изменение настроек временно недоступно." :
      !catalog.models.length && active === "model" ? "Список моделей пока недоступен. Проверьте вход в CLI." :
      "Выбор применяется к следующему сообщению в этой переписке." }}</small>
  </section>
</template>

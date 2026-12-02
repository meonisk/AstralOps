<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { request } from "./vpsRequest";
import FilePatch from "./FilePatch.vue";

type Entry = {
  id: number;
  stamp: string;
  agent: string;
  path: string;
  kind: string;
};
type Page = { items: Entry[]; more: boolean; observer?: string };
const names: Record<string, string> = {
  filesystem: "Автор неизвестен",
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity",
};
const kinds: Record<string, string> = {
  create: "Создание файла",
  edit: "Редактирование",
  delete: "Удаление",
  gap: "Пропуск наблюдения",
};
const props = defineProps<{ id: string; file?: string }>();
const scope = ref<string>(),
  before = ref<number[]>([]),
  selected = ref<number>();
const page = ref<Page>(),
  detail = ref<{ id: number; patch: string }>();
const error = ref(""),
  detailError = ref("");
const base = computed(
  () => "/manage/" + encodeURIComponent(props.id) + "/changes",
);
const path = computed(() => props.file || scope.value);
const current = computed(
  () =>
    page.value?.items.find((entry) => entry.id === selected.value) ||
    page.value?.items[0],
);
const entryId = computed(() => current.value?.id);
function navigate(cursors: number[]) {
  page.value = undefined;
  selected.value = undefined;
  before.value = cursors;
}
watch(
  () => props.id,
  () => {
    scope.value = undefined;
  },
);
watch([base, path], () => navigate([]), { flush: "sync" });
const listUrl = computed(
  () =>
    base.value +
    "?before=" +
    (before.value.at(-1) || 0) +
    (path.value ? "&file=" + encodeURIComponent(path.value) : ""),
);
watch(
  listUrl,
  (url, _, cleanup) => {
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    error.value = "";
    async function read() {
      try {
        const result = await request<Page>(url);
        if (live) {
          page.value = result;
          error.value = "";
        }
      } catch (e) {
        if (live) error.value = String(e);
      } finally {
        if (live) timer = setTimeout(read, 4000);
      }
    }
    void read();
    cleanup(() => {
      live = false;
      clearTimeout(timer);
    });
  },
  { immediate: true },
);
watch(
  [base, entryId],
  ([endpoint, id], _, cleanup) => {
    let live = true;
    detail.value = undefined;
    detailError.value = "";
    cleanup(() => {
      live = false;
    });
    if (!id) return;
    request<{ patch: string }>(endpoint + "/" + id)
      .then((data) => {
        if (live) detail.value = { id, patch: data.patch };
      })
      .catch((e) => {
        if (live) detailError.value = String(e);
      });
  },
  { immediate: true },
);
function chooseVersion(event: Event) {
  selected.value = Number((event.target as HTMLSelectElement).value);
}
function older() {
  const last = page.value?.items.at(-1);
  if (last) navigate([...before.value, last.id]);
}
</script>

<template>
  <button v-if="scope && !file" class="history-back" @click="scope = undefined">
    ← Все файлы проекта
  </button>
  <section class="change-history">
    <h2 v-if="!path">История правок</h2>
    <p v-if="!path && page?.observer" class="observer-state">
      Общая папка ·
      {{
        page.observer === "connected"
          ? "наблюдение включено"
          : page.observer === "offline"
            ? "компьютер недоступен"
            : "ожидание наблюдателя Windows"
      }}
    </p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="!page && !error" role="status">Загрузка истории…</p>
    <p v-if="page && !page.items.length">Пока нет сохранённых изменений.</p>
    <label v-if="path && current" class="version-picker"
      ><span>Версия файла</span>
      <select
        aria-label="Версия файла"
        :value="current.id"
        @change="chooseVersion"
      >
        <option v-for="e in page?.items" :key="e.id" :value="e.id">
          {{ new Date(e.stamp).toLocaleString("ru-RU") }} ·
          {{ names[e.agent] || e.agent }}
        </option>
      </select>
    </label>
    <div
      v-if="current"
      class="history-grid"
      :class="{ 'file-difference': !!path }"
    >
      <nav v-if="!path" aria-label="Правки файлов">
        <button
          v-for="e in page?.items"
          :key="e.id"
          :aria-current="e.id === current.id ? 'true' : undefined"
          @click="selected = e.id"
        >
          <strong>{{ e.path }}</strong
          ><small
            >{{ names[e.agent] || e.agent }} ·
            {{ new Date(e.stamp).toLocaleString("ru-RU") }}</small
          >
        </button>
      </nav>
      <article>
        <h3 v-if="!path">{{ current.path }}</h3>
        <small
          >{{ kinds[current.kind] || current.kind }} ·
          {{ names[current.agent] || current.agent }}</small
        >
        <button
          v-if="!path && current.kind !== 'gap'"
          class="history-narrow"
          @click="scope = current.path"
        >
          Все версии файла
        </button>
        <p v-if="detailError" role="alert">{{ detailError }}</p>
        <FilePatch
          v-else-if="detail && detail.id === entryId"
          :key="detail.id"
          :patch="detail.patch"
          :empty="
            current.kind === 'delete'
              ? 'Удалён пустой файл'
              : 'Создан пустой файл'
          "
        />
        <p v-else>Загрузка разницы…</p>
      </article>
    </div>
    <div>
      <button v-if="before.length" @click="navigate(before.slice(0, -1))">
        Новее
      </button>
      <button v-if="page?.more" @click="older">Старее</button>
    </div>
  </section>
</template>

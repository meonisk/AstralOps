<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { FileText, History, RotateCw } from "@lucide/vue";
import ProjectHistory from "./ProjectHistory.vue";
import {
  cached,
  clearFileCache,
  type FileTab,
  type Preview,
} from "./explorerData";

const props = defineProps<{
  id: string;
  path: string;
  root?: string;
  tab: FileTab;
  setTab?: (tab: FileTab) => void;
}>();
const emit = defineEmits<{ "set-tab": [tab: FileTab] }>();
const data = ref<Preview>(),
  error = ref(""),
  version = ref(0);
const url = computed(
  () => "/manage/" + props.id + "/file?path=" + encodeURIComponent(props.path),
);
watch(
  [url, () => props.tab, version],
  ([address, tab], _, cleanup) => {
    let live = true;
    data.value = undefined;
    error.value = "";
    cleanup(() => {
      live = false;
    });
    if (tab !== "file") return;
    cached<Preview>(address, 5000)
      .then((next) => {
        if (live) data.value = next;
      })
      .catch((e) => {
        if (live) error.value = String(e);
      });
  },
  { immediate: true },
);
function refresh() {
  clearFileCache(url.value);
  version.value++;
}
function changeTab(tab: FileTab) {
  if (props.setTab) props.setTab(tab);
  else emit("set-tab", tab);
}
const numbers = computed(() =>
  data.value?.text
    ?.split("\n")
    .map((_, i) => i + 1)
    .join("\n"),
);
</script>

<template>
  <section class="preview">
    <div class="file-inspector">
      <FileText :size="21" />
      <div>
        <h2>{{ path.split("/").pop() }}</h2>
        <small v-if="path.includes('/')"
          >{{ path.slice(0, path.lastIndexOf("/")) }}/</small
        >
      </div>
    </div>
    <div class="inspector-tabs">
      <button :aria-pressed="tab === 'file'" @click="changeTab('file')">
        <FileText :size="14" />Содержимое
      </button>
      <button
        v-if="root"
        :aria-pressed="tab === 'history'"
        @click="changeTab('history')"
      >
        <History :size="14" />История файла
      </button>
      <button v-if="tab === 'file'" aria-label="Обновить файл" @click="refresh">
        <RotateCw :size="14" />
      </button>
    </div>
    <ProjectHistory
      v-if="tab === 'history' && root"
      :id="id"
      :file="root.replace(/\/$/, '') + '/' + path"
    />
    <template v-else>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="data"
        ><small
          >{{ data.size.toLocaleString("ru") }} байт{{
            data.truncated ? " · первые 64 КиБ" : ""
          }}</small
        >
        <p v-if="data.text === null">
          Для этого формата текстовый просмотр недоступен.
        </p>
        <div
          v-else-if="data.text"
          class="code-surface"
          tabindex="0"
          aria-label="Текст файла"
        >
          <div aria-hidden="true" class="line-numbers">{{ numbers }}</div>
          <pre>{{ data.text }}</pre>
        </div>
        <p v-else>Пустой файл</p>
      </template>
      <p v-else-if="!error">Загрузка…</p>
    </template>
  </section>
</template>

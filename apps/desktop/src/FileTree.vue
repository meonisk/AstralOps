<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Database,
  FileText,
  History,
  Home,
  LoaderCircle,
  RotateCw,
  Search,
} from "@lucide/vue";
import FileBranch from "./FileBranch.vue";
import {
  clearProjectCache,
  useDirectoryStatus,
  type FileTab,
} from "./explorerData";

const props = defineProps<{
  id: string;
  selected: string;
  choose?: (path: string, tab: FileTab) => void;
  revision: number;
  visible: boolean;
  taskFiles: { path: string; revision: number }[];
  agentName: string;
  root: string;
}>();
const emit = defineEmits<{ choose: [path: string, tab: FileTab] }>();
const path = ref(props.selected.split("/").slice(0, -1).join("/"));
const query = ref(""),
  input = ref(""),
  refresh = ref(0),
  changesOnly = ref(false);
const result = useDirectoryStatus(
  () => props.id,
  () => path.value,
  () => refresh.value,
  () => props.visible,
);
const cache = computed(() => result.value?.data?.cache);
const cacheLabels: Record<string, string> = {
  scanning: "Сохраняются исходные версии",
  ready: "Исходные версии сохранены",
  waiting: "Ожидание папки",
  offline: "Компьютер недоступен",
  limited: "Кэш заполнен частично",
};
const cacheIcons = {
  scanning: LoaderCircle,
  ready: Check,
  limited: CircleAlert,
} as Record<string, typeof Check>;
const number = new Intl.NumberFormat("ru");
const crumbs = computed(() => path.value.split("/").filter(Boolean));
const taskPaths = computed(() => {
  const prefix = props.root.replace(/\/$/, "") + "/";
  return props.taskFiles
    .filter((f) => f.path.startsWith(prefix))
    .slice(0, 8)
    .map((f) => f.path.slice(prefix.length));
});
watch(input, (text, _, cleanup) => {
  const timer = setTimeout(() => {
    query.value = text.trim();
  }, 220);
  cleanup(() => clearTimeout(timer));
});
function reload() {
  clearProjectCache(props.id);
  refresh.value++;
}
watch(() => props.revision, reload);
watch(
  () => props.id,
  () => {
    enter(props.selected.split("/").slice(0, -1).join("/"));
  },
);
function enter(next: string) {
  path.value = next;
  input.value = "";
  query.value = "";
}
function selectFile(next: string, tab: FileTab) {
  if (props.choose) props.choose(next, tab);
  else emit("choose", next, tab);
}
</script>

<template>
  <section class="explorer">
    <div class="side-heading">
      <h2>Файлы проекта</h2>
      <button aria-label="Обновить дерево" @click="reload">
        <RotateCw :size="14" />
      </button>
    </div>
    <div v-if="taskPaths.length" class="tree-task-files">
      <small>Последняя задача · {{ agentName }}</small>
      <button
        v-for="name in taskPaths"
        :key="name"
        :title="name"
        @click="selectFile(name, 'history')"
      >
        <FileText :size="13" /><span>{{ name }}</span>
      </button>
    </div>
    <details v-if="cache" class="snapshot-summary" :data-state="cache.state">
      <summary>
        <component
          :is="cacheIcons[cache.state] || Database"
          :size="14"
          :class="{ 'snapshot-spinner': cache.state === 'scanning' }"
          aria-hidden="true"
        />
        <span>{{ cacheLabels[cache.state] || "Кэш исходных версий" }}</span
        ><ChevronDown :size="12" aria-hidden="true" />
      </summary>
      <dl>
        <div>
          <dt>Файлов в кэше</dt>
          <dd>{{ number.format(cache.files) }}</dd>
        </div>
        <div>
          <dt>На VPS, сжато</dt>
          <dd>{{ number.format(Math.ceil(cache.bytes / 1024)) }} КиБ</dd>
        </div>
        <div v-if="cache.omitted > 0">
          <dt>Пропущено</dt>
          <dd>{{ number.format(cache.omitted) }}</dd>
        </div>
      </dl>
    </details>
    <div class="explorer-filters" role="group" aria-label="Файлы в дереве">
      <button :aria-pressed="!changesOnly" @click="changesOnly = false">
        Все файлы
      </button>
      <button :aria-pressed="changesOnly" @click="changesOnly = true">
        <History :size="13" />Изменённые
      </button>
    </div>
    <div class="file-crumbs" aria-label="Путь к каталогу">
      <button
        title="Корень проекта"
        aria-label="Корень проекта"
        @click="enter('')"
      >
        <Home :size="14" />
      </button>
      <span v-for="(part, i) in crumbs" :key="i"
        ><ChevronRight :size="11" /><button
          @click="enter(crumbs.slice(0, i + 1).join('/'))"
        >
          {{ part }}
        </button></span
      >
      <small v-if="!path">Корень проекта</small>
    </div>
    <label class="project-search file-search"
      ><Search :size="14" /><input
        v-model="input"
        aria-label="Найти в текущей папке"
        type="search"
        placeholder="Найти в этой папке"
    /></label>
    <small v-if="result?.failed && !changesOnly" role="status"
      >Метки изменений временно недоступны</small
    >
    <FileBranch
      :key="id + ':' + path"
      :id="id"
      :path="path"
      :query="query"
      :selected="selected"
      :refresh="refresh"
      :changes-only="changesOnly"
      :visible="visible"
      root-branch
      :status="result?.data"
      :failed="result?.failed"
      @choose="selectFile"
      @enter="enter"
    />
  </section>
</template>

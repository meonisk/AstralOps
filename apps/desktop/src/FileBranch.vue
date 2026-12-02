<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Link2,
} from "@lucide/vue";
import {
  cached,
  useDirectoryStatus,
  type Listing,
  type Entry,
  type DirectoryStatus,
  type FileTab,
} from "./explorerData";

const props = defineProps<{
  id: string;
  path: string;
  selected: string;
  refresh: number;
  query: string;
  changesOnly: boolean;
  visible: boolean;
  rootBranch?: boolean;
  status?: DirectoryStatus;
  failed?: boolean;
}>();
const emit = defineEmits<{
  choose: [path: string, tab: FileTab];
  enter: [path: string];
}>();
const ownStatus = useDirectoryStatus(
  () => props.id,
  () => props.path,
  () => props.refresh,
  () => !props.rootBranch && props.visible,
);
const status = computed(() =>
  props.rootBranch ? props.status : ownStatus.value?.data,
);
const failed = computed(() =>
  props.rootBranch ? props.failed : ownStatus.value?.failed,
);
const data = ref<Listing>(),
  error = ref(""),
  loading = ref(false),
  changeLimit = ref(200);
const open = ref(new Set<string>());
const url = computed(
  () =>
    "/manage/" +
    props.id +
    "/tree?path=" +
    encodeURIComponent(props.path) +
    "&q=" +
    encodeURIComponent(props.query),
);
let generation = 0;
watch(
  [url, () => props.refresh, () => props.changesOnly],
  ([address, , only], _, cleanup) => {
    const seq = ++generation;
    cleanup(() => {
      generation++;
    });
    error.value = "";
    data.value = undefined;
    loading.value = false;
    if (only) return;
    cached<Listing>(address, 30000)
      .then((result) => {
        if (seq === generation) data.value = result;
      })
      .catch((reason) => {
        if (seq === generation) error.value = String(reason);
      });
  },
  { immediate: true },
);
watch(
  [() => props.path, () => props.selected],
  ([path, selected]) => {
    const prefix = path ? path + "/" : "";
    if (selected.startsWith(prefix)) {
      const parts = selected.slice(prefix.length).split("/");
      if (parts.length > 1) open.value.add(prefix + parts[0]);
    }
  },
  { immediate: true },
);
async function more() {
  const initial = data.value;
  if (!initial || loading.value) return;
  const seq = generation;
  loading.value = true;
  error.value = "";
  try {
    const next = await cached<Listing>(
      url.value + "&offset=" + initial.next_offset,
      30000,
    );
    if (seq === generation)
      data.value = {
        ...next,
        entries: [
          ...new Map(
            [...initial.entries, ...next.entries].map((e) => [e.name, e]),
          ).values(),
        ],
      };
  } catch (e) {
    if (seq === generation) error.value = String(e);
  } finally {
    if (seq === generation) loading.value = false;
  }
}
const filteredChanges = computed(() => {
  if (!props.changesOnly || !status.value) return [];
  const changes = status.value.entries;
  const needle = props.query.toLocaleLowerCase();
  return Object.keys(changes)
    .filter((name) => name.toLocaleLowerCase().includes(needle))
    .sort(
      (a, b) =>
        Number(changes[b].kind === "dir") - Number(changes[a].kind === "dir") ||
        a.localeCompare(b, "ru", { numeric: true }),
    );
});
const markers: Record<string, { label: string; short: string }> = {
  edit: { label: "Изменён", short: "Изм." },
  create: { label: "Создан", short: "Нов." },
  delete: { label: "Удалён", short: "Удал." },
  dir: { label: "Есть изменения в папке", short: "•" },
};
const rows = computed(() => {
  let entries: Entry[] | undefined;
  const changes = status.value?.entries;
  if (props.changesOnly) {
    if (changes)
      entries = filteredChanges.value
        .slice(0, changeLimit.value)
        .map((name) => ({
          name,
          kind: changes[name].kind === "dir" ? "dir" : "file",
          size: 0,
        }));
  } else if (data.value) {
    entries = [...data.value.entries];
    if (!data.value.truncated && changes) {
      const seen = new Set(entries.map((e) => e.name)),
        needle = props.query.toLocaleLowerCase();
      for (const [name, change] of Object.entries(changes)) {
        if (!seen.has(name) && name.toLocaleLowerCase().includes(needle)) {
          entries.push({
            name,
            kind: change.kind === "dir" ? "dir" : "file",
            size: 0,
          });
          if (entries.length >= data.value.entries.length + 200) break;
        }
      }
    }
  }
  return entries?.map((entry) => {
    const child = props.path ? props.path + "/" + entry.name : entry.name;
    const dir = entry.kind === "dir";
    const change =
      changes && Object.hasOwn(changes, entry.name)
        ? changes[entry.name]
        : undefined;
    const kind = change && (dir ? "dir" : change.kind);
    return {
      entry,
      child,
      dir,
      kind,
      marker: kind ? markers[kind] || markers.edit : undefined,
    };
  });
});
const problem = computed(() =>
  props.changesOnly
    ? failed.value
      ? "Метки изменений временно недоступны"
      : ""
    : error.value,
);
function toggle(path: string) {
  if (open.value.has(path)) open.value.delete(path);
  else open.value.add(path);
}
</script>

<template>
  <ul class="file-branch">
    <li v-if="problem" role="status">{{ problem }}</li>
    <li v-if="!rows && !problem"><small>Чтение каталога…</small></li>
    <li v-if="rows && !rows.length">
      <small>{{
        query
          ? "Совпадений нет"
          : changesOnly
            ? "Записанных изменений нет"
            : "Пустая папка"
      }}</small>
    </li>
    <li v-for="{ entry, child, dir, kind, marker } in rows" :key="child">
      <div class="file-row" :data-change="kind">
        <button
          class="file-entry"
          :aria-expanded="dir ? open.has(child) : undefined"
          :aria-current="selected === child ? 'true' : undefined"
          :disabled="!dir && entry.kind !== 'file'"
          :title="
            child +
            (marker
              ? ' · ' + marker.label + (dir ? '' : ' · Открыть разницу')
              : '')
          "
          @click="
            dir
              ? toggle(child)
              : emit('choose', child, marker ? 'history' : 'file')
          "
        >
          <template v-if="dir"
            ><component
              :is="open.has(child) ? ChevronDown : ChevronRight"
              :size="12" /><component
              :is="open.has(child) ? FolderOpen : Folder"
              :size="15"
          /></template>
          <component
            v-else
            :is="entry.kind === 'file' ? FileText : Link2"
            :size="15"
          />
          <span class="file-name">{{ entry.name }}</span>
          <span v-if="marker" class="file-mark" :aria-label="marker.label">{{
            marker.short
          }}</span>
        </button>
        <button
          v-if="dir"
          class="enter-dir"
          :title="'Перейти в ' + child"
          :aria-label="'Перейти в ' + child"
          @click="emit('enter', child)"
        >
          <ArrowRight :size="13" />
        </button>
      </div>
      <FileBranch
        v-if="dir && open.has(child)"
        :id="id"
        :path="child"
        :selected="selected"
        :refresh="refresh"
        query=""
        :changes-only="changesOnly"
        :visible="visible"
        @choose="(p, t) => emit('choose', p, t)"
        @enter="(p) => emit('enter', p)"
      />
    </li>
    <li v-if="!changesOnly && data?.truncated">
      <button :disabled="loading" @click="more">
        {{ loading ? "Загрузка…" : "Показать ещё" }} ·
        {{ data.entries.length }} из {{ data.total ?? "…" }}
      </button>
    </li>
    <li v-if="filteredChanges.length > changeLimit">
      <button @click="changeLimit += 200">
        Показать ещё · {{ filteredChanges.length - changeLimit }}
      </button>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from "vue";
import { Check, Pencil, Plus, RefreshCw, TerminalSquare, X } from "@lucide/vue";
import type { PrivateCLI } from "@astralops/protocol";
import ProjectChat from "./VpsChat.vue";
import {
  clientNames,
  emptyCatalog,
  type AgentCatalog,
  type AgentPrefs,
  type ChangedFile,
} from "./vpsChatTypes";
import { request } from "./vpsRequest";

const props = defineProps<{
  id: string;
  client: PrivateCLI;
  root: string;
  requestedThread?: string;
  selectClient: (c: PrivateCLI) => void;
  command: (thread: string, linked: boolean, text: string) => Promise<void>;
  terminal: (thread?: string, turn?: number) => Promise<void>;
  changed: (files: ChangedFile[]) => void;
  openFile: (p: string) => void;
}>();
type Thread = {
  id: string;
  title: string;
  linked: boolean;
  settings?: Partial<AgentPrefs>;
  running: boolean;
  waiting?: boolean;
  live?: boolean;
  terminal?: string;
};
type Catalog = {
  items: Thread[];
  notice: string;
  account?: string;
  catalog?: AgentCatalog;
};
const base = "/manage/" + props.id + "/chat-list/" + props.client;
const chatBase = "/manage/" + props.id + "/chat/" + props.client + "/";
const key = "astralops.conversation." + props.id + "." + props.client;
const items = ref<Thread[]>([]),
  catalog = ref<AgentCatalog>(emptyCatalog),
  selected = ref("");
try {
  selected.value = props.requestedThread || localStorage.getItem(key) || "";
} catch {}
const current = computed(
  () =>
    items.value.find((item) => item.id === selected.value) || items.value[0],
);
const busy = ref(false),
  syncing = ref(false),
  renaming = ref(false),
  title = ref(""),
  error = ref(""),
  notice = ref(""),
  account = ref("checking"),
  revision = ref(0);
let active = true,
  indexGeneration = 0,
  syncGeneration = 0;
async function refresh() {
  const gen = ++indexGeneration;
  const result = await request<Catalog>(base);
  if (!active || gen !== indexGeneration) return;
  items.value = result.items;
  catalog.value = result.catalog || emptyCatalog;
  account.value = result.account || "unknown";
}
async function sync() {
  const thread = current.value;
  if (!thread || document.hidden) return;
  const gen = ++syncGeneration;
  syncing.value = true;
  try {
    const list = await request<Catalog>(base + "/sync", "POST");
    if (!active || gen !== syncGeneration) return;
    const history =
      thread.linked && !thread.running
        ? await request<{ notice: string }>(
            chatBase + thread.id + "/sync",
            "POST",
          )
        : null;
    if (!active || gen !== syncGeneration) return;
    await refresh();
    if (active && gen === syncGeneration) {
      notice.value = [list.notice, history?.notice].filter(Boolean).join(" ");
      revision.value++;
    }
  } catch (e) {
    if (gen === syncGeneration) error.value = String(e);
  } finally {
    if (gen === syncGeneration) syncing.value = false;
  }
}
watch(
  () => current.value?.id,
  (id) => {
    if (id) {
      selected.value = id;
      try {
        localStorage.setItem(key, id);
      } catch {}
    }
    props.changed([]);
    renaming.value = false;
    notice.value = "";
  },
);
watch(
  () =>
    [current.value?.id, current.value?.linked, current.value?.running] as const,
  (next, prev) => {
    if (next.some((v, i) => v !== prev?.[i])) void sync();
  },
);
let timer: ReturnType<typeof setTimeout>,
  interval: ReturnType<typeof setInterval>;
async function poll() {
  try {
    if (!document.hidden) await refresh();
  } catch (e) {
    if (active) error.value = String(e);
  } finally {
    if (active) timer = setTimeout(poll, 6500);
  }
}
onMounted(() => {
  void poll();
  interval = setInterval(sync, 45000);
  document.addEventListener("visibilitychange", sync);
});
onBeforeUnmount(() => {
  active = false;
  clearTimeout(timer);
  clearInterval(interval);
  document.removeEventListener("visibilitychange", sync);
});
async function create() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const item = await request<{ id: string }>(base, "POST", {
      request: crypto.randomUUID(),
    });
    await refresh();
    selected.value = item.id;
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
async function rename() {
  if (!current.value || !title.value.trim() || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await request(chatBase + current.value.id + "/rename", "POST", {
      title: title.value.trim(),
    });
    await refresh();
    renaming.value = false;
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
function saved(prefs: AgentPrefs) {
  if (current.value) {
    ++indexGeneration;
    current.value.settings = prefs;
  }
}
const backgroundThreads = computed(() =>
  items.value.filter(
    (t) => t.id !== current.value?.id && (t.waiting || t.running),
  ),
);
const accountLabel = computed(
  () =>
    ({
      chatgpt: "Проект · ChatGPT",
      api_key: "Проект · API-ключ",
      signed_in: "Проект · вход выполнен",
      checking: "Проект · проверяем вход…",
    })[account.value] || "Проект · статус входа неизвестен",
);
</script>
<template>
  <section class="conversation-desk" aria-label="Переписки проекта">
    <div class="conversation-bar">
      <label
        >Агент<select
          aria-label="Агент чата"
          :value="client"
          @change="
            selectClient(
              ($event.target as HTMLSelectElement).value as PrivateCLI,
            )
          "
        >
          <option v-for="(name, c) in clientNames" :key="c" :value="c">
            {{ name }}
          </option>
        </select></label
      >
      <label class="thread-picker"
        >Переписка<select aria-label="Выбрать переписку" v-model="selected">
          <option v-for="t in items" :key="t.id" :value="t.id">
            {{ t.title
            }}{{
              t.waiting
                ? " · ждёт ответа"
                : t.running
                  ? " · выполняется"
                  : t.terminal
                    ? " · в терминале"
                    : ""
            }}
          </option>
        </select></label
      >
      <div class="thread-actions" role="group" aria-label="Действия с перепиской">
        <button @click="create" :disabled="busy">
          <Plus :size="14" /> Новый чат
        </button>
        <button
          aria-label="Переименовать чат"
          title="Переименовать чат"
          :disabled="!current || busy"
          @click="
            title = current!.title;
            renaming = true;
          "
        >
          <Pencil :size="14" />
        </button>
        <button
          aria-label="Синхронизировать с CLI"
          title="Синхронизировать с CLI"
          :disabled="syncing"
          @click="sync"
        >
          <RefreshCw :size="14" :class="{ 'sync-spinner': syncing }" />
        </button>
      </div>
      <template v-if="client === 'codex'"
        ><button v-if="account === 'signed_out'" @click="terminal()">
          Войти в Codex для проекта</button
        ><small v-else class="thread-notice" role="status">{{
          accountLabel
        }}</small></template
      >
      <button v-else @click="terminal()">Аккаунт проекта</button>
      <button
        v-if="current?.linked && !current.running"
        class="thread-cli"
        :disabled="busy"
        @click="terminal(current.id)"
      >
        <TerminalSquare :size="14" />{{
          current.terminal ? "К терминалу чата" : "Продолжить в CLI"
        }}
      </button>
    </div>
    <nav
      v-if="backgroundThreads.length"
      class="background-chats"
      aria-label="Другие активные чаты"
    >
      <span>Другие задачи</span>
      <button
        v-for="t in backgroundThreads"
        :key="t.id"
        type="button"
        @click="selected = t.id"
      >
        <strong>{{ t.title }}</strong> ·
        {{ t.waiting ? "ждёт ответа" : "выполняется" }}
      </button>
    </nav>
    <form v-if="renaming" class="thread-rename" @submit.prevent="rename">
      <input
        aria-label="Название чата"
        autofocus
        maxlength="100"
        v-model="title"
        @keydown.esc="renaming = false"
      />
      <button aria-label="Сохранить название" :disabled="busy || !title.trim()">
        <Check :size="15" /></button
      ><button
        type="button"
        aria-label="Отменить переименование"
        @click="renaming = false"
      >
        <X :size="15" />
      </button>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <small v-if="notice" role="status" class="thread-notice">{{
      notice
    }}</small>
    <ProjectChat
      v-if="current"
      :key="current.id"
      :id="id"
      :client="client"
      :thread="current.id"
      :revision="revision"
      :initial-prefs="current.settings"
      :catalog="catalog"
      :saved="saved"
      :root="root"
      :open-file="openFile"
      :in-terminal="!!current.terminal && !current.live"
      :linked="current.linked"
      :open-command="(text) => command(current!.id, current!.linked, text)"
      :open-thread-terminal="() => terminal(current!.id)"
      :open-task="(turn) => terminal(current!.id, turn)"
      :terminal="() => terminal()"
      :changed="changed"
    />
  </section>
</template>

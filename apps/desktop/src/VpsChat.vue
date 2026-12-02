<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { ArrowDown, ArrowUp, MessageSquare } from "@lucide/vue";
import Button from "primevue/button";
import type { PrivateCLI } from "@astralops/protocol";
import { request } from "./vpsRequest";
import {
  clientNames,
  defaultPrefs,
  type AgentPrefs,
  type AgentCatalog,
  type ChangedFile,
  type Turn,
} from "./vpsChatTypes";
import AgentSettings from "./VpsAgentSettings.vue";
import Exchange from "./VpsChatExchange.vue";

const props = defineProps<{
  id: string;
  client: PrivateCLI;
  thread: string;
  revision: number;
  inTerminal: boolean;
  root: string;
  catalog: AgentCatalog;
  initialPrefs?: Partial<AgentPrefs>;
  saved: (prefs: AgentPrefs) => void;
  terminal: () => void;
  openTask: (turn: number) => void;
  changed: (files: ChangedFile[]) => void;
  openFile: (path: string) => void;
}>();
type Page = { items: Turn[]; more: boolean };
type Draft = { text: string; key: string };
const commands = [
  {
    id: "/explain",
    label: "Разобрать код",
    prompt: "Объясни, как работает код, и укажи связанные файлы.",
  },
  {
    id: "/plan",
    label: "Составить план",
    prompt:
      "Предложи план решения по шагам. Дождись моего ответа перед изменением файлов.",
  },
  {
    id: "/review",
    label: "Проверить изменения",
    prompt:
      "Проверь изменения проекта. Укажи возможные ошибки и предложи проверки.",
  },
];
function matchCommand(text: string) {
  const match = /^(\/[a-z]*)(?:\s([\s\S]*))?$/i.exec(text);
  if (!match) return null;
  const prefix = match[1].toLowerCase();
  if (match[2] !== undefined && !commands.some((c) => c.id === prefix))
    return null;
  return { prefix, context: match[2] || "" };
}
// The parent keys this component by workspace, agent and thread.
const base = `/manage/${props.id}/chat/${props.client}/${props.thread}`;
const draftKey = [
  "astralops",
  "draft",
  props.id,
  props.client,
  props.thread,
].join(".");
const newDraft = (text = ""): Draft => ({ text, key: crypto.randomUUID() });
function loadDraft(): Draft {
  try {
    const value = JSON.parse(sessionStorage.getItem(draftKey) || "null");
    if (typeof value?.text === "string" && typeof value?.key === "string")
      return value;
  } catch {
    /* Optional storage. */
  }
  return newDraft();
}
const draft = ref(loadDraft());
watch(
  draft,
  (v) => {
    try {
      if (v.text) sessionStorage.setItem(draftKey, JSON.stringify(v));
      else sessionStorage.removeItem(draftKey);
    } catch {}
  },
  { flush: "sync" },
);
const editor = ref<HTMLTextAreaElement>(),
  scroll = ref<HTMLDivElement>();
const showCommands = ref(false),
  commandIndex = ref(0);
const match = computed(() => matchCommand(draft.value.text));
const choices = computed(() =>
  commands.filter((c) => !match.value || c.id.startsWith(match.value.prefix)),
);
const menu = computed(() => showCommands.value && choices.value.length > 0);
const saving = ref(false),
  editedPrefs = ref<AgentPrefs>();
const prefs = computed(
  () => editedPrefs.value || { ...defaultPrefs, ...props.initialPrefs },
);
const more = ref(false),
  older = ref(false),
  ready = ref(false),
  sending = ref(false);
const turns = shallowRef<Turn[]>([]);
const latest = computed(() => turns.value.at(-1));
const running = computed(() => latest.value?.status === "running");
const awaiting = computed(() => running.value && !!latest.value?.interaction);
const name = computed(() => clientNames[props.client]);
const readError = ref(""),
  sendError = ref("");
const atBottom = ref(true);
const column = ref<HTMLDivElement>();
let contentObserver: ResizeObserver | undefined;
let alive = true,
  lastSync = props.revision,
  stamp = "",
  generation = 0;
let timer: ReturnType<typeof setTimeout>;
let pendingRead: number | undefined;
let lastSnapshot = "";
let pollDelay = 1200;

function fill(event: Event) {
  const text = (event.target as HTMLTextAreaElement).value;
  draft.value = newDraft(text);
  showCommands.value = !!matchCommand(text);
  commandIndex.value = 0;
}
function insertCommand(command: (typeof commands)[number]) {
  const context = match.value ? match.value.context : draft.value.text;
  const text = command.prompt + "\n\n" + context;
  if (text.length > 8000) {
    sendError.value =
      "Шаблон и черновик вместе превышают лимит в 8000 символов.";
    return;
  }
  sendError.value = "";
  draft.value = newDraft(text);
  showCommands.value = false;
  editor.value?.focus();
}
function onKey(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (menu.value && event.key === "Escape") {
    event.preventDefault();
    showCommands.value = false;
    return;
  }
  if (menu.value && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault();
    commandIndex.value =
      (commandIndex.value +
        (event.key === "ArrowDown" ? 1 : -1) +
        choices.value.length) %
      choices.value.length;
    return;
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendOrInsert();
  }
}
function sendOrInsert() {
  if (menu.value)
    insertCommand(choices.value[commandIndex.value] || choices.value[0]);
  else void submit();
}
function toggleMenu() {
  showCommands.value = !menu.value;
  commandIndex.value = 0;
  editor.value?.focus();
}
function closeMenu() {
  showCommands.value = false;
  editor.value?.focus();
}
function jumpQuestion() {
  const card = scroll.value?.querySelector<HTMLElement>(".task-request");
  card?.scrollIntoView({ block: "center" });
  card
    ?.querySelector<HTMLElement>("input,button")
    ?.focus({ preventScroll: true });
}
function trackScroll() {
  const el = scroll.value;
  if (el)
    atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}
function goToLatest() {
  const el = scroll.value;
  if (el) el.scrollTop = el.scrollHeight;
  atBottom.value = true;
}
async function read() {
  const token = generation;
  if (!alive || pendingRead === token || document.hidden) return;
  clearTimeout(timer);
  pendingRead = token;
  const last = latest.value;
  const after = last
    ? last.id -
      (last.status === "running" || lastSync !== props.revision ? 1 : 0)
    : 0;
  try {
    const page = await request<Page>(base + "?after=" + after);
    if (!alive || token !== generation) return;
    lastSync = props.revision;
    if (!last || page.more) more.value = page.more;
    const tailSnapshot = page.items.length
      ? JSON.stringify(page.items.at(-1))
      : "";
    const unchanged = page.items.length === 1 && tailSnapshot === lastSnapshot;
    pollDelay = unchanged ? Math.min(pollDelay + 600, 3600) : 1200;
    if (page.items.length && !unchanged) {
      lastSnapshot = tailSnapshot;
      turns.value =
        !last || page.more
          ? page.items
          : [...turns.value.filter((t) => t.id <= after), ...page.items];
      const tail = page.items[page.items.length - 1];
      const fingerprint = tail.id + "/" + (tail.files[0]?.revision ?? 0);
      if (fingerprint !== stamp) {
        stamp = fingerprint;
        props.changed(tail.files);
      }
      await nextTick();
      if (atBottom.value && scroll.value)
        scroll.value.scrollTop = scroll.value.scrollHeight;
    } else if (!last) props.changed([]);
    ready.value = true;
    readError.value = "";
  } catch (e) {
    if (alive && token === generation) readError.value = String(e);
  } finally {
    if (token === generation) {
      pendingRead = undefined;
      if (alive) timer = setTimeout(read, running.value ? pollDelay : 10000);
    }
  }
}
function refresh() {
  generation++;
  clearTimeout(timer);
  void read();
}
onMounted(() => {
  contentObserver = new ResizeObserver(() => {
    if (atBottom.value) goToLatest();
  });
  if (column.value) contentObserver.observe(column.value);
  void read();
  document.addEventListener("visibilitychange", read);
});
watch(() => props.revision, refresh);
onBeforeUnmount(() => {
  contentObserver?.disconnect();
  alive = false;
  generation++;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", read);
});
async function loadOlder() {
  if (older.value || !turns.value.length) return;
  older.value = true;
  const height = scroll.value?.scrollHeight || 0;
  try {
    const page = await request<Page>(base + "?before=" + turns.value[0].id);
    if (!alive) return;
    atBottom.value = false;
    turns.value = [
      ...page.items.filter((t) => t.id < (turns.value[0]?.id ?? Infinity)),
      ...turns.value,
    ];
    more.value = page.more;
    await nextTick();
    if (scroll.value)
      scroll.value.scrollTop += scroll.value.scrollHeight - height;
  } catch (e) {
    if (alive) readError.value = String(e);
  } finally {
    if (alive) older.value = false;
  }
}
async function savePrefs(next: AgentPrefs) {
  if (saving.value) return;
  saving.value = true;
  editedPrefs.value = next;
  sendError.value = "";
  try {
    const response = await request<{ settings: AgentPrefs }>(
      base + "/settings",
      "POST",
      next,
    );
    if (alive) props.saved(response.settings);
  } catch (e) {
    if (alive) sendError.value = String(e);
  } finally {
    if (alive) {
      editedPrefs.value = undefined;
      saving.value = false;
    }
  }
}
async function submit() {
  if (
    !ready.value ||
    saving.value ||
    props.inTerminal ||
    sending.value ||
    running.value ||
    !draft.value.text.trim()
  )
    return;
  sending.value = true;
  sendError.value = "";
  try {
    await request(base, "POST", {
      request: draft.value.key,
      prompt: draft.value.text.trim(),
      settings: prefs.value,
    });
    if (!alive) return;
    showCommands.value = false;
    draft.value = newDraft();
    atBottom.value = true;
    ready.value = false;
    refresh();
  } catch (e) {
    if (alive) sendError.value = String(e);
  } finally {
    if (alive) sending.value = false;
  }
}
</script>
<template>
  <section class="project-chat" aria-label="Чат проекта">
    <div ref="scroll" class="chat-scroll" @scroll="trackScroll">
      <div ref="column" class="chat-column">
        <button
          v-if="more"
          class="chat-older"
          :disabled="older"
          @click="loadOlder"
        >
          Предыдущие сообщения
        </button>
        <Exchange
          v-for="turn in turns"
          :key="turn.id"
          :turn="turn"
          :id="id"
          :name="name"
          :root="root"
          :open-file="openFile"
          :terminal="terminal"
          :open-task="openTask"
          :base="base"
        />
        <div v-if="!turns.length" class="chat-empty">
          <span class="empty-glyph"><MessageSquare :size="22" /></span>
          <h2>
            {{
              ready
                ? "Что сделаем в проекте?"
                : readError
                  ? "Чат недоступен"
                  : "Загружаем переписку…"
            }}
          </h2>
          <template v-if="ready"
            ><p>Напишите задачу своими словами или начните с шаблона.</p>
            <div v-if="!draft.text" class="chat-starters">
              <Button
                v-for="c in commands"
                :key="c.id"
                type="button"
                size="small"
                variant="outlined"
                severity="secondary"
                @click="insertCommand(c)"
                >{{ c.label }}</Button
              >
            </div></template
          >
        </div>
      </div>
    </div>
    <div v-if="turns.length && !atBottom" class="chat-jump-anchor">
      <button type="button" class="chat-jump" @click="goToLatest">
        <ArrowDown :size="14" /> К последнему сообщению
      </button>
    </div>
    <form class="chat-composer" @submit.prevent="sendOrInsert">
      <p v-if="readError || sendError" role="alert">
        {{ sendError || readError }}
        <button v-if="readError && !sendError" type="button" @click="refresh">
          Обновить переписку
        </button>
      </p>
      <textarea
        ref="editor"
        :aria-describedby="menu ? 'command-hint' : undefined"
        aria-label="Задача агенту"
        :placeholder="
          running
            ? 'Черновик следующего сообщения…'
            : 'Напишите задачу для ' + name + '…'
        "
        :value="draft.text"
        maxlength="8000"
        :disabled="sending"
        rows="2"
        @input="fill"
        @keydown="onKey"
      ></textarea>
      <div
        v-if="menu"
        class="command-list"
        aria-label="Шаблоны задач"
        @keydown.esc="closeMenu"
      >
        <small id="command-hint" aria-live="polite"
          >{{ choices[commandIndex]?.label }} · ↑ ↓ выбрать · Enter вставить ·
          Esc закрыть</small
        >
        <button
          v-for="(c, i) in choices"
          :key="c.id"
          type="button"
          :data-selected="i === commandIndex"
          @click="insertCommand(c)"
        >
          <code>{{ c.id }}</code
          >{{ c.label }}
        </button>
      </div>
      <div v-if="saving || sending" role="status" class="operation-progress">
        <span>{{
          saving ? "Сохраняем настройки агента…" : "Передаём задачу агенту…"
        }}</span
        ><progress
          :aria-label="saving ? 'Сохранение настроек' : 'Отправка задачи'"
        />
      </div>
      <AgentSettings
        :client="client"
        :value="prefs"
        :catalog="catalog"
        :disabled="saving || sending || running"
        @change="savePrefs"
      />
      <div class="composer-bar">
        <Button
          type="button"
          size="small"
          severity="secondary"
          class="command-toggle"
          :aria-expanded="menu"
          title="Вставить шаблон задачи"
          :disabled="sending"
          @click="toggleMenu"
          >/ Команды</Button
        >
        <button
          v-if="awaiting"
          type="button"
          class="jump-question"
          @click="jumpQuestion"
        >
          К вопросу агента ↑
        </button>
        <span v-else-if="inTerminal || running">{{
          inTerminal
            ? "Завершите связанный терминал, чтобы писать в чате"
            : running
              ? "Агент работает · можно писать черновик"
              : name
        }}</span>
        <small v-if="draft.text.length >= 7200" class="draft-count"
          >{{ draft.text.length }} / 8000</small
        >
        <small
          v-else
          title="Enter отправляет сообщение, Shift+Enter добавляет строку"
          >Shift+Enter · новая строка</small
        >
        <Button
          type="submit"
          size="small"
          class="chat-send"
          :aria-label="menu ? 'Вставить шаблон' : 'Отправить задачу'"
          :title="menu ? 'Вставить шаблон · Enter' : 'Отправить задачу · Enter'"
          :disabled="
            sending ||
            (!menu &&
              (!ready || saving || inTerminal || running || !draft.text.trim()))
          "
          ><ArrowUp :size="16" /><span>{{
            menu ? "Вставить" : sending ? "Отправляем…" : "Отправить"
          }}</span></Button
        >
      </div>
    </form>
  </section>
</template>

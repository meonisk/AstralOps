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
import { ArrowDown, ArrowUp, MessageSquare, TerminalSquare, TextQuote, X } from "@lucide/vue";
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
import { cliNames, commandDescription, slashInput } from "./vpsCliCommands";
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
  openThreadTerminal: () => void;
  linked: boolean;
  openCommand: (text: string) => Promise<void>;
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
const composer = ref<HTMLFormElement>();
const settingsOpen = ref(false);
const showCommands = ref(false),
  commandIndex = ref(0);
const browsingCli = ref(false);
const filter = ref("");
const searchBox = ref<HTMLInputElement>();
const openingCommand = ref(false);
const slash = computed(() => slashInput(draft.value.text));
const cliOptions = computed(() => {
  const prefix = filter.value.replace(/^\//, "").trim().toLowerCase();
  const available = new Set([...(props.catalog.commands || []), ...cliNames(props.client)]);
  const names = [...available].filter(n => n.toLowerCase().includes(prefix) ||
    (!!prefix && commandDescription(props.client, "/" + n).toLowerCase().includes(prefix))).sort();
  const exact = names.indexOf(prefix);
  if (exact > 0) {
    names.splice(exact, 1);
    names.unshift(prefix);
  }
  const options = names.map(n => "/" + n);
  if (prefix && /^[a-z0-9_:-]+$/.test(prefix) && !names.length) options.push("/" + prefix);
  if (!prefix) options.unshift("/");
  return options;
});
const choices = computed(() => browsingCli.value ? cliOptions.value : commands.map(c => c.id));
const menu = computed(() => showCommands.value);
const selectedChoice = computed(() => choices.value[commandIndex.value]);
const optionsList = ref<HTMLDivElement>();
function describe(id: string) {
  return browsingCli.value ? commandDescription(props.client, id) : commands.find(c => c.id === id)?.prompt || "";
}
function revealChoice(index: number) {
  commandIndex.value = index;
  const list = optionsList.value;
  const row = list?.children[index] as HTMLElement | undefined;
  if (!list || !row) return;
  const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  if (offset < 0) list.scrollTop += offset;
  else if (offset + row.offsetHeight > list.clientHeight) list.scrollTop += offset + row.offsetHeight - list.clientHeight;
}
watch(choices, () => { revealChoice(0); }, {flush: "post"});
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

const canSend = computed(() => ready.value && !saving.value && !sending.value &&
  !props.inTerminal && !running.value && !!draft.value.text.trim());

function dismissPanels(event: PointerEvent) {
  if (composer.value && !composer.value.contains(event.target as Node)) {
    settingsOpen.value = false;
    showCommands.value = false;
  }
}
function toggleSettings() {
  settingsOpen.value = !settingsOpen.value;
  showCommands.value = false;
}
function escapePanel(event: Event) {
  if (!settingsOpen.value && !menu.value) return;
  event.preventDefault();
  if (settingsOpen.value) composer.value?.querySelector<HTMLButtonElement>(".settings-toggle")?.focus();
  else editor.value?.focus();
  settingsOpen.value = false;
  showCommands.value = false;
}
function fill(event: Event) {
  const text = (event.target as HTMLTextAreaElement).value;
  draft.value = newDraft(text);
  settingsOpen.value = false;
  browsingCli.value = !!slash.value;
  showCommands.value = browsingCli.value;
  filter.value = slash.value?.[1] || "";
  commandIndex.value = 0;
}
function insertCommand(command: (typeof commands)[number]) {
  const context = draft.value.text;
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
  if (menu.value && choices.value.length) {
    const last = choices.value.length - 1;
    const step = Math.max(1, Math.floor((optionsList.value?.clientHeight || 180) /
      (optionsList.value?.firstElementChild?.getBoundingClientRect().height || 36)));
    let index = commandIndex.value;
    switch (event.key) {
      case "ArrowDown": index = (index + 1) % (last + 1); break;
      case "ArrowUp": index = (index + last) % (last + 1); break;
      case "PageDown": index = Math.min(last, index + step); break;
      case "PageUp": index = Math.max(0, index - step); break;
      default: index = -1;
    }
    if (index >= 0) {
      event.preventDefault();
      revealChoice(index);
      if (optionsList.value?.contains(event.target as Node))
        (optionsList.value.children[index] as HTMLElement)?.focus({ preventScroll:true });
      return;
    }
  }
  if (event.target instanceof HTMLButtonElement) return;
  if (event.key === "Enter" && !event.shiftKey && (menu.value || canSend.value)) {
    event.preventDefault();
    sendOrInsert();
  }
}
async function selectChoice(id: string) {
  if (!browsingCli.value) {
    const template = commands.find(c => c.id === id);
    if (template) insertCommand(template);
    return;
  }
  if (running.value || sending.value || openingCommand.value) return;
  const args = slash.value?.[2];
  const text = args && id === "/" + slash.value?.[1] ? id + " " + args : id;
  openingCommand.value = true;
  try {
    await props.openCommand(text);
  } finally {
    openingCommand.value = false;
  }
}
function sendOrInsert() {
  if (menu.value) {
    if (selectedChoice.value) void selectChoice(selectedChoice.value);
  } else if (slash.value) {
    showCommands.value = browsingCli.value = true;
    filter.value = slash.value[1];
    commandIndex.value = 0;
  } else void submit();
}
function toggleMenu(cli: boolean) {
  const close = menu.value && browsingCli.value === cli;
  settingsOpen.value = false;
  browsingCli.value = cli;
  showCommands.value = !close;
  commandIndex.value = 0;
  filter.value = slash.value?.[1] || "";
  nextTick(() => (cli && !close ? searchBox.value : editor.value)?.focus());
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
  document.addEventListener("pointerdown", dismissPanels);
  contentObserver = new ResizeObserver(() => {
    if (atBottom.value) goToLatest();
  });
  if (column.value) contentObserver.observe(column.value);
  void read();
  document.addEventListener("visibilitychange", read);
});
watch(() => props.revision, refresh);
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", dismissPanels);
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
  if (!canSend.value) return;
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
    <form ref="composer" class="chat-composer" aria-label="Сообщение агенту"
      @submit.prevent="sendOrInsert" @keydown.esc="escapePanel">
      <p v-if="readError || sendError" role="alert">
        {{ sendError || readError }}
        <button v-if="readError && !sendError" type="button" @click="refresh">
          Обновить переписку
        </button>
      </p>
      <div v-if="inTerminal || running" id="composer-state" class="composer-state" role="status">
        <TerminalSquare v-if="inTerminal" :size="16" /><MessageSquare v-else :size="16" />
        <div><strong>{{ inTerminal ? "Переписка открыта в терминале" : awaiting ? "Агент ждёт ответа" : name + " выполняет задачу" }}</strong>
          <p>{{ inTerminal ? "Чтобы отправить черновик, завершите сеанс в терминале." : awaiting ? "Ответьте на вопрос, чтобы агент продолжил работу." : "Следующее сообщение можно подготовить здесь." }}</p>
        </div>
      </div>
      <textarea
        ref="editor"
        :aria-describedby="[inTerminal || running ? 'composer-state' : '', menu ? 'command-hint' : ''].filter(Boolean).join(' ') || undefined"
        aria-label="Задача агенту"
        :placeholder="
          running || inTerminal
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
        id="composer-templates"
        class="command-list composer-panel"
        :aria-label="browsingCli ? 'Команды ' + name : 'Шаблоны задач'">
        <div class="palette-head">
          <strong>{{ browsingCli ? "Команды " + name : "Шаблоны задач" }}</strong>
          <span v-if="choices.length">{{ commandIndex + 1 }} / {{ choices.length }}</span>
          <button type="button" class="palette-close" aria-label="Закрыть список" @click="escapePanel"><X :size="15" /></button>
        </div>
        <input v-if="browsingCli" ref="searchBox" v-model="filter" type="search" aria-label="Найти команду CLI"
          placeholder="Название или действие…" aria-controls="command-options" @keydown="onKey" />
        <div ref="optionsList" id="command-options" class="command-options" @keydown="onKey">
          <button v-for="(id, i) in choices" :key="id" type="button" :data-selected="i === commandIndex"
            :title="describe(id)" @pointermove="commandIndex = i" @focus="commandIndex = i"
            :disabled="browsingCli && (running || sending || openingCommand)" @click="selectChoice(id)">
            <code>{{ id }}</code><span>{{ browsingCli ? describe(id) : commands[i]?.label }}</span>
          </button>
          <small v-if="!choices.length">Команды не найдены.</small>
        </div>
        <div class="palette-detail" id="command-hint" aria-live="polite">
          <template v-if="selectedChoice"><strong>{{ selectedChoice }}</strong> {{ describe(selectedChoice) }}</template>
          <small v-if="browsingCli && (running || !linked)">{{ running ? "Дождитесь завершения текущей задачи." : "Команда откроется в новом терминале проекта." }}</small>
        </div>
      </div>
      <div v-if="saving || sending" role="status" class="operation-progress">
        <span>{{
          saving ? "Сохраняем настройки агента…" : "Передаём задачу агенту…"
        }}</span
        ><progress
          :aria-label="saving ? 'Сохранение настроек' : 'Отправка задачи'"
        />
      </div>
      <div class="composer-bar">
        <AgentSettings
          :client="client" :value="prefs" :catalog="catalog" :open="settingsOpen"
          :disabled="saving || sending || running"
          @toggle="toggleSettings" @change="savePrefs"
        />
        <button type="button" class="composer-tool" aria-controls="composer-templates" :aria-expanded="menu && browsingCli"
          :disabled="sending" @click="toggleMenu(true)"><TerminalSquare :size="16" /> Команды</button>
        <button type="button" class="composer-tool command-toggle" aria-controls="composer-templates"
          :aria-expanded="menu && !browsingCli" title="Шаблоны задач" :disabled="sending" @click="toggleMenu(false)">
          <TextQuote :size="16" /> Шаблоны
        </button>
        <div class="composer-submit">
          <small v-if="draft.text.length >= 7200" class="draft-count">{{ draft.text.length }} / 8000</small>
          <button v-if="inTerminal && !menu" type="button" class="composer-action" @click="openThreadTerminal">
            <TerminalSquare :size="16" /> Открыть терминал
          </button>
          <button v-else-if="awaiting && !menu" type="button" class="composer-action" @click="jumpQuestion">
            <ArrowUp :size="16" /> К вопросу
          </button>
          <button v-else type="submit" class="composer-action" :aria-label="menu ? (browsingCli ? 'Открыть команду в CLI' : 'Вставить шаблон') : 'Отправить'" :disabled="sending || (menu ? !selectedChoice || (browsingCli && (running || openingCommand)) : !canSend)"
            :title="menu ? (browsingCli ? 'Открыть команду в CLI' : 'Вставить шаблон · Enter') : 'Enter — отправить, Shift+Enter — новая строка'">
            <ArrowUp :size="16" /><span>{{ menu ? (browsingCli ? "В CLI" : "Вставить") : sending ? "Отправляем…" : "Отправить" }}</span>
          </button>
        </div>
      </div>
    </form>
  </section>
</template>

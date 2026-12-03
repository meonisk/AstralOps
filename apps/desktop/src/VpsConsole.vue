<script setup lang="ts">
import {
  ref,
  shallowRef,
  computed,
  watchEffect,
  watch,
  onMounted,
  onBeforeUnmount,
  defineAsyncComponent,
  nextTick,
} from "vue";
import {
  CircleHelp,
  LogOut,
  Plus,
  Square,
  X,
  Box,
  Download,
  FileCode2,
  FolderClosed,
  History,
  LockKeyhole,
  MessageSquare,
  PanelLeft,
  Search,
  Server,
  TerminalSquare,
  Waypoints,
} from "@lucide/vue";
import type {
  PrivateCLI,
  WorkbenchState,
  Workspace,
} from "@astralops/protocol";
import { createLocalCoreClient } from "./api";
import Connect from "./VpsConnect.vue";
import ProjectTools from "./VpsProjectTools.vue";
import ProjectHistory from "./ProjectHistory.vue";
import FileTree from "./FileTree.vue";
import FilePreview from "./FilePreview.vue";
import Conversations from "./VpsConversations.vue";
import { clientNames as clients, type ChangedFile } from "./vpsChatTypes";
import { request } from "./vpsRequest";

const TerminalTab = defineAsyncComponent(() => import("./VpsTerminal.vue"));
const hosted = location.protocol === "https:",
  hostname = location.hostname;
const token = hosted
  ? null
  : new URLSearchParams(location.hash.slice(1)).get("token") ||
    sessionStorage.getItem("astralops-vps");
if (location.hash) history.replaceState(null, "", location.pathname);
if (token) sessionStorage.setItem("astralops-vps", token);
const api = createLocalCoreClient(
  {
    host: hostname,
    port: Number(location.port) || 80,
    token: token || "",
    pid: 0,
  },
  hosted ? location.origin : undefined,
);
type Pane = "chat" | "terminal" | "file" | "settings" | "history";
type FileTab = "file" | "history";
type View = {
  project: string;
  file: string;
  fileTab: FileTab;
  pane: Pane;
  terminal: string;
  client: PrivateCLI;
};
const viewKey = "astralops.lastView.v1";
function loadView(): View {
  const empty: View = {
    project: "",
    file: "",
    fileTab: "file",
    terminal: "",
    pane: hosted ? "chat" : "terminal",
    client: "codex",
  };
  try {
    const v = JSON.parse(localStorage.getItem(viewKey) || "null");
    if (v && typeof v.project === "string" && Object.hasOwn(clients, v.client))
      return {
        ...empty,
        ...v,
        pane: empty.pane,
        fileTab: v.fileTab === "history" ? "history" : "file",
      };
  } catch {}
  return empty;
}
const initial = loadView(),
  chosen = ref(initial.project),
  client = ref(initial.client),
  selectedTab = ref(initial.terminal),
  file = ref(initial.file),
  fileTab = ref(initial.fileTab),
  pane = ref(initial.pane);
const guide = ref<HTMLDialogElement>(),
  search = ref<HTMLInputElement>();
const sidebar = ref(!matchMedia("(max-width:720px)").matches),
  sidebarWidth = ref(280);
function resizeSidebar(n: number) {
  sidebarWidth.value = Math.min(540, Math.max(220, Math.round(n)));
}
try {
  resizeSidebar(Number(localStorage.getItem("astralops-sidebar-width")) || 280);
} catch {}
watch(sidebarWidth, (w) => {
  try {
    localStorage.setItem("astralops-sidebar-width", String(w));
  } catch {}
});
const state = shallowRef<WorkbenchState | null>(null),
  query = ref(""),
  adding = ref(false),
  busy = ref(false),
  error = ref(""),
  syncError = ref(""),
  operation = ref(""),
  revision = ref(0);
type Task = {
  id: number;
  workspace: string;
  client: PrivateCLI;
  thread: string;
  title: string;
  summary: string;
  stamp: string;
  status: "running" | "waiting" | "done" | "failed";
};
const tasks = computed(
  () =>
    (state.value as (WorkbenchState & { tasks?: Task[] }) | null)?.tasks || [],
);
const activeCount = computed(
  () =>
    tasks.value.filter((t) => t.status === "running" || t.status === "waiting")
      .length,
);
const taskLabels = {
  running: "Выполняется",
  waiting: "Нужен ответ",
  done: "Завершена",
  failed: "Ошибка",
};
const taskDialog = ref<HTMLDialogElement>();
const chatNavigation = ref(0);
const requestedThread = ref("");
function openTaskChat(task: Task) {
  selectProject(task.workspace);
  selectClient(task.client);
  requestedThread.value = task.thread;
  chatNavigation.value++;
  taskDialog.value?.close();
}
const projects = computed(() =>
  Object.values(state.value?.workspaces || {}).filter(
    (ws) => ws.target === "ssh",
  ),
);
const project = computed(
  () =>
    projects.value.find((ws) => ws.id === chosen.value) ||
    projects.value.find((ws) => ws.name === "Первый проект") ||
    projects.value[0],
);
const filtered = computed(() =>
  projects.value.filter((ws) =>
    ws.name
      .toLocaleLowerCase()
      .includes(query.value.trim().toLocaleLowerCase()),
  ),
);
type ExtendedWorkspace = Workspace & {
  machine?: string;
  resource_mode?: string;
  root?: string;
};
function source(ws: ExtendedWorkspace) {
  const names: Record<string, string> = {
    folder: "папка",
    vm: "виртуальная машина",
    host: "хост",
    container: "контейнер",
    ssh: "SSH-проект",
  };
  return (
    [ws.machine, names[ws.resource_mode || ""]].filter(Boolean).join(" · ") ||
    "SSH-проект"
  );
}
const root = computed(
  () => (project.value as ExtendedWorkspace | undefined)?.root || "/workspace",
);
const allTabs = computed(() =>
  Object.values(state.value?.terminal_tabs || {}).filter(
    (t) => t.status === "open" && Object.hasOwn(clients, t.shell || ""),
  ),
);
const tabs = computed(() =>
  allTabs.value.filter((t) => t.workspace_id === project.value?.id),
);
const returnTarget = ref<{
  project: string;
  term: string;
  client: PrivateCLI;
  thread: string;
}>();
const fromTask = computed(() =>
  returnTarget.value?.project === project.value?.id &&
  returnTarget.value?.term === selectedTab.value
    ? returnTarget.value
    : undefined,
);
type Tab = (typeof allTabs.value)[number] & {
  chat_thread?: string;
  terminal_role?: string;
  chat_title?: string;
};
const tab = computed<Tab | undefined>(
  () =>
    tabs.value.find((t) => t.terminal_id === selectedTab.value) ||
    (fromTask.value ? undefined : tabs.value.at(-1)),
);
const taskFiles = ref<ChangedFile[]>([]);
function changed(files: ChangedFile[]) {
  taskFiles.value = files;
  if (files.length)
    window.dispatchEvent(
      new CustomEvent("astralops:chat-edits", { detail: project.value?.id }),
    );
}
function selectClient(c: PrivateCLI) {
  requestedThread.value = "";
  taskFiles.value = [];
  client.value = c;
}
function closeMobile() {
  if (matchMedia("(max-width:720px)").matches) sidebar.value = false;
}
const remembered = new Map<
  string,
  { file: string; tab: FileTab; terminal: string }
>();
function selectProject(id: string) {
  requestedThread.value = "";
  closeMobile();
  if (project.value)
    remembered.set(project.value.id, {
      file: file.value,
      tab: fileTab.value,
      terminal: tab.value?.terminal_id || "",
    });
  const old = remembered.get(id);
  chosen.value = id;
  file.value = old?.file || "";
  fileTab.value = old?.tab || "file";
  pane.value = hosted ? "chat" : "terminal";
  selectedTab.value = old?.terminal || "";
  taskFiles.value = [];
  error.value = "";
  adding.value = false;
}
function openFile(path: string, mode: FileTab = "file") {
  closeMobile();
  file.value = path;
  fileTab.value = mode;
  pane.value = "file";
  adding.value = false;
}
watchEffect(() => {
  if (!project.value || !hosted) return;
  try {
    localStorage.setItem(
      viewKey,
      JSON.stringify({
        project: project.value.id,
        file: file.value,
        fileTab: fileTab.value,
        pane: pane.value,
        terminal: tab.value?.terminal_id || "",
        client: client.value,
      }),
    );
  } catch {}
});
function keyboard(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    sidebar.value = true;
    nextTick(() => search.value?.focus());
  }
}
function ownerError(e: Event) {
  error.value = String((e as CustomEvent).detail);
}
let timer: ReturnType<typeof setTimeout>,
  alive = true,
  reading = false,
  snapshotVersion = 0;
async function refresh() {
  if (reading || document.hidden || (!token && !hosted)) return;
  clearTimeout(timer);
  reading = true;
  const version = snapshotVersion;
  try {
    const result = await api.workbench();
    if (alive && version === snapshotVersion) {
      state.value = result;
      syncError.value = "";
    }
  } catch (e) {
    if (alive) syncError.value = String(e);
  } finally {
    reading = false;
    if (alive) timer = setTimeout(refresh, 5000);
  }
}
onMounted(() => {
  window.addEventListener("keydown", keyboard);
  window.addEventListener("astralops:folder-error", ownerError);
  document.addEventListener("visibilitychange", refresh);
  void refresh();
});
onBeforeUnmount(() => {
  alive = false;
  clearTimeout(timer);
  window.removeEventListener("keydown", keyboard);
  window.removeEventListener("astralops:folder-error", ownerError);
  document.removeEventListener("visibilitychange", refresh);
});
function returnToChat() {
  if (!project.value) return;
  const t = tab.value;
  const target =
    fromTask.value ||
    (t?.chat_thread
      ? { client: t.shell as PrivateCLI, thread: t.chat_thread }
      : undefined);
  if (target) {
    try {
      localStorage.setItem(
        "astralops.conversation." + project.value.id + "." + target.client,
        target.thread,
      );
    } catch {}
    client.value = target.client;
  }
  pane.value = "chat";
}
const commandDraft = ref<{ project: string; term: string; text: string }>();
async function openCommand(thread: string, linked: boolean, text: string) {
  const prior = returnTarget.value;
  if (!linked && prior?.thread === thread && prior.project === project.value?.id &&
      prior.client === client.value && tabs.value.some(t => t.terminal_id === prior.term)) {
    commandDraft.value = { project: prior.project, term:prior.term, text };
    selectedTab.value = prior.term;
    pane.value = "terminal";
    return;
  }
  await launch(linked, thread, undefined, text);
}
async function launch(resume = false, thread?: string, turn?: number, command?: string) {
  const ws = project.value,
    c = client.value;
  if (!ws || busy.value) return;
  busy.value = true;
  error.value = "";
  operation.value = turn
    ? "Подключаемся к выполняющейся задаче…"
    : "Готовим сеанс " + clients[c] + "…";
  try {
    if (!resume) {
      await api.connectWorkspace(ws.id);
      operation.value = "Запускаем " + clients[c] + "…";
    }
    const result = resume
      ? await request<{ terminal_id: string }>(
          thread
            ? "/manage/" +
                ws.id +
                "/chat/" +
                c +
                "/" +
                thread +
                (turn ? "/live-terminal" : "/terminal")
            : "/manage/" + ws.id + "/resume/" + c,
          "POST",
          turn ? { turn: String(turn) } : undefined,
        )
      : await api.terminal.createWorkspaceTerminal(ws.id, c);
    if (thread)
      returnTarget.value = {
        project: ws.id,
        term: result.terminal_id,
        thread,
        client: c,
      };
    commandDraft.value = command ? { project: ws.id, term: result.terminal_id, text: command } : undefined;
    selectedTab.value = result.terminal_id;
    pane.value = "terminal";
    const snapshot = await api.workbench();
    snapshotVersion++;
    state.value = snapshot;
  } catch (e) {
    error.value = String(e);
  } finally {
    operation.value = "";
    busy.value = false;
  }
}
async function stop() {
  if (!project.value || !tab.value || busy.value) return;
  const workspaceId = project.value.id;
  const closingTab = tab.value;
  busy.value = true;
  error.value = "";
  try {
    await api.terminal.closeWorkspaceTerminal(
      workspaceId,
      closingTab.terminal_id,
    );
    const snapshot = await api.workbench();
    if (closingTab.terminal_role === "conversation" && pane.value === "terminal" &&
        project.value?.id === workspaceId && tab.value?.terminal_id === closingTab.terminal_id) {
      returnToChat();
    }
    snapshotVersion++;
    state.value = snapshot;
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
function created(ws: Workspace) {
  if (state.value) {
    snapshotVersion++;
    state.value = {
      ...state.value,
      workspaces: { ...state.value.workspaces, [ws.id]: ws },
    };
  }
  selectProject(ws.id);
}
async function createLocal(e: Event) {
  const data = new FormData(e.target as HTMLFormElement);
  busy.value = true;
  error.value = "";
  try {
    created(
      await api.createWorkspace({
        target: "ssh",
        name: String(data.get("name")).trim(),
        ssh: {
          endpoint: String(data.get("endpoint")).trim(),
          port: Number(data.get("port")),
          remote_cwd: String(data.get("cwd")).trim(),
        },
      }),
    );
  } catch (err) {
    error.value = String(err);
  } finally {
    busy.value = false;
  }
}
function drag(e: PointerEvent) {
  if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId))
    resizeSidebar(e.clientX);
}
</script>
<template>
  <main class="vps-console">
    <header>
      <span class="app-wordmark"><Waypoints :size="20" /> AstralOps</span>
      <button
        class="sidebar-toggle"
        aria-label="Панель проектов"
        :title="sidebar ? 'Скрыть панель проектов' : 'Показать панель проектов'"
        :aria-expanded="sidebar"
        aria-controls="project-navigation"
        @click="sidebar = !sidebar"
      >
        <PanelLeft :size="17" />
      </button>
      <small class="server-address"
        ><Server :size="14" /> VPS · {{ hostname }}</small
      ><astral-appearance />
      <button
        v-if="hosted"
        class="tasks-toggle"
        aria-label="Задачи VPS"
        title="Открыть задачи всех проектов"
        @click="
          taskDialog?.showModal();
          refresh();
        "
      >
        Задачи{{ activeCount ? " · " + activeCount : "" }}
      </button>
      <button
        class="header-icon"
        aria-label="Как работать в AstralOps"
        title="Как работать в AstralOps"
        @click="guide?.showModal()"
      >
        <CircleHelp :size="17" />
      </button>
      <form v-if="hosted" action="/logout" method="post">
        <button class="logout-btn" aria-label="Выйти из панели" title="Выйти из панели на этом устройстве">
          <LogOut :size="14" /><span class="logout-label">Выйти</span>
        </button>
      </form>
    </header>
    <dialog
      ref="taskDialog"
      class="workspace-guide task-dialog"
      aria-labelledby="task-list-title"
      @click.self="taskDialog?.close()"
    >
      <div class="guide-content">
        <div class="side-heading">
          <h2 id="task-list-title">Задачи VPS</h2>
          <button
            aria-label="Закрыть список задач"
            @click="taskDialog?.close()"
          >
            <X :size="17" />
          </button>
        </div>
        <p v-if="syncError" role="alert">
          Связь с VPS потеряна. Показаны последние полученные данные.
          <button @click="refresh">Обновить</button>
        </p>
        <p v-else-if="!state" role="status">
          <progress aria-label="Получаем задачи" /> Получаем задачи…
        </p>
        <p v-else-if="!tasks.length">
          Задач пока нет. Отправьте сообщение агенту в чате проекта.
        </p>
        <ul>
          <li v-for="task in tasks" :key="task.id">
            <button :disabled="busy" @click="openTaskChat(task)">
              <strong>{{ task.summary || task.title }}</strong>
              <small
                >{{ state?.workspaces[task.workspace]?.name }} ·
                {{ clients[task.client] }} · {{ task.title }} ·
                {{ new Date(task.stamp).toLocaleString("ru") }}</small
              >
              <span>{{ taskLabels[task.status] }}</span
              ><progress
                v-if="task.status === 'running'"
                aria-label="Агент выполняет задачу"
              />
            </button>
          </li>
        </ul>
      </div>
    </dialog>
    <dialog
      ref="guide"
      class="workspace-guide"
      aria-labelledby="guide-title"
      @click.self="guide?.close()"
    >
      <div class="guide-content">
        <div class="side-heading">
          <h2 id="guide-title">Как работать в AstralOps</h2>
          <button aria-label="Закрыть справку" @click="guide?.close()">
            <X :size="17" />
          </button>
        </div>
        <dl>
          <dt><FolderClosed :size="16" />Проекты</dt>
          <dd>
            Выберите проект слева. Ctrl+K переводит фокус в поиск. Потяните
            границу панели, чтобы увидеть длинные имена.
          </dd>
          <dt><FileCode2 :size="16" />Файлы проекта</dt>
          <dd>
            Название папки раскрывает ветку, стрелка справа открывает папку
            отдельно. Щелчок по файлу с меткой открывает разницу. «Содержимое»
            показывает текущий текст.
          </dd>
          <dt><MessageSquare :size="16" />Чаты</dt>
          <dd>
            Выберите агента и переписку над сообщениями. «Новый чат» начинает
            отдельный разговор. На вопрос или запрос разрешения ответьте в
            карточке агента. «Этот чат в CLI» открывает сохранённый разговор в
            терминале.
          </dd>
          <dt><History :size="16" />Изменения файлов</dt>
          <dd>
            Открывает журнал всего проекта. Чтобы оставить в дереве только пути
            с правками, выберите «Изменённые» над деревом.
          </dd>
          <dt><TerminalSquare :size="16" />Терминалы</dt>
          <dd>
            Кнопка «Ответить в терминале задачи» открывает ожидающий запрос
            агента. После ответа нажмите «Вернуться в чат». Для самостоятельной
            работы с CLI выберите «Новый приватный сеанс».
          </dd>
          <dt><Box :size="16" />Файлы и окружение</dt>
          <dd>
            Здесь доступны действия для ресурса проекта. У контейнера на VPS
            можно управлять запуском и загружать файлы, у общей папки — открыть
            управление на предоставляющем ПК.
          </dd>
        </dl>
      </div>
    </dialog>
    <p v-if="!token && !hosted">
      Откройте консоль с компьютера командой open-ui.py с SSH-алиасом сервера.
    </p>
    <div
      v-else
      class="workbench-grid"
      :data-sidebar="sidebar"
      :style="{ '--sidebar-width': sidebarWidth + 'px' }"
    >
      <aside id="project-navigation" class="project-sidebar" :hidden="!sidebar">
        <div class="side-heading">
          <h2>Проекты</h2>
          <button
            :disabled="busy"
            @click="
              adding = true;
              closeMobile();
            "
          >
            <Plus :size="14" /> Создать проект
          </button>
        </div>
        <label class="project-search"
          ><Search :size="16" /><input
            ref="search"
            v-model="query"
            type="search"
            aria-label="Найти проект"
            placeholder="Найти проект"
          /><kbd>Ctrl K</kbd></label
        >
        <nav aria-label="Проекты">
          <small v-if="state && !filtered.length">{{
            projects.length
              ? "По вашему запросу проектов нет"
              : "Проектов пока нет"
          }}</small>
          <button
            v-for="ws in filtered"
            :key="ws.id"
            :disabled="busy"
            :aria-current="project?.id === ws.id ? 'page' : undefined"
            @click="selectProject(ws.id)"
          >
            <span class="project-row-name"
              ><FolderClosed :size="15" />{{ ws.name }}</span
            ><small
              >{{ source(ws) }} ·
              {{
                allTabs.some((t) => t.workspace_id === ws.id)
                  ? "Терминалов · " +
                    allTabs.filter((t) => t.workspace_id === ws.id).length
                  : "Без терминалов"
              }}</small
            >
          </button>
        </nav>
        <FileTree
          v-if="hosted && project"
          :key="project.id"
          :id="project.id"
          :revision="revision"
          :task-files="taskFiles"
          :agent-name="clients[client]"
          :root="root"
          :selected="pane === 'file' ? file : ''"
          :visible="sidebar"
          @choose="openFile"
        />
        <a v-if="hosted" href="/download/windows"
          ><Download :size="14" /> Скачать клиент для другого ПК</a
        >
      </aside>
      <div
        v-if="sidebar"
        role="separator"
        aria-label="Ширина панели файлов"
        aria-orientation="vertical"
        :aria-valuenow="sidebarWidth"
        aria-valuemin="220"
        aria-valuemax="540"
        tabindex="0"
        class="sidebar-divider"
        title="Перетащите для изменения ширины"
        @pointerdown="
          ($event.currentTarget as HTMLElement).setPointerCapture(
            $event.pointerId,
          )
        "
        @pointermove="drag"
        @dblclick="resizeSidebar(280)"
        @keydown.left.prevent="resizeSidebar(sidebarWidth - 16)"
        @keydown.right.prevent="resizeSidebar(sidebarWidth + 16)"
      ></div>
      <article class="project-main" :data-pane="adding ? 'setup' : pane">
        <div v-if="project && !adding" class="project-title">
          <div>
            <h1>{{ project.name }}</h1>
            <small>Окружение · {{ source(project) }}</small>
          </div>
          <button
            v-if="hosted"
            class="open-terminal"
            :disabled="busy"
            :aria-pressed="pane === 'terminal'"
            @click="
              pane = 'terminal';
              if (!tabs.length) launch(true);
            "
          >
            <TerminalSquare :size="15" /> Терминалы{{
              tabs.length ? " · " + tabs.length : ""
            }}
          </button>
        </div>
        <Connect
          v-if="adding && hosted"
          :projects="projects"
          @cancel="adding = false"
          @done="created"
        />
        <form
          v-else-if="adding"
          class="project-form"
          @submit.prevent="createLocal"
        >
          <h2>Новый SSH-проект</h2>
          <label>Имя проекта<input name="name" autofocus required /></label
          ><label
            >SSH-алиас или адрес<input
              name="endpoint"
              placeholder="astral-workspace"
              required /></label
          ><label
            >Порт<input
              name="port"
              type="number"
              value="22"
              min="1"
              max="65535"
              required /></label
          ><label
            >Удалённый каталог<input
              name="cwd"
              value="/workspace"
              pattern="/.*"
              required
          /></label>
          <div>
            <button :disabled="busy">Создать</button>
            <button type="button" @click="adding = false">Отмена</button>
          </div>
        </form>
        <template v-else-if="project">
          <nav class="view-tabs" aria-label="Раздел проекта">
            <button
              v-if="hosted"
              :aria-pressed="pane === 'chat'"
              @click="pane = 'chat'"
            >
              <MessageSquare :size="15" /> Чат
            </button>
            <button
              v-else
              :aria-pressed="pane === 'terminal'"
              @click="pane = 'terminal'"
            >
              <TerminalSquare :size="15" /> Терминалы · {{ tabs.length }}
            </button>
            <button
              v-if="hosted"
              aria-label="Изменения файлов" :aria-pressed="pane === 'history'"
              @click="pane = 'history'"
            >
              <History :size="15" /><span>Изменения<span class="tab-extra"> файлов</span></span>
            </button>
            <button
              v-if="file"
              :aria-pressed="pane === 'file'"
              @click="pane = 'file'"
            >
              <FileCode2 :size="15" /> Файл · {{ file.split("/").pop() }}
            </button>
            <button
              v-if="hosted"
              aria-label="Файлы и окружение" :aria-pressed="pane === 'settings'"
              @click="pane = 'settings'"
            >
              <Box :size="15" /><span class="tab-wide">Файлы и окружение</span><span class="tab-short">Окружение</span>
            </button>
          </nav>
          <Conversations
            v-if="pane === 'chat' && hosted"
            :key="project.id + ':' + client + ':' + chatNavigation"
            :requested-thread="requestedThread"
            @vue:mounted="requestedThread = ''"
            :id="project.id"
            :client="client"
            :select-client="selectClient"
            :root="root"
            :open-file="openFile"
            :changed="changed"
            :command="openCommand"
            :terminal="(thread, turn) => launch(true, thread, turn)"
          />
          <ProjectHistory
            v-if="pane === 'history'"
            :key="project.id"
            :id="project.id"
          />
          <ProjectTools
            v-if="pane === 'settings'"
            :key="project.id"
            :id="project.id"
            @changed="revision++"
          />
          <FilePreview
            v-if="pane === 'file' && file"
            :key="project.id + ':' + file"
            :id="project.id"
            :root="root"
            :path="file"
            :tab="fileTab"
            @set-tab="fileTab = $event"
          />
          <div v-if="pane === 'terminal'" class="console-controls">
            <button v-if="hosted" @click="returnToChat">
              <MessageSquare :size="15" /> Вернуться в чат
            </button>
            <label
              >Агент<select
                :value="client"
                @change="
                  selectClient(
                    ($event.target as HTMLSelectElement).value as PrivateCLI,
                  )
                "
                :disabled="busy"
              >
                <option v-for="(n, c) in clients" :key="c" :value="c">
                  {{ n }}
                </option>
              </select></label
            >
            <button class="launch" @click="launch()" :disabled="busy">
              <LockKeyhole :size="15" /> Новый приватный сеанс
            </button>
          </div></template
        >
        <p v-if="operation" role="status">
          <progress :aria-label="operation" /> {{ operation }}
        </p>
        <p v-if="error || syncError" role="alert">{{ error || syncError }}</p>
        <section
          v-if="!adding && pane === 'terminal' && project"
          class="console-terminal"
        >
          <div class="console-tabs">
            <strong>Открытые сеансы</strong>
            <button
              v-for="(t, i) in tabs"
              :key="t.terminal_id"
              :aria-pressed="tab?.terminal_id === t.terminal_id"
              @click="selectedTab = t.terminal_id"
            >
              {{ clients[t.shell as PrivateCLI] }} ·
              {{ (t as Tab).chat_title || i + 1 }}
            </button>
            <button
              v-if="tab"
              class="stop"
              title="Остановить выбранный сеанс агента"
              :disabled="busy"
              @click="stop"
            >
              <Square :size="12" />
              {{
                tab.terminal_role === "task"
                  ? "Отсоединить терминал задачи"
                  : "Завершить сеанс"
              }}
            </button>
          </div>
          <div class="terminal-body">
            <TerminalTab
              v-if="tab"
              :key="tab.terminal_id"
              :workspace-id="project.id"
              :terminal-id="tab.terminal_id"
              :command="commandDraft?.project === project.id && commandDraft.term === tab.terminal_id ? commandDraft.text : undefined"
              @command-consumed="commandDraft = undefined"
              :api="api"
            />
            <p v-else>
              {{
                fromTask
                  ? "Терминал этой переписки закрыт. Нажмите «Вернуться в чат», чтобы посмотреть результат."
                  : "У этого проекта пока нет открытого терминала. Выберите агента выше и нажмите «Новый приватный сеанс»."
              }}
            </p>
          </div>
        </section>
        <p v-if="!project && !adding">
          Создайте первый проект, чтобы открыть файлы и запустить агента.
        </p>
      </article>
    </div>
  </main>
</template>

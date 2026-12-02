import { createElement, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CircleHelp, LogOut, Plus, Square, X, Box, Download, FileCode2, FolderClosed, History, LockKeyhole, MessageSquare, PanelLeft, Search, Server, TerminalSquare, Waypoints } from "lucide-react";
import type {
  PrivateCLI,
  WorkbenchState,
  Workspace,
} from "@astralops/protocol";
import { createLocalCoreClient } from "./api";
import "./i18n";
import "./styles.css";
import "./vps.css";
import "./vps-chat.css";
import "../../vps-tauri/launch/appearance.js";

import { FileTree, FilePreview, type FileTab } from "./VpsExplorer";
import { Connect } from "./VpsConnect";
import { ProjectHistory } from "./VpsHistory";
import { ProjectTools, request } from "./VpsProjects";
import { clientNames as clients, type ChangedFile } from "./VpsChat";
import { Conversations } from "./VpsConversations";

const hosted = location.protocol === "https:";
const token = hosted
  ? null
  : new URLSearchParams(location.hash.slice(1)).get("token") ||
    sessionStorage.getItem("astralops-vps");
if (location.hash) history.replaceState(null, "", location.pathname);
if (token) sessionStorage.setItem("astralops-vps", token);
const api = createLocalCoreClient(
  {
    host: location.hostname,
    port: Number(location.port) || 80,
    token: token || "",
    pid: 0,
  },
  hosted ? location.origin : undefined,
);
const noop = () => {};
const TerminalTab = lazy(async () => ({default:(await import("./components/RightPanel")).TerminalTab}));

function ProjectForm({
  done,
  cancel,
}: {
  done: (ws: Workspace) => void;
  cancel: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="project-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        setBusy(true);
        try {
          done(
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
          setError(String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Новый SSH-проект</h2>
      <label>
        Имя проекта
        <input name="name" autoFocus required />
      </label>
      <label>
        SSH-алиас или адрес
        <input name="endpoint" placeholder="astral-workspace" required />
      </label>
      <label>
        Порт
        <input
          name="port"
          type="number"
          defaultValue="22"
          min="1"
          max="65535"
          required
        />
      </label>
      <label>
        Удалённый каталог
        <input name="cwd" defaultValue="/workspace" pattern="/.*" required />
      </label>
      {error && <p role="alert">{error}</p>}
      <div>
        <button disabled={busy}>Создать</button>{" "}
        <button type="button" onClick={cancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}

function source(ws: Workspace) {
  const item = ws as Workspace & { machine?: string; resource_mode?: string };
  const names: Record<string, string> = {
    folder: "папка",
    vm: "виртуальная машина",
    host: "хост",
    container: "контейнер",
    ssh: "SSH-проект",
  };
  return (
    [item.machine, names[item.resource_mode || ""]]
      .filter(Boolean)
      .join(" · ") || "SSH-проект"
  );
}
type View = {
  project: string;
  file: string;
  fileTab: FileTab;
  pane: "chat" | "terminal" | "file" | "settings" | "history";
  terminal: string;
  client: PrivateCLI;
};
const viewKey = "astralops.lastView.v1";
function loadView(): View {
  const empty: View = {
    project: "",
    file: "",
    fileTab: "file",
    pane: hosted ? "chat" : "terminal",
    terminal: "",
    client: "codex",
  };
  try {
    const v = JSON.parse(localStorage.getItem(viewKey) || "null");
    if (
      !v ||
      typeof v.project !== "string" ||
      !Object.hasOwn(clients, v.client) ||
      !["chat", "terminal", "file", "settings", "history"].includes(v.pane)
    )
      return empty;
    return { ...empty, ...v, pane: hosted ? "chat" : "terminal", fileTab: v.fileTab === "history" ? "history" : "file" };
  } catch {
    return empty;
  }
}
function Console() {
  const guide = useRef<HTMLDialogElement>(null);
  const [sidebar, setSidebar] = useState(() => !window.matchMedia("(max-width: 720px)").matches);
  const [sidebarWidth,setSidebarWidth] = useState(() => {
    try { return Math.min(540, Math.max(220, Number(localStorage.getItem("astralops-sidebar-width")) || 280)); }
    catch { return 280; }
  });
  function resizeSidebar(width:number) {
    const next=Math.round(Math.max(220,Math.min(540,width)));
    setSidebarWidth(next);
  }
  useEffect(()=>{
    try { localStorage.setItem("astralops-sidebar-width",String(sidebarWidth)); } catch {}
  },[sidebarWidth]);
  function closeMobileSidebar() {
    if (window.matchMedia("(max-width: 720px)").matches) setSidebar(false);
  }
  const [state, setState] = useState<WorkbenchState | null>(null);
  const [initial] = useState(loadView);
  const [chosen, setChosen] = useState(initial.project);
  const [client, setClient] = useState<PrivateCLI>(initial.client);
  const [selectedTab, setSelectedTab] = useState(initial.terminal);
  const [pane, setPane] = useState<View["pane"]>(
    initial.pane,
  );
  const [file, setFile] = useState(initial.file);
  const [fileTab, setFileTab] = useState(initial.fileTab);
  const [revision, setRevision] = useState(0);
  const [taskFiles,setTaskFiles] = useState<ChangedFile[]>([]);
  const onTaskFiles = useCallback((files:ChangedFile[])=>{
    setTaskFiles(files);
    if(files.length) window.dispatchEvent(new CustomEvent("astralops:chat-edits",{detail: chosen}));
  },[chosen]);
  function chooseClient(value:PrivateCLI) { setTaskFiles([]);setClient(value); }
  const remembered = useRef(
    new Map<
      string,
      { file: string; fileTab: FileTab; pane: typeof pane; terminal: string }
    >(),
  );
  function selectProject(id: string) {
    closeMobileSidebar();
    if (project)
      remembered.current.set(project.id, {
        file,
        fileTab,
        pane,
        terminal: tab?.terminal_id || "",
      });
    const previous = remembered.current.get(id);
    setTaskFiles([]);
    setChosen(id);
    setFile(previous?.file || "");
    setFileTab(previous?.fileTab || "file");
    setPane(hosted ? "chat" : "terminal");
    setSelectedTab(previous?.terminal || "");
    setError("");
    setAdding(false);
  }
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSidebar(true);
        requestAnimationFrame(() => search.current?.focus());
      }
    }
    function ownerError(event: Event) {
      setError(String((event as CustomEvent).detail));
    }
    window.addEventListener("keydown", focusSearch);
    window.addEventListener("astralops:folder-error", ownerError);
    return () => {
      window.removeEventListener("keydown", focusSearch);
      window.removeEventListener("astralops:folder-error", ownerError);
    };
  }, []);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  useEffect(() => {
    if (!token && !hosted) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>, reading=false, previous="";
    async function refresh() {
      if(reading || document.hidden) return;
      clearTimeout(timer);
      reading=true;
      try {
        const snapshot = await api.workbench();
        if (live) {
          const serialized=JSON.stringify(snapshot);
          if(previous!==serialized) {previous=serialized;setState(snapshot);}
          setSyncError("");
        }
      } catch (err) {
        if (live) setSyncError(String(err));
      } finally {
        reading=false;
        if (live) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    document.addEventListener("visibilitychange",refresh);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange",refresh);
    };
  }, []);
  const projects = Object.values(state?.workspaces || {}).filter(
    (ws) => ws.target === "ssh",
  );
  const visibleProjects = projects.filter(ws => ws.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const project =
    projects.find((ws) => ws.id === chosen) ||
    projects.find((ws) => ws.name === "Первый проект") ||
    projects[0];
  const tabs = Object.values(state?.terminal_tabs || {}).filter(
    (tab) =>
      tab.workspace_id === project?.id &&
      tab.status === "open" &&
      Object.hasOwn(clients, tab.shell || ""),
  );
  const [returnTarget,setReturnTarget]=useState<{project:string;term:string;client:PrivateCLI;thread:string}>();
  const fromTask=returnTarget?.project===project?.id && returnTarget?.term===selectedTab ? returnTarget : undefined;
  const tab = tabs.find(item=>item.terminal_id===selectedTab) || (fromTask ? undefined : tabs.at(-1));
  useEffect(() => {
    if (!project || !hosted) return;
    const value: View = {
      project: project.id,
      file,
      fileTab,
      pane,
      terminal: tab?.terminal_id || "",
      client,
    };
    try {
      localStorage.setItem(viewKey, JSON.stringify(value));
    } catch {
      /* private storage unavailable */
    }
  }, [project?.id, file, fileTab, pane, tab?.terminal_id, client]);
  const [operation, setOperation] = useState("");
  const terminalInfo=tab as (typeof tab & {chat_thread?:string;terminal_role?:string})|undefined;
  function returnToChat(){
    if(!project)return;
    const target=fromTask || (terminalInfo?.chat_thread ? {client:terminalInfo.shell as PrivateCLI,thread:terminalInfo.chat_thread}:undefined);
    if(target){
      try{localStorage.setItem("astralops.conversation."+project.id+"."+target.client,target.thread);}catch{}
      setClient(target.client);
    }
    setPane("chat");
  }
  async function launch(resume = false, thread?:string, turn?:number) {
    if (!project || busy) return;
    setBusy(true);
    setError("");
    try {
      setOperation(turn?"Подключаемся к выполняющейся задаче…":"Подключаем проект и готовим сеанс " + clients[client] + "…");
      if (!resume) {
        await api.connectWorkspace(project.id);
        setOperation("Проект подключён. Запускаем " + clients[client] + "…");
      }
      const result = resume
        ? await request<{ terminal_id: string }>(
            thread ? "/manage/"+project.id+"/chat/"+client+"/"+thread+(turn?"/live-terminal":"/terminal") : "/manage/" + project.id + "/resume/" + client,
            "POST",turn?{turn:String(turn)}:undefined,
          )
        : await api.terminal.createWorkspaceTerminal(project.id, client);
      if(thread)setReturnTarget({project:project.id,term:result.terminal_id,thread,client});
      setSelectedTab(result.terminal_id);
      setPane("terminal");
      setState(await api.workbench());
    } catch (err) {
      setError(String(err));
    } finally {
      setOperation("");
      setBusy(false);
    }
  }
  async function stop() {
    if (!project || !tab || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.terminal.closeWorkspaceTerminal(project.id, tab.terminal_id);
      setState(await api.workbench());
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  const Form = hosted ? Connect : ProjectForm;
  return (
    <main className="vps-console">
      <header>
        <span className="app-wordmark">
          <Waypoints size={20} aria-hidden="true" /> AstralOps
        </span>
        <button className="sidebar-toggle" aria-label="Панель проектов" title={sidebar ? "Скрыть панель проектов" : "Показать панель проектов"} aria-expanded={sidebar} aria-controls="project-navigation" onClick={() => setSidebar(v => !v)}><PanelLeft size={17} /></button>
        <small className="server-address"><Server size={14} /> VPS · {location.hostname}</small>
        {createElement("astral-appearance")}
        <button className="header-icon" aria-label="Как работать в AstralOps" title="Как работать в AstralOps" onClick={()=>guide.current?.showModal()}><CircleHelp size={17}/></button>
        {hosted && (
          <form action="/logout" method="post">
            <button className="logout-btn" title="Выйти из панели на этом устройстве"><LogOut size={14}/>Выйти</button>
          </form>
        )}
      </header>
      <dialog ref={guide} className="workspace-guide" aria-labelledby="guide-title" onClick={e=>{if(e.target===guide.current)guide.current?.close();}}>
        <div className="guide-content">
          <div className="side-heading"><h2 id="guide-title">Как работать в AstralOps</h2><button aria-label="Закрыть справку" title="Закрыть справку" onClick={()=>guide.current?.close()}><X size={17}/></button></div>
          <dl>
            <dt><FolderClosed size={16}/>Проекты</dt><dd>Выберите проект слева. Ctrl+K переводит фокус в поиск. Потяните границу панели, чтобы увидеть длинные имена.</dd>
            <dt><FileCode2 size={16}/>Файлы проекта</dt><dd>Название папки раскрывает ветку, стрелка справа открывает папку отдельно. Щелчок по файлу с меткой открывает разницу. «Содержимое» показывает текущий текст.</dd>
            <dt><MessageSquare size={16}/>Чаты</dt><dd>Выберите агента и переписку над сообщениями. «Новый чат» начинает отдельный разговор. На вопрос или запрос разрешения ответьте в карточке агента. «Этот чат в CLI» открывает сохранённый разговор в терминале.</dd>
            <dt><History size={16}/>Изменения файлов</dt><dd>Открывает журнал всего проекта. Чтобы оставить в дереве только пути с правками, выберите «Изменённые» над деревом.</dd>
            <dt><TerminalSquare size={16}/>Терминалы</dt><dd>Кнопка «Ответить в терминале задачи» открывает ожидающий запрос агента. После ответа нажмите «Вернуться в чат». Для самостоятельной работы с CLI выберите «Новый приватный сеанс».</dd>
            <dt><Box size={16}/>Файлы и окружение</dt><dd>Здесь доступны действия для ресурса проекта. У контейнера на VPS можно управлять запуском и загружать файлы, у общей папки — открыть управление на предоставляющем ПК.</dd>
          </dl>
        </div>
      </dialog>
      {!token && !hosted ? (
        <p>
          Откройте консоль с компьютера командой open-ui.py с SSH-алиасом
          сервера.
        </p>
      ) : (
        <>
          <div className="workbench-grid" data-sidebar={sidebar} style={{"--sidebar-width":sidebarWidth+"px"} as React.CSSProperties}>
            <aside id="project-navigation" className="project-sidebar" hidden={!sidebar}>
              <div className="side-heading">
                <h2>Проекты</h2>
                <button disabled={busy} onClick={() => { setAdding(true); closeMobileSidebar(); }}>
                  <Plus size={14}/> Создать проект
                </button>
              </div>
              <label className="project-search">
                <Search size={16} aria-hidden="true" />
                <input ref={search} type="search" aria-label="Найти проект" placeholder="Найти проект" value={query} onChange={e => setQuery(e.target.value)} />
                <kbd>Ctrl K</kbd>
              </label>
              <nav aria-label="Проекты">
                {state && visibleProjects.length === 0 && <small>{projects.length ? "По вашему запросу проектов нет" : "Проектов пока нет"}</small>}
                {visibleProjects.map((ws) => {
                  const count = Object.values(
                    state?.terminal_tabs || {},
                  ).filter(
                    (t) =>
                      t.workspace_id === ws.id &&
                      t.status === "open" &&
                      Object.hasOwn(clients, t.shell || ""),
                  ).length;
                  return (
                    <button
                      disabled={busy}
                      key={ws.id}
                      aria-current={project?.id === ws.id ? "page" : undefined}
                      onClick={() => selectProject(ws.id)}
                    >
                      <span className="project-row-name"><FolderClosed size={15} />{ws.name}</span>
                      <small>
                        {source(ws)} ·{" "}
                        {count ? "Терминалов · " + count : "Без терминалов"}
                      </small>
                    </button>
                  );
                })}
              </nav>
              {hosted && project && (
                <FileTree
                  key={project.id}
                  id={project.id}
                  revision={revision}
                  taskFiles={taskFiles}
                  agentName={clients[client]}
                  root={(project as Workspace & {root?:string}).root || "/workspace"}
                  selected={pane === "file" ? file : ""}
                  visible={sidebar}
                  choose={(p, tab) => {
                    closeMobileSidebar();
                    setFile(p);
                    setFileTab(tab);
                    setPane("file");
                    setAdding(false);
                  }}
                />
              )}
              {hosted && (
                <a href="/download/windows"><Download size={14} /> Скачать клиент для другого ПК</a>
              )}
            </aside>
            {sidebar && <div role="separator" aria-label="Ширина панели файлов" aria-orientation="vertical"
              aria-valuenow={sidebarWidth} aria-valuemin={220} aria-valuemax={540} tabIndex={0} className="sidebar-divider"
              title="Перетащите для изменения ширины" onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resizeSidebar(e.clientX);}}
              onDoubleClick={()=>resizeSidebar(280)}
              onKeyDown={e=>{if(e.key==="ArrowLeft" || e.key==="ArrowRight"){
                e.preventDefault();resizeSidebar(sidebarWidth+(e.key==="ArrowLeft"?-16:16));
              }}}/>}
            <article className="project-main" data-pane={adding?"setup":pane}>
              {project && !adding && (
                <div className="project-title">
                  <div><h1>{project.name}</h1><small>Окружение · {source(project)}</small></div>
                  {hosted && <button className="open-terminal" disabled={busy} aria-pressed={pane==="terminal"} onClick={()=>{setPane("terminal");if(!tabs.length)void launch(true);}}><TerminalSquare size={15}/> Терминалы{tabs.length?" · "+tabs.length:""}</button>}
                </div>
              )}
              {adding && (
                <Form
                  projects={projects}
                  cancel={() => setAdding(false)}
                  done={(ws) => {
                    setState(
                      (s) =>
                        s && {
                          ...s,
                          workspaces: { ...s.workspaces, [ws.id]: ws },
                        },
                    );
                    selectProject(ws.id);
                    setAdding(false);
                  }}
                />
              )}
              {!adding && project && (
                <>
                  <nav className="view-tabs" aria-label="Раздел проекта">
                    {hosted && <button aria-pressed={pane==="chat"} onClick={()=>setPane("chat")}><MessageSquare size={15}/> Чат</button>}
                    {!hosted && <button
                      aria-pressed={pane === "terminal"}
                      onClick={() => setPane("terminal")}
                    >
                      <TerminalSquare size={15} /> Терминалы · {tabs.length}
                    </button>}
                    {hosted && <button aria-pressed={pane === "history"} onClick={() => setPane("history")}><History size={15} /> Изменения файлов</button>}
                    {file && (
                      <button
                        aria-pressed={pane === "file"}
                        onClick={() => setPane("file")}
                      >
                        <FileCode2 size={15} /> Файл · {file.split("/").pop()}
                      </button>
                    )}
                    {hosted && (
                      <button
                        aria-pressed={pane === "settings"}
                        onClick={() => setPane("settings")}
                      >
                        <Box size={15} /> Файлы и окружение
                      </button>
                    )}
                  </nav>
                  {pane==="chat" && hosted && <Conversations key={project.id+":"+client} id={project.id} client={client} selectClient={chooseClient} root={(project as Workspace & {root?:string}).root||"/workspace"}
                    openFile={path=>{closeMobileSidebar();setFile(path);setFileTab("file");setPane("file");}} changed={onTaskFiles} terminal={(thread,turn)=>launch(true,thread,turn)}/>}
                  {pane === "history" && <ProjectHistory key={project.id} id={project.id} />}
                  {pane === "settings" && (
                    <ProjectTools
                      key={project.id}
                      id={project.id}
                      changed={() => setRevision((v) => v + 1)}
                    />
                  )}
                  {pane === "file" && file && (
                    <FilePreview
                      key={project.id + ":" + file}
                      id={project.id}
                      root={(project as Workspace & {root?:string}).root}
                      path={file}
                      tab={fileTab}
                      setTab={setFileTab}
                    />
                  )}
                  {pane === "terminal" && (
                    <div className="console-controls">
                      {hosted && <button onClick={returnToChat}><MessageSquare size={15}/> Вернуться в чат</button>}
                      <label>
                        Агент
                        <select
                          value={client}
                          onChange={(e) =>
                            chooseClient(e.target.value as PrivateCLI)
                          }
                          disabled={busy}
                        >
                          {Object.entries(clients).map(([v, n]) => (
                            <option key={v} value={v}>
                              {n}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        className="launch"
                        onClick={() => void launch()}
                        disabled={busy}
                      >
                        <LockKeyhole size={15} />
                        Новый приватный сеанс
                      </button>
                    </div>
                  )}
                </>
              )}
              {operation && <p role="status"><progress aria-label={operation} /> {operation}</p>}
              {(error || syncError) && <p role="alert">{error || syncError}</p>}
              {!adding && pane === "terminal" && project && (
                <section className="console-terminal">
                  <div className="console-tabs">
                    <strong>Открытые сеансы</strong>
                    {tabs.map((t, i) => (
                      <button
                        key={t.terminal_id}
                        aria-pressed={t === tab}
                        onClick={() => setSelectedTab(t.terminal_id)}
                      >
                        {clients[t.shell as PrivateCLI]} · {(t as typeof t & {chat_title?:string}).chat_title || (i + 1)}
                      </button>
                    ))}
                    {tab && (
                      <button
                        className="stop" title="Остановить выбранный сеанс агента"
                        disabled={busy}
                        onClick={() => void stop()}
                      >
                        <Square size={12}/> {terminalInfo?.terminal_role==="task"?"Отсоединить терминал задачи":"Завершить сеанс"}
                      </button>
                    )}
                  </div>
                  <div className="terminal-body">
                    {tab && project ? (
                      <Suspense fallback={<p role="status">Загрузка терминала…</p>}><TerminalTab
                        key={tab.terminal_id}
                        active
                        api={api}
                        workspace={project}
                        terminalId={tab.terminal_id}
                        onReady={noop}
                        onTitleChange={noop}
                      /></Suspense>
                    ) : (
                      <p>
                        {fromTask?"Терминал этой переписки закрыт. Нажмите «Вернуться в чат», чтобы посмотреть результат.":"У этого проекта пока нет открытого терминала. Выберите агента выше и нажмите «Новый приватный сеанс»."}
                      </p>
                    )}
                  </div>
                </section>
              )}
              {!project && !adding && (
                <p>
                  Создайте первый проект, чтобы открыть файлы и запустить
                  агента.
                </p>
              )}
            </article>
          </div>
        </>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Console />);

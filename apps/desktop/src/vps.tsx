import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { LockKeyhole, Plus, TerminalSquare } from "lucide-react";
import type {
  PrivateCLI,
  WorkbenchState,
  Workspace,
} from "@astralops/protocol";
import { createLocalCoreClient } from "./api";
import { TerminalTab } from "./components/RightPanel";
import "./i18n";
import "./styles.css";
import "./vps.css";

import { CreateProject, ProjectTools } from "./VpsProjects";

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
const clients: Record<PrivateCLI, string> = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity",
};
const noop = () => {};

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

function Console() {
  const [state, setState] = useState<WorkbenchState | null>(null);
  const [chosen, setChosen] = useState("");
  const [client, setClient] = useState<PrivateCLI>("codex");
  const [selectedTab, setSelectedTab] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  useEffect(() => {
    if (!token && !hosted) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const snapshot = await api.workbench();
        if (live) {
          setState(snapshot);
          setSyncError("");
        }
      } catch (err) {
        if (live) setSyncError(String(err));
      } finally {
        if (live) timer = setTimeout(refresh, 3000);
      }
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  const projects = Object.values(state?.workspaces || {}).filter(
    (ws) => ws.target === "ssh",
  );
  const project = projects.find((ws) => ws.id === chosen) || projects[0];
  const tabs = Object.values(state?.terminal_tabs || {}).filter(
    (tab) =>
      tab.workspace_id === project?.id &&
      tab.status === "open" &&
      Object.hasOwn(clients, tab.shell || ""),
  );
  const tab =
    tabs.find((item) => item.terminal_id === selectedTab) || tabs.at(-1);
  async function launch() {
    if (!project || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.connectWorkspace(project.id);
      const result = await api.terminal.createWorkspaceTerminal(
        project.id,
        client,
      );
      setSelectedTab(result.terminal_id);
      setState(await api.workbench());
    } catch (err) {
      setError(String(err));
    } finally {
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
  const Form = hosted ? CreateProject : ProjectForm;
  return (
    <main className="vps-console">
      <header>
        <span>
          <TerminalSquare size={22} /> AstralOps
        </span>
        <small>VPS</small>
        {hosted && (
          <form action="/logout" method="post">
            <button>Выйти</button>
          </form>
        )}
      </header>
      {!token && !hosted ? (
        <p>
          Откройте консоль с компьютера командой open-ui.py с SSH-алиасом
          сервера.
        </p>
      ) : (
        <>
          <section className="console-controls">
            <label>
              Проект
              <select
                disabled={busy || !projects.length}
                value={project?.id || ""}
                onChange={(e) => {
                  setChosen(e.target.value);
                  setError("");
                }}
              >
                {!projects.length && <option>Нет SSH-проектов</option>}
                {projects.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              aria-label="Добавить проект"
              title="Добавить проект"
              disabled={busy}
              onClick={() => setAdding(true)}
            >
              <Plus size={18} />
            </button>
            <label>
              Агент
              <select
                disabled={busy}
                value={client}
                onChange={(e) => setClient(e.target.value as PrivateCLI)}
              >
                {Object.entries(clients).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="launch"
              disabled={!project || busy}
              onClick={() => void launch()}
            >
              <LockKeyhole size={15} /> Запустить приватно
            </button>
          </section>
          {adding && (
            <Form
              cancel={() => setAdding(false)}
              done={(ws) => {
                setState(
                  (s) =>
                    s && { ...s, workspaces: { ...s.workspaces, [ws.id]: ws } },
                );
                setChosen(ws.id);
                setAdding(false);
              }}
            />
          )}
          {hosted && project && (
            <ProjectTools key={project.id} id={project.id} />
          )}
          {(error || syncError) && <p role="alert">{error || syncError}</p>}
          <section className="console-terminal">
            <div className="console-tabs">
              <strong>Терминал</strong>
              {tabs.map((t, i) => (
                <button
                  key={t.terminal_id}
                  aria-pressed={t === tab}
                  onClick={() => setSelectedTab(t.terminal_id)}
                >
                  {clients[t.shell as PrivateCLI]} · {i + 1}
                </button>
              ))}
              {tab && (
                <button
                  className="stop"
                  disabled={busy}
                  onClick={() => void stop()}
                >
                  Завершить сеанс
                </button>
              )}
            </div>
            <div className="terminal-body">
              {tab && project ? (
                <TerminalTab
                  key={tab.terminal_id}
                  active
                  api={api}
                  workspace={project}
                  terminalId={tab.terminal_id}
                  onReady={noop}
                  onTitleChange={noop}
                />
              ) : (
                <p>
                  Выберите проект и запустите агента, чтобы открыть терминал.
                </p>
              )}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Console />);

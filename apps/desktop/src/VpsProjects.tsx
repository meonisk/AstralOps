import { useEffect, useRef, useState } from "react";
import type { Workspace } from "@astralops/protocol";

async function request<T>(
  path: string,
  method = "GET",
  data?: object | File,
): Promise<T> {
  const file = data instanceof File;
  const response = await fetch(path, {
    method,
    headers: data && !file ? { "Content-Type": "application/json" } : {},
    body: file ? data : data ? JSON.stringify(data) : undefined,
  });
  if (response.status === 401) {
    location.assign("/login");
    throw Error("Войдите снова");
  }
  if (!response.ok) {
    const message = await response.text();
    try {
      const error = JSON.parse(message);
      throw new Error(error.message || message);
    } catch (error) {
      throw error instanceof SyntaxError ? Error(message) : error;
    }
  }
  return response.json();
}

export function CreateProject({
  done,
  cancel,
}: {
  done: (ws: Workspace) => void;
  cancel: () => void;
}) {
  const [ssh, setSSH] = useState(false);
  const [publicKey, setPublicKey] = useState("");
  useEffect(() => {
    if (ssh)
      request<{ key: string }>("/manage/ssh-key")
        .then((data) => setPublicKey(data.key))
        .catch((e) => setError(String(e)));
  }, [ssh]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="project-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.currentTarget));
        setBusy(true);
        setError("");
        try {
          done(
            await request<Workspace>(
              ssh ? "/manage/ssh" : "/manage/projects",
              "POST",
              data,
            ),
          );
        } catch (err) {
          setError(String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Создать проект</h2>
      <label>
        Окружение
        <select
          value={ssh ? "ssh" : "container"}
          onChange={(e) => setSSH(e.target.value === "ssh")}
        >
          <option value="container">Изолированный контейнер на VPS</option>
          <option value="ssh">Существующий SSH-сервер</option>
        </select>
      </label>
      <label>
        Имя проекта
        <input required name="name" maxLength={100} autoFocus />
      </label>
      {ssh && (
        <>
          <label>
            Адрес или SSH-алиас
            <input name="endpoint" required placeholder="agent@server" />
          </label>
          <label>
            Порт
            <input
              type="number"
              name="port"
              defaultValue="22"
              min="1"
              max="65535"
              required
            />
          </label>
          <label>
            Каталог проекта
            <input name="cwd" defaultValue="/workspace" required />
          </label>
          <label>
            Публичный SSH-ключ AstralOps
            <input
              readOnly
              value={publicKey}
              onFocus={(e) => e.target.select()}
            />
            Добавьте его в ~/.ssh/authorized_keys пользователя проекта на
            целевом сервере.
          </label>
          <label>
            Публичный ключ целевого сервера
            <input name="hostKey" placeholder="ssh-ed25519 AAAA…" />
            Скопируйте /etc/ssh/ssh_host_ed25519_key.pub с этого сервера. Для
            уже настроенного SSH-алиаса оставьте поле пустым.
          </label>
        </>
      )}
      <button disabled={busy}>{busy ? "Создание…" : "Создать"}</button>
      <button type="button" onClick={cancel} disabled={busy}>
        Отмена
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

type Info = { running: boolean; files: string[]; publicKey: string };
export function ProjectTools({ id }: { id: string }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const path = "/manage/" + encodeURIComponent(id);
  useEffect(() => {
    let active = true;
    request<Info>(path)
      .then((v) => {
        if (active) setInfo(v);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [path]);
  async function perform(task: () => Promise<Info>, success: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setInfo(await task());
      setMessage(success);
    } catch (e) {
      setError(String(e));
      try {
        setInfo(await request<Info>(path));
      } catch {
        /* original operation error is shown */
      }
    } finally {
      setBusy(false);
    }
  }
  async function upload(files: File[]) {
    if (!files.length || !info?.running) return;
    await perform(async () => {
      let result = info;
      for (const f of files) {
        if (f.size > 32 * 1024 * 1024)
          throw Error(f.name + ": предел 32 МиБ на файл");
        result = await request<Info>(
          path + "/upload?name=" + encodeURIComponent(f.name),
          "POST",
          f,
        );
      }
      return result;
    }, "Загружено файлов: " + files.length);
  }
  return (
    <section className="project-tools">
      <div className="tools-head">
        <h2>Окружение проекта</h2>
        {info && (
          <>
            <small>
              {info.running ? "Контейнер работает" : "Контейнер остановлен"}
            </small>
            <button
              disabled={busy}
              onClick={() =>
                void perform(
                  () =>
                    request<Info>(
                      path + (info.running ? "/stop" : "/start"),
                      "POST",
                    ),
                  "Состояние обновлено",
                )
              }
            >
              {info.running ? "Остановить контейнер" : "Запустить контейнер"}
            </button>
          </>
        )}
      </div>
      {info && (
        <>
          <div
            className="drop-area"
            data-drag={drag}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void upload(Array.from(e.dataTransfer.files));
            }}
          >
            <div>
              <strong>Файлы проекта</strong>
              <small>Перетащите файлы в /workspace · до 32 МиБ каждый</small>
            </div>
            <button
              disabled={busy || !info.running}
              onClick={() => input.current?.click()}
            >
              Выбрать файлы
            </button>
            <input
              ref={input}
              hidden
              type="file"
              multiple
              onChange={(e) => {
                void upload(Array.from(e.target.files || []));
                e.target.value = "";
              }}
            />
          </div>
          {info.files.length > 0 && (
            <details>
              <summary>Содержимое /workspace ({info.files.length})</summary>
              <ul>
                {info.files.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </details>
          )}
          <details>
            <summary>Подключить GitHub-репозиторий</summary>
            <form
              className="project-form"
              onSubmit={(e) => {
                e.preventDefault();
                const url = String(new FormData(e.currentTarget).get("url"));
                void perform(
                  () => request<Info>(path + "/clone", "POST", { url }),
                  "Репозиторий загружен в /workspace",
                );
              }}
            >
              <label>
                Адрес репозитория
                <input
                  name="url"
                  required
                  placeholder="git@github.com:owner/repo.git"
                />
              </label>
              <button disabled={busy || !info.running}>Клонировать</button>
            </form>
            <p>
              Для приватного репозитория добавьте этот публичный ключ в GitHub →
              Settings → Deploy keys и укажите SSH-адрес. Для публичного
              подойдёт HTTPS.
            </p>
            <input
              aria-label="Публичный ключ проекта"
              readOnly
              value={info.publicKey}
              onFocus={(e) => e.target.select()}
            />
          </details>
        </>
      )}
      {busy && <p role="status">Выполняется операция…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

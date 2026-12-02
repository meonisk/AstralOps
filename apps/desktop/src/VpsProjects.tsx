import { useEffect, useRef, useState } from "react";

export async function request<T>(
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

type Info = {
  device?: string;
  mode?: string;
  running: boolean;
  files: string[];
  publicKey: string;
};
export function ProjectTools({
  id,
  changed,
}: {
  id: string;
  changed: () => void;
}) {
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
      changed();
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
  if (info?.mode)
    return (
      <section className="project-tools">
        <h2>Подключённый компьютер</h2>
        {["folder", "vm"].includes(info.mode) &&
          info.device &&
          (window as Window & { astralopsDesktop?: boolean })
            .astralopsDesktop && (
            <button
              onClick={() =>
                location.assign(
                  "/desktop/folder?id=" + encodeURIComponent(info.device!) + "&appearance=" + (document.documentElement.dataset.appearance || "light"),
                )
              }
            >
              Управлять окружением на этом ПК
            </button>
          )}
        <p>
          {
            (
              {
                folder: "Папка в контейнере владельца",
                vm: "Гостевая виртуальная машина",
                host: "Linux-хост",
                ssh: "SSH-сервер",
              } as Record<string, string>
            )[info.mode]
          }
          . Управление ресурсами и отзыв доступа выполняются на предоставляющем
          компьютере.
        </p>
      </section>
    );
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

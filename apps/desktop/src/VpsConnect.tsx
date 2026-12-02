import { useState, useEffect } from "react";
import type { Workspace } from "@astralops/protocol";
import { request } from "./VpsProjects";

const modes = {
  container: [
    "Контейнер на VPS",
    "Отдельное окружение с постоянным хранилищем.",
  ],
  folder: [
    "Папка на моём ПК",
    "Выбранный каталог и вычисления в Docker на этом компьютере.",
  ],
  vm: [
    "Виртуальная машина",
    "Работа внутри уже созданной Linux-ВМ с её CPU и памятью.",
  ],
  host: [
    "Весь Linux-хост",
    "Команды и файлы в пределах прав указанного системного пользователя.",
  ],
};
type Mode = keyof typeof modes;
export function Connect({
  done,
  cancel,
}: {
  done: (ws: Workspace) => void;
  cancel: () => void;
}) {
  const [mode, setMode] = useState<Mode>("container"),
    [name, setName] = useState(""),
    [draft, setDraft] = useState<{ id: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [address, setAddress] = useState(""),
    [port, setPort] = useState("2222"),
    [key, setKey] = useState("");
  const native = Boolean(
    (window as Window & { astralopsDesktop?: boolean }).astralopsDesktop,
  );
  function openFolder(grant: { id: string; key: string }) {
    location.assign(
      "/desktop/folder?" +
        new URLSearchParams({ id: grant.id, key: grant.key }),
    );
  }
  useEffect(() => {
    if (!native || !draft || mode !== "folder") return;
    async function ready(event: Event) {
      const { connection, deviceName } = (event as CustomEvent).detail;
      if (connection.device !== draft?.id) return;
      setAddress(connection.endpoint);
      setPort(connection.port);
      setKey(connection.hostKey);
      setBusy(true);
      setError("");
      try {
        done(
          await request<Workspace>("/devices/register", "POST", {
            ...connection,
            deviceName,
            name,
            cwd: "/workspace",
          }),
        );
      } catch (e) {
        setError(String(e));
      } finally {
        setBusy(false);
      }
    }
    function failed(event: Event) {
      setError(String((event as CustomEvent).detail));
    }
    window.addEventListener("astralops:folder-ready", ready);
    window.addEventListener("astralops:folder-error", failed);
    return () => {
      window.removeEventListener("astralops:folder-ready", ready);
      window.removeEventListener("astralops:folder-error", failed);
    };
  }, [native, draft, mode, name, done]);
  async function importConnection(file?: File) {
    if (!file) return;
    try {
      if (file.size > 4096) throw Error("Слишком большой файл подключения");
      const data = JSON.parse(await file.text());
      if (
        !/^pc-[0-9a-f]{24}$/.test(data.device) ||
        typeof data.endpoint !== "string" ||
        typeof data.port !== "string" ||
        typeof data.hostKey !== "string"
      )
        throw Error("Выберите connection.json из приложения папки");
      const grant = await request<{ id: string; key: string; mode: string }>(
        "/devices/" + data.device,
      );
      if (grant.mode !== "folder")
        throw Error("Комплект относится к другому типу ресурса");
      setDraft(grant);
      setAddress(data.endpoint);
      setPort(data.port);
      setKey(data.hostKey);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <form
      className="connect-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const fields = Object.fromEntries(new FormData(e.currentTarget));
        setBusy(true);
        setError("");
        try {
          if (mode === "container")
            done(
              await request<Workspace>("/manage/projects", "POST", { name }),
            );
          else if (!draft) {
            const grant = await request<{ id: string; key: string }>(
              "/devices/prepare",
              "POST",
              { mode },
            );
            setDraft(grant);
            if (native && mode === "folder") openFolder(grant);
          } else
            done(
              await request<Workspace>("/devices/register", "POST", {
                ...fields,
                name,
                device: draft.id,
              }),
            );
        } catch (e) {
          setError(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="side-heading">
        <h2>{draft ? "Подключение компьютера" : "Новый проект"}</h2>
        <button type="button" onClick={cancel} disabled={busy}>
          Закрыть
        </button>
      </div>
      <label>
        Имя проекта
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Например, сборка на рабочем ПК"
          required
          maxLength={100}
        />
      </label>
      {mode === "folder" && !native && (
        <label>
          Загрузить connection.json с предоставляющего ПК
          <input
            type="file"
            accept=".json"
            onChange={(e) => void importConnection(e.target.files?.[0])}
          />
        </label>
      )}
      {!draft ? (
        <fieldset>
          <legend>Где выполнять задачи?</legend>
          {Object.entries(modes).map(([v, [label, hint]]) => (
            <label key={v} className="mode-choice">
              <input
                type="radio"
                checked={mode === v}
                onChange={() => {
                  setMode(v as Mode);
                  setPort(v === "folder" ? "2222" : "22");
                }}
              />
              <span>
                <strong>{label}</strong>
                <small>{hint}</small>
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <>
          <p>
            <strong>{modes[mode][0]}</strong> · VPS должен видеть SSH-адрес
            этого компьютера через вашу сеть или VPN.
          </p>
          {mode === "folder" && native ? (
            <button type="button" onClick={() => openFolder(draft)}>
              Настроить папку в приложении
            </button>
          ) : mode === "folder" ? (
            <>
              <a
                className="download"
                href={"/devices/" + draft.id + "/kit.zip"}
              >
                Скачать комплект для Windows
              </a>
              <p>
                На предоставляющем ПК распакуйте ZIP отдельно от проекта.
                Откройте AstralOps-Folder.exe, выберите папку и лимиты CPU и
                памяти. Нужен Docker Desktop в режиме Linux-контейнеров. Нажмите
                «Предоставить доступ» и загрузите появившийся connection.json в
                эту форму. Остановить доступ можно в том же приложении.
              </p>
            </>
          ) : (
            <>
              <p>
                {mode === "vm"
                  ? "Внутри гостевой Linux-системы"
                  : "На предоставляющем Linux-хосте"}{" "}
                добавьте этот публичный ключ в ~/.ssh/authorized_keys нужного
                пользователя. Для отзыва удалите этот ключ и закройте активные
                SSH-сеансы.
              </p>
              <label>
                Ключ только для этого подключения
                <input
                  readOnly
                  value={draft.key}
                  onFocus={(e) => e.target.select()}
                />
              </label>
            </>
          )}
          <label>
            Имя предоставляющего ПК
            <input
              name="deviceName"
              placeholder="Например, рабочая станция"
              required
              maxLength={100}
            />
          </label>
          <label>
            {mode === "vm"
              ? "SSH-адрес гостевой системы"
              : "SSH-адрес подключения"}
            <input
              name="endpoint"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="agent@10.0.0.5"
              required
            />
          </label>
          <label>
            Порт
            <input
              type="number"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              name="port"
              min="1"
              max="65535"
              required
            />
          </label>
          <label>
            Каталог проекта
            <input
              name="cwd"
              defaultValue={mode === "folder" ? "/workspace" : "/home/agent"}
              readOnly={mode === "folder"}
              required
            />
          </label>
          <label>
            Публичный SSH-ключ хоста
            <input
              name="hostKey"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="ssh-ed25519 AAAA…"
              required
            />
          </label>
          {mode !== "folder" && (
            <small>
              Скопируйте /etc/ssh/ssh_host_ed25519_key.pub с выбранной машины.
              Требуются SSH и Perl с JSON::PP.
            </small>
          )}
          {mode === "host" && (
            <label className="mode-choice">
              <input type="checkbox" required />
              <span>
                Разрешаю задачи с правами указанного пользователя на этом хосте.
              </span>
            </label>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="launch" disabled={busy}>
        {busy
          ? "Подождите…"
          : draft
            ? "Проверить и подключить"
            : mode === "container"
              ? "Создать проект"
              : "Настроить на компьютере"}
      </button>
    </form>
  );
}

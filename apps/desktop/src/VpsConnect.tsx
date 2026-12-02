import { useEffect, useRef, useState } from "react";
import type { Workspace } from "@astralops/protocol";
import { Folder, HardDrive, Monitor, Server } from "lucide-react";
import { request } from "./VpsProjects";

type Mode = "vm" | "folder" | "container";
type Connection = {
  device: string;
  name: string;
  hostKey: string;
  transportKey: string;
};
type Registration = Connection & { deviceName: string };
export function Connect({
  done,
  cancel,
  projects = [],
}: {
  done: (ws: Workspace) => void;
  cancel: () => void;
  projects?: Workspace[];
}) {
  const desktop = !!(window as Window & { astralopsQuickCreate?: boolean })
    .astralopsQuickCreate;
  const [status, setStatus] = useState(""),
    [error, setError] = useState("");
  const active = useRef(false),
    grantId = useRef(""),
    registering = useRef(false);
  const retry = useRef<Registration | null>(null);
  const registeredHosts = projects.filter((ws) =>
    ["host", "ssh"].includes(
      (ws as Workspace & { resource_mode?: string }).resource_mode || "",
    ),
  );
  async function register(payload: Registration) {
    if (registering.current) return;
    registering.current = true;
    active.current = true;
    setError("");
    setStatus("Подключаем готовое окружение…");
    try {
      done(
        await request<Workspace>(
          "/devices/automatic/register",
          "POST",
          payload,
        ),
      );
    } catch (e) {
      setError(String(e));
      setStatus("");
      active.current = false;
    } finally {
      registering.current = false;
    }
  }
  useEffect(() => {
    function ready(event: Event) {
      const data = (
        event as CustomEvent<{ connection: Connection; deviceName: string }>
      ).detail;
      if (!data?.connection || data.connection.device !== grantId.current)
        return;
      const payload = { ...data.connection, deviceName: data.deviceName };
      retry.current = payload;
      void register(payload);
    }
    function cancelled(e: Event) {
      const id = (e as CustomEvent).detail;
      if (
        (id && id !== grantId.current) ||
        registering.current ||
        retry.current
      )
        return;
      setStatus("");
      grantId.current = "";
      active.current = false;
    }
    function failed(e: Event) {
      setStatus("");
      setError(String((e as CustomEvent).detail));
      active.current = false;
    }
    window.addEventListener("astralops:folder-ready", ready);
    window.addEventListener("astralops:create-cancelled", cancelled);
    window.addEventListener("astralops:folder-error", failed);
    return () => {
      window.removeEventListener("astralops:folder-ready", ready);
      window.removeEventListener("astralops:create-cancelled", cancelled);
      window.removeEventListener("astralops:folder-error", failed);
    };
  }, [done]);
  async function choose(mode: Mode) {
    if (active.current) return;
    active.current = true;
    retry.current = null;
    setError("");
    setStatus(
      mode === "folder"
        ? "Выберите папку на этом компьютере…"
        : mode === "vm"
          ? "Готовим виртуальную машину Ubuntu…"
          : "Создаём контейнер на VPS…",
    );
    try {
      if (mode === "container") {
        done(
          await request<Workspace>("/manage/projects", "POST", {
            name: "Контейнер " + new Date().toLocaleString("ru-RU"),
          }),
        );
      } else {
        const grant = await request<{
          id: string;
          key: string;
          mode: string;
          port: string;
          pin: string;
        }>("/devices/automatic", "POST", { mode });
        grantId.current = grant.id;
        location.assign("/desktop/folder?" + new URLSearchParams({...grant, appearance: document.documentElement.dataset.appearance || "light"}));
      }
    } catch (e) {
      setError(String(e));
      setStatus("");
      active.current = false;
    }
  }
  return (
    <section className="connect-form">
      <div className="side-heading">
        <h2>Где работать?</h2>
        <button disabled={!!status} onClick={cancel}>
          Закрыть
        </button>
      </div>
      <button
        className="resource-pick"
        disabled={!desktop || !!status}
        onClick={() => void choose("folder")}
      >
        <Folder />
        <span>
          <strong>Папка на этом ПК</strong>
          <small>Выбрать рабочее окружение или папку в проводнике</small>
        </span>
      </button>
      <button
        className="resource-pick"
        disabled={!desktop || !!status}
        onClick={() => void choose("vm")}
      >
        <Monitor />
        <span>
          <strong>Виртуальная машина</strong>
          <small>Выбрать существующую Ubuntu или создать новую</small>
        </span>
      </button>
      <button
        className="resource-pick"
        disabled={!!status}
        onClick={() => void choose("container")}
      >
        <Server />
        <span>
          <strong>Контейнер на VPS</strong>
          <small>Создать пустой проект на сервере</small>
        </span>
      </button>
      {!desktop && (
        <a href="/download/windows">
          Открывать локальные папки и создавать ВМ в приложении Windows
        </a>
      )}
      {registeredHosts.map((ws) => (
        <button
          className="resource-pick"
          key={ws.id}
          disabled={!!status}
          onClick={() => done(ws)}
        >
          <HardDrive />
          <span>
            <strong>{ws.name}</strong>
            <small>Подключённый компьютер</small>
          </span>
        </button>
      ))}
      {status && <p role="status"><progress aria-label={status} /> {status}</p>}
      {error && <p role="alert">{error}</p>}
      {error && retry.current && (
        <button onClick={() => void register(retry.current!)}>
          Повторить подключение
        </button>
      )}
    </section>
  );
}

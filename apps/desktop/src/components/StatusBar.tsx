import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { AgentKind, ConnectionState, Workspace, WorkspaceConnection } from "../types";

type StatusBarProps = {
  activeWorkspace: Workspace | null;
  activeWorkspaceConnection?: WorkspaceConnection | null;
  connectionState: ConnectionState;
  leftChromeInset: number;
  queuedCount?: number;
  sidebarCollapsed: boolean;
  sessionAgent?: AgentKind;
  sessionState?: "idle" | "running" | "requires_action" | "reconnecting" | "disconnected" | "failed";
  sessionTitle?: string;
};

export function StatusBar({
  activeWorkspace,
  activeWorkspaceConnection,
  connectionState,
  leftChromeInset,
  queuedCount = 0,
  sidebarCollapsed,
  sessionAgent,
  sessionState = "idle",
  sessionTitle,
}: StatusBarProps): React.JSX.Element {
  const { t } = useTranslation(["common", "desktop"]);
  const [copyResult, setCopyResult] = useState<{ id: string; ok: boolean } | null>(null);
  const agent = sessionAgent ?? activeWorkspace?.agent;
  const title = sessionTitle || activeWorkspace?.name || "AstralOps";
  const path = activeWorkspace?.target === "ssh" ? activeWorkspace.ssh?.remote_cwd : activeWorkspace?.local_cwd;
  const effectiveState = statusBarState(activeWorkspace, activeWorkspaceConnection, connectionState, sessionState);

  return (
    <header
      className="[-webkit-app-region:drag] relative flex h-[52px] shrink-0 items-center justify-between border-b border-black/5 bg-white pr-[172px] transition-[padding] duration-180 ease-out"
      style={{ paddingLeft: sidebarCollapsed ? leftChromeInset : 32 }}
    >
      <div className="min-w-0 flex flex-1 items-center gap-3">
        <div className="shrink-0 truncate text-[14px] font-semibold text-[#202124] max-w-[45%]">{title}</div>
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[12px] font-medium text-[#939196]">
          {agent ? <span className="shrink-0">{agentLabel(agent)}</span> : null}
          {agent && path ? <span className="shrink-0 text-[#c2bfb8]">·</span> : null}
          {path ? <span className="truncate">{path}</span> : null}
          {agent ? <span className="shrink-0 text-[#c2bfb8]">·</span> : null}
          {agent ? <span className={`shrink-0 ${sessionStateClass(effectiveState)}`}>{sessionStateLabel(effectiveState, t)}</span> : null}
          {activeWorkspace?.target === "ssh" && (
            <button type="button" className="[-webkit-app-region:no-drag] shrink-0 rounded px-2 py-1 text-[var(--ao-text-soft)] hover:bg-[var(--ao-hover)]"
              title={activeWorkspace.id}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(activeWorkspace.id);
                  setCopyResult({ id: activeWorkspace.id, ok: true });
                } catch {
                  setCopyResult({ id: activeWorkspace.id, ok: false });
                }
              }}>
              <span aria-live="polite">{copyResult?.id === activeWorkspace.id
                ? (copyResult.ok ? t("desktop:statusBar.copiedId") : activeWorkspace.id)
                : t("desktop:statusBar.copyId")}</span>
            </button>
          )}
          {queuedCount > 0 ? (
            <>
              <span className="shrink-0 text-[#c2bfb8]">·</span>
              <span className="shrink-0 text-[#6f8df6]">{t("desktop:statusBar.queued", { count: queuedCount })}</span>
            </>
          ) : null}
        </div>
      </div>
    </header>
  );
}

function statusBarState(
  workspace: Workspace | null,
  connection: WorkspaceConnection | null | undefined,
  appConnection: ConnectionState,
  sessionState: NonNullable<StatusBarProps["sessionState"]>,
): NonNullable<StatusBarProps["sessionState"]> {
  if (appConnection !== "connected") return appConnection === "failed" ? "failed" : "reconnecting";
  if (workspace?.target !== "ssh") return sessionState;
  switch (connection?.status) {
    case "connected":
      return sessionState;
    case "connecting":
    case "reconnecting":
      return "reconnecting";
    case "failed":
      return "failed";
    default:
      return "disconnected";
  }
}

function agentLabel(agent: AgentKind): string {
  return agent === "claude" ? "Claude" : "Codex";
}

function sessionStateLabel(state: NonNullable<StatusBarProps["sessionState"]>, t: TFunction): string {
  switch (state) {
    case "running":
      return t("desktop:statusBar.states.running");
    case "requires_action":
      return t("desktop:statusBar.states.requires_action");
    case "reconnecting":
      return t("desktop:statusBar.states.reconnecting");
    case "disconnected":
      return t("desktop:statusBar.states.disconnected");
    case "failed":
      return t("desktop:statusBar.states.failed");
    default:
      return t("desktop:statusBar.states.idle");
  }
}

function sessionStateClass(state: NonNullable<StatusBarProps["sessionState"]>): string {
  switch (state) {
    case "running":
      return "text-[#2f8cff]";
    case "requires_action":
      return "text-[#b7791f]";
    case "reconnecting":
      return "text-[#6f7378]";
    case "disconnected":
      return "text-[#a0a3a7]";
    case "failed":
      return "text-[#c43e1c]";
    default:
      return "text-[#939196]";
  }
}

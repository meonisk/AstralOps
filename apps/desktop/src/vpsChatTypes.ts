import type { PrivateCLI } from "@astralops/protocol";

export const clientNames: Record<PrivateCLI, string> = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity",
};
export type ChangedFile = { path: string; revision: number };
export type AgentPrefs = { model: string; mode: string; effort: string };
type Option = { id: string; label: string; isDefault?: boolean };
export type AgentCatalog = {
  models: (Option & { efforts: string[] })[];
  modes: Option[];
  commands?: string[];
};
export const defaultPrefs: AgentPrefs = { model: "", mode: "", effort: "" };
export const emptyCatalog: AgentCatalog = { models: [], modes: [] };
export type Question = {
  id: string;
  title: string;
  options: { label: string; value: string; description: string }[];
  multi: boolean;
  free: boolean;
  secret: boolean;
};
export type Interaction = {
  terminalOnly?: boolean;
  ticket: string;
  title: string;
  questions: Question[];
  detail: string;
};
type Operation = {
  name: string;
  state: "running" | "done" | "failed";
  ms?: number;
  exit?: number;
  lines?: number;
};
export type Turn = {
  id: number;
  stamp: string;
  prompt: string;
  answer: string;
  status: "running" | "done" | "failed";
  interaction?: Interaction;
  activity?: Operation[];
  duration_ms?: number;
  effective_model?: string;
  progress?: string;
  settings?: Partial<AgentPrefs>;
  replies?: {
    title?: string;
    stamp: string;
    channel: "terminal" | "chat";
    skipped: boolean;
  }[];
  code: string;
  files: ChangedFile[];
  more_files: boolean;
};

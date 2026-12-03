<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from "vue";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  TerminalViewerController,
  type TerminalViewerHealth,
} from "./terminalViewer";
import type { CoreClient } from "./api";

const props = defineProps<{
  api: CoreClient;
  workspaceId: string;
  terminalId: string;
  command?: string;
}>();
const emit = defineEmits<{ commandConsumed: [] }>();
let insertCommand: () => void = () => {};
const host = ref<HTMLDivElement>();
const health = ref<TerminalViewerHealth>("connecting");
const blocked = ref(false);
let dispose = () => {};
function colors() {
  return document.documentElement.dataset.theme === "dark"
    ? { background: "#181818", foreground: "#eeeeee", cursor: "#eeeeee" }
    : { background: "#f8f8f8", foreground: "#333333", cursor: "#333333" };
}
onMounted(() => {
  const term = new Terminal({
    convertEol: true,
    scrollback: 1000,
    minimumContrastRatio: 4.5,
    theme: colors(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host.value!);
  fit.fit();
  const controller = new TerminalViewerController({
    api: props.api,
    workspaceId: props.workspaceId,
    terminalId: props.terminalId,
    onOpen() {},
    onReady() {
      controller.resize(term.cols, term.rows);
    },
    onOutput(data, done) {
      term.write(data, done);
    },
    onExit() {
      term.writeln("\r\nСеанс завершён.");
    },
    onError(message) {
      term.writeln("\r\n" + message);
    },
    onHealthChange(value) {
      health.value = value;
      if (value === "healthy") blocked.value = false;
    },
    onInputBlocked() {
      blocked.value = true;
    },
  });
  insertCommand = () => {
    if (!props.command || health.value !== "healthy") return;
    term.focus();
    term.paste(props.command);
    if (!blocked.value) emit("commandConsumed");
  };
  const input = term.onData((data) => controller.input(data));
  const observer = new ResizeObserver(() => {
    fit.fit();
    controller.resize(term.cols, term.rows);
  });
  observer.observe(host.value!);
  const theme = new MutationObserver(() => {
    term.options.theme = colors();
  });
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  dispose = () => {
    theme.disconnect();
    observer.disconnect();
    input.dispose();
    controller.dispose();
    term.dispose();
  };
  controller.start();
});
onBeforeUnmount(() => dispose());
</script>
<template>
  <div class="vps-terminal-view">
    <div v-if="command" class="terminal-command">
      <span>Когда CLI готов к вводу, вставьте <code>{{ command }}</code> в строку сеанса.</span>
      <button type="button" :disabled="health !== 'healthy'" @click="insertCommand">
        {{ command === "/" ? "Показать команды /" : "Вставить команду" }}
      </button>
      <button type="button" @click="emit('commandConsumed')">Отмена</button>
    </div>
    <p
      v-if="health === 'reconnecting' || health === 'degraded' || blocked"
      role="status"
    >
      Восстанавливаем соединение с терминалом. Ввод временно приостановлен.
    </p>
    <div ref="host" class="vps-terminal-host"></div>
  </div>
</template>
<style scoped>
.vps-terminal-view {
  position: relative;
  display:flex; flex-direction:column; height:100%; min-height:0;
  padding: 8px;
}
.vps-terminal-host {
  flex:1; min-height:0;
  overflow: hidden;
}
.terminal-command { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:6px; background:var(--rail); color:var(--ink); font-size:13px; }
.terminal-command span { flex:1 1 200px; min-width:0; overflow-wrap:anywhere; }
p {
  position: absolute;
  inset: 8px 8px auto;
  z-index: 1;
  background: var(--canvas);
  padding: 8px;
}
</style>

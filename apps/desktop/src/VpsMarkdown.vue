<script lang="ts">
import MarkdownIt from "markdown-it";
import { computed, shallowRef, watch } from "vue";

function projectFile(href: string, root: string) {
  let path: string;
  try {
    path = decodeURIComponent(href.split(/[?#]/, 1)[0]);
  } catch {
    return;
  }
  if (
    !path ||
    /[\\\u0000-\u001f]/.test(path) ||
    path.startsWith("//") ||
    /^[a-z][a-z0-9+.-]*:/i.test(path)
  )
    return;
  if (path.startsWith("/")) {
    const prefix = [root, "/workspace", "/work"]
      .map((p) => p.replace(/\/$/, "") + "/")
      .find((p) => path.startsWith(p));
    if (!prefix) return;
    path = path.slice(prefix.length);
  }
  const parts = path.split("/").filter((p) => p && p !== ".");
  if (parts.length && !parts.includes("..")) return parts.join("/");
}
const parser = new MarkdownIt({ html: false, linkify: true });
parser.renderer.rules.image = () => ""; // Agent messages must never fetch remote images automatically.
parser.renderer.rules.table_open = () =>
  '<div class="chat-table-scroll" tabindex="0" role="region" aria-label="Таблица ответа"><table>';
parser.renderer.rules.table_close = () => "</table></div>";
parser.renderer.rules.link_open = (tokens, index, _options, env) => {
  const href = String(tokens[index].attrGet("href") || "");
  const escape = parser.utils.escapeHtml;
  if (/^https?:\/\//i.test(href)) {
    if (env) env.closeLink = "</a>";
    return (
      '<a href="' +
      escape(href) +
      '" target="_blank" rel="noopener noreferrer">'
    );
  }
  const path = projectFile(href, String(env?.root || ""));
  if (env) env.closeLink = path ? "</button>" : "";
  return path
    ? '<button type="button" class="chat-file-link" data-path="' +
        escape(path) +
        '" title="' +
        escape(path) +
        '">'
    : "";
};
parser.renderer.rules.link_close = (_tokens, _index, _options, env) =>
  String(env?.closeLink || "");
const mathParser = shallowRef<typeof parser>();
let loadingMath: Promise<void> | undefined;
function loadMath() {
  loadingMath ??= import("./vpsMath").then(({ enableMath }) => {
    const enhanced = new MarkdownIt({ html: false, linkify: true });
    Object.assign(enhanced.renderer.rules, parser.renderer.rules);
    mathParser.value = enableMath(enhanced);
  }).catch(() => { loadingMath = undefined; });
}
</script>
<script setup lang="ts">

const props = defineProps<{
  text: string;
  root: string;
  openFile: (path: string) => void;
}>();
const hasMath = computed(() => /\$[^$]*\$|\\\(|\\\[/.test(props.text));
watch(hasMath, enabled => { if (enabled && !mathParser.value) loadMath(); }, { immediate: true });
const html = computed(() => {
  const renderer = hasMath.value && mathParser.value ? mathParser.value : parser;
  return renderer.render(props.text, { root: props.root });
});
function follow(event: MouseEvent) {
  const target = event.target;
  const path =
    target instanceof Element
      ? target.closest<HTMLButtonElement>("button.chat-file-link")?.dataset.path
      : undefined;
  if (path) props.openFile(path);
}
</script>
<template>
  <div class="chat-markdown" @click="follow" v-html="html"></div>
</template>

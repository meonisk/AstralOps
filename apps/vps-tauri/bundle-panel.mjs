import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../desktop/dist/", import.meta.url));
const html = await readFile(path.join(dist, "vps.html"), "utf8");
const entry = html.match(/<script[^>]+src="([^"]+)"/)?.[1];
if (!entry) throw Error("Build apps/desktop before building the VPS client");
const styles = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)];
const css = await Promise.all(styles.map(m => readFile(path.join(dist, m[1]), "utf8")));
const js = await build({entryPoints:[path.join(dist, entry)], bundle:true, format:"iife", minify:true, write:false});
const script = `(async () => {
  if (location.origin !== expectedOrigin || location.pathname !== "/ui/vps.html" ||
      document.body?.innerText.trim() !== "404: Not Found") return;
  const response = await fetch("/v1/workbench", {cache:"no-store"});
  if (response.status === 401) { location.replace("/login"); return; }
  if (!response.ok) return;
  const state = await response.json();
  if (!state.workspaces || document.getElementById("root")) return;
  const style = document.createElement("style");
  style.textContent = ${JSON.stringify(css.join("\n"))};
  document.head.append(style);
  const root = document.createElement("div"); root.id = "root";
  document.body.replaceChildren(root);
  ${js.outputFiles[0].text}
})()`;
await writeFile(path.join(process.argv[2], "fallback.js"), script);

import { useEffect, useState } from "react";
import { request } from "./VpsProjects";

type Entry = { id: number; stamp: string; agent: string; path: string; kind: string };
type Page = { items: Entry[]; more: boolean };
const names: Record<string, string> = { codex: "Codex", claude: "Claude Code", agy: "Antigravity" };

export function ProjectHistory({ id }: { id: string }) {
  const base = "/manage/" + encodeURIComponent(id) + "/changes";
  const [before, setBefore] = useState<number[]>([]);
  const [page, setPage] = useState<Page>();
  const [selected, setSelected] = useState<number>();
  const [detail, setDetail] = useState<{ id: number; patch: string }>();
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");
  const cursor = before.at(-1) || 0;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await request<Page>(base + "?before=" + cursor);
        if (live) { setPage(next); setError(""); }
      } catch (e) {
        if (live) setError(String(e));
      } finally {
        if (live) timer = setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [base, cursor]);
  const current = page?.items.find(e => e.id === selected) || page?.items[0];
  const entryId = current?.id;
  useEffect(() => {
    if (!entryId) return;
    let live = true;
    setDetailError("");
    request<{ patch: string }>(base + "/" + entryId)
      .then(data => { if (live) setDetail({ id: entryId, patch: data.patch }); })
      .catch(e => { if (live) setDetailError(String(e)); });
    return () => { live = false; };
  }, [base, entryId]);
  function navigate(cursors: number[]) {
    setPage(undefined);
    setSelected(undefined);
    setBefore(cursors);
  }
  return <section className="change-history">
    <h2>История правок</h2>
    <p>Здесь сохраняются записи и замены текста, выполненные агентами через файловые инструменты AstralOps. Правки из терминала в журнал не попадают.</p>
    {error && <p role="alert">{error}</p>}
    {!page && !error && <p role="status">Загрузка истории…</p>}
    {page && !page.items.length && <p>У проекта пока нет записанных правок.</p>}
    {current && <div className="history-grid">
      <nav aria-label="Правки файлов">{page?.items.map(e => <button key={e.id} aria-current={e.id === current.id ? "true" : undefined} onClick={() => setSelected(e.id)}>
        <strong>{e.path}</strong><small>{names[e.agent] || e.agent} · {new Date(e.stamp).toLocaleString("ru-RU")}</small>
      </button>)}</nav>
      <article><h3>{current.path}</h3><small>{current.kind === "create" ? "Создание файла" : "Редактирование"} · {names[current.agent] || current.agent}</small>
        {detailError ? <p role="alert">{detailError}</p> : detail?.id === entryId && detail ? <pre aria-label="Построчная разница">{(detail.patch || "Создан пустой файл").split("\n").map((line,i) =>
          <span key={i} className={line.startsWith("+") ? "diff-add" : line.startsWith("-") ? "diff-del" : line.startsWith("@@") ? "diff-range" : ""}>{line}{"\n"}</span>)}</pre> : <p>Загрузка разницы…</p>}
      </article>
    </div>}
    <div>{before.length > 0 && <button onClick={() => navigate(before.slice(0,-1))}>Новее</button>} {page?.more && <button onClick={() => navigate([...before,page.items[page.items.length-1].id])}>Старее</button>}</div>
  </section>;
}

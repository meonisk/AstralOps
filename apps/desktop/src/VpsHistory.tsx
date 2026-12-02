import { useEffect, useMemo, useState } from "react";
import { request } from "./VpsProjects";

type Entry = { id: number; stamp: string; agent: string; path: string; kind: string };
type Page = { items: Entry[]; more: boolean; observer?: string };
const names: Record<string, string> = { filesystem: "Автор неизвестен", codex: "Codex", claude: "Claude Code", agy: "Antigravity" };


export function FilePatch({patch, empty}: {patch:string; empty:string}) {
  const rows = useMemo(() => {
    let oldLine = 0, newLine = 0, inHunk = false;
    return patch.split("\n").map(line => {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldLine = Number(match[1]); newLine = Number(match[2]); inHunk = true;
        return {line, type:"range"};
      }
      if (!inHunk) return {line, type:"meta"};
      if (line.startsWith("+")) return {line, type:"add", newLine:newLine++};
      if (line.startsWith("-")) return {line, type:"del", oldLine:oldLine++};
      if (line.startsWith(" ")) return {line, type:"context", oldLine:oldLine++,newLine:newLine++};
      return {line,type:"meta"};
    });
  },[patch]);
  const [limit,setLimit] = useState(400);
  const added=rows.filter(row=>row.type==="add").length;
  const removed=rows.filter(row=>row.type==="del").length;
  if (!added && !removed) return <p className="patch-message">{patch || empty}</p>;
  return <>
    <div className="patch-totals" aria-label="Изменения строк">
      <span className="patch-plus" title="Добавлено строк">+{added}</span>
      <span className="patch-minus" title="Удалено строк">−{removed}</span>
    </div>
    <div className="patch-scroll" role="region" aria-label="Построчная разница" tabIndex={0}>
      <div className="patch-lines">
        {rows.slice(0,limit).map((row,i) => <div key={i} className={"patch-line patch-"+row.type}>
          <div className="patch-number" aria-hidden="true">{row.oldLine}</div>
          <div className="patch-number" aria-hidden="true">{row.newLine}</div>
          <code className={"diff-"+row.type}>{row.line}</code>
        </div>)}
      </div>
    </div>
    {rows.length>limit && <button className="patch-more" onClick={()=>setLimit(n=>n+400)}>Показать ещё строки</button>}
  </>;
}

export function ProjectHistory({ id, file }: { id: string; file?: string }) {
  const [scope,setScope] = useState<string>();
  const path=file || scope;
  return <>{scope && !file && <button className="history-back" onClick={()=>setScope(undefined)}>← Все файлы проекта</button>}
    <HistoryList key={id+":"+path} id={id} file={path} narrow={setScope}/></>;
}
function HistoryList({id,file,narrow}:{id:string;file?:string;narrow:(path:string)=>void}) {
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
        const next = await request<Page>(base + "?before=" + cursor + (file ? "&file="+encodeURIComponent(file) : ""));
        if (live) { setPage(next); setError(""); }
      } catch (e) {
        if (live) setError(String(e));
      } finally {
        if (live) timer = setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [base, cursor, file]);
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
    {!file && <h2>История правок</h2>}
    {!file && page?.observer && <p className="observer-state">Общая папка · {page.observer === "connected" ? "наблюдение включено" : page.observer === "offline" ? "компьютер недоступен" : "ожидание наблюдателя Windows"}</p>}
    {error && <p role="alert">{error}</p>}
    {!page && !error && <p role="status">Загрузка истории…</p>}
    {page && !page.items.length && <p>Пока нет сохранённых изменений.</p>}
    {file && current && <label className="version-picker">
      <span>Версия файла</span>
      <select aria-label="Версия файла" value={current.id} onChange={event=>setSelected(Number(event.target.value))}>
        {page?.items.map(e=><option key={e.id} value={e.id}>{new Date(e.stamp).toLocaleString("ru-RU")} · {names[e.agent] || e.agent}</option>)}
      </select>
    </label>}
    {current && <div className={file ? "history-grid file-difference" : "history-grid"}>
      {!file && <nav aria-label="Правки файлов">{page?.items.map(e => <button key={e.id} aria-current={e.id === current.id ? "true" : undefined} onClick={() => setSelected(e.id)}>
        <strong>{e.path}</strong><small>{names[e.agent] || e.agent} · {new Date(e.stamp).toLocaleString("ru-RU")}</small>
      </button>)}</nav>}
      <article>{!file && <h3>{current.path}</h3>}<small>{{create:"Создание файла",edit:"Редактирование",delete:"Удаление",gap:"Пропуск наблюдения"}[current.kind] || current.kind} · {names[current.agent] || current.agent}</small>
        {!file && current.kind !== "gap" && <button className="history-narrow" onClick={()=>narrow(current.path)}>Все версии файла</button>}
        {detailError ? <p role="alert">{detailError}</p> : detail?.id === entryId && detail ?
          <FilePatch key={detail.id} patch={detail.patch} empty={current.kind === "delete" ? "Удалён пустой файл" : "Создан пустой файл"}/> : <p>Загрузка разницы…</p>}
      </article>
    </div>}
    <div>{before.length > 0 && <button onClick={() => navigate(before.slice(0,-1))}>Новее</button>} {page?.more && <button onClick={() => navigate([...before,page.items[page.items.length-1].id])}>Старее</button>}</div>
  </section>;
}

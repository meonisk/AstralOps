import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, ChevronRight, CircleAlert, Database, FileText, Folder, FolderOpen, History, Home, Link2, LoaderCircle, RotateCw, Search } from "lucide-react";
import { request } from "./VpsProjects";
import { ProjectHistory } from "./VpsHistory";
import type { ChangedFile } from "./VpsChat";

type Entry = { name: string; kind: "dir" | "file" | "link" | "special"; size: number };
type Listing = { entries: Entry[]; truncated: boolean; total?: number; next_offset?: number };
type Preview = { text: string | null; truncated: boolean; size: number };
type Change = { kind: string; stamp: string };
type SnapshotCache = { state: string; files: number; bytes: number; omitted: number };
type DirectoryStatus = { entries: Record<string, Change>; cache?: SnapshotCache | null };
export type FileTab = "file" | "history";
const cache = new Map<string,{ data: Promise<unknown>; until: number }>();

function cached<T>(url: string, ttl: number) {
  const hit = cache.get(url);
  if (hit && hit.until > Date.now()) return hit.data as Promise<T>;
  if (cache.size >= 96) cache.delete(cache.keys().next().value!);
  const data = request<T>(url).catch(e => {
    if (cache.get(url)?.data === data) cache.delete(url);
    throw e;
  });
  cache.set(url,{data,until:Date.now()+ttl});
  return data;
}
function clearProjectCache(id: string) {
  for (const url of cache.keys()) if (url.startsWith("/manage/"+id+"/")) cache.delete(url);
}
function useDirectoryStatus(id: string, path: string, refresh: number, visible: boolean) {
  const url = "/manage/"+id+"/file-status?path="+encodeURIComponent(path);
  const [result, setResult] = useState<{url: string; data?: DirectoryStatus; failed?: boolean}>();
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let reading=false;
    async function read() {
      if(reading) return;
      reading=true;
      clearTimeout(timer);
      if (!document.hidden) {
        try {
          const data = await request<DirectoryStatus>(url);
          if (active) setResult({url, data});
        } catch {
          if (active) setResult(previous => ({url, data: previous?.url === url ? previous.data : undefined, failed:true}));
        }
      }
      reading=false;
      if (active) timer = setTimeout(read, 6000);
    }
    function onEdit(e:Event){const ws=(e as CustomEvent).detail;if(!ws || ws===id) void read();}
    window.addEventListener("astralops:chat-edits",onEdit);
    void read();
    return () => {active = false; clearTimeout(timer);window.removeEventListener("astralops:chat-edits",onEdit);};
  }, [id,url, refresh, visible]);
  return result?.url === url ? result : undefined;
}

const cacheLabels: Record<string, string> = {
  scanning: "Сохраняются исходные версии",
  ready: "Исходные версии сохранены",
  waiting: "Ожидание папки",
  offline: "Компьютер недоступен",
  limited: "Кэш заполнен частично",
};
function CacheSummary({cache: info}: {cache: SnapshotCache}) {
  const scanning = info.state === "scanning";
  const Icon = scanning ? LoaderCircle : info.state === "ready" ? Check : info.state === "limited" ? CircleAlert : Database;
  const number = new Intl.NumberFormat("ru");
  return <details className="snapshot-summary" data-state={info.state}>
    <summary><Icon size={14} className={scanning ? "snapshot-spinner" : ""} aria-hidden="true"/>
      <span>{cacheLabels[info.state] || "Кэш исходных версий"}</span><ChevronDown size={12} aria-hidden="true"/></summary>
    <dl><div><dt>Файлов в кэше</dt><dd>{number.format(info.files)}</dd></div>
      <div><dt>На VPS, сжато</dt><dd>{number.format(Math.ceil(info.bytes / 1024))} КиБ</dd></div>
      {info.omitted > 0 && <div><dt>Пропущено</dt><dd>{number.format(info.omitted)}</dd></div>}
    </dl>
  </details>;
}
const markers: Record<string,{label:string; short:string}> = {
  edit: {label:"Изменён", short:"Изм."},
  create: {label:"Создан", short:"Нов."},
  delete: {label:"Удалён", short:"Удал."},
  dir: {label:"Есть изменения в папке", short:"•"},
};
type BranchProps = {
  id: string; path: string; selected: string; choose: (p:string, tab:FileTab)=>void;
  enter: (p:string)=>void; refresh: number; query: string; changesOnly: boolean; visible: boolean;
};
function Subdirectory(props:BranchProps) {
  const result = useDirectoryStatus(props.id, props.path, props.refresh, props.visible);
  return <Branch {...props} status={result?.data} failed={result?.failed}/>;
}
function Branch({id,path,selected,choose,enter,refresh,query,changesOnly,visible,status,failed}: BranchProps & {status?: DirectoryStatus; failed?: boolean}) {
  const [data,setData] = useState<Listing>();
  const [error,setError] = useState("");
  const [loading,setLoading] = useState(false);
  const [changeLimit,setChangeLimit] = useState(200);
  const [open,setOpen] = useState(() => new Set<string>());
  const generation = useRef(0);
  const url = "/manage/"+id+"/tree?path="+encodeURIComponent(path)+"&q="+encodeURIComponent(query);
  useEffect(()=>{
    if (changesOnly) return;
    const seq = ++generation.current;
    setError(""); setData(undefined); setLoading(false);
    cached<Listing>(url,30000).then(v => {if (seq===generation.current) setData(v);})
      .catch(e => {if(seq===generation.current) setError(String(e));});
    return () => {generation.current++;};
  },[url,refresh,changesOnly]);
  useEffect(()=>{
    const prefix=path ? path+"/":"";
    if(selected.startsWith(prefix)){
      const parts=selected.slice(prefix.length).split("/");
      if(parts.length>1) setOpen(s => new Set([...s,prefix+parts[0]]));
    }
  },[path,selected]);
  async function more(){
    if(!data || loading) return;
    const seq=generation.current;
    setLoading(true); setError("");
    try {
      const next=await cached<Listing>(url+"&offset="+data.next_offset,30000);
      if(seq===generation.current) setData({...next,entries:[...new Map([...data.entries,...next.entries].map(e=>[e.name,e])).values()]});
    } catch(e){if(seq===generation.current) setError(String(e));}
    finally{if(seq===generation.current) setLoading(false);}
  }
  let entries = data?.entries;
  let moreChanges = 0;
  if (entries && status?.entries && !changesOnly && !data?.truncated) {
    const seen = new Set(entries.map(entry => entry.name));
    const needle = query.toLocaleLowerCase();
    const extras: Entry[] = [];
    for (const [name, change] of Object.entries(status.entries)) {
      if (!seen.has(name) && name.toLocaleLowerCase().includes(needle)) {
        extras.push({name,kind:change.kind === "dir" ? "dir" : "file",size:0});
        if (extras.length >= 200) break;
      }
    }
    if (extras.length) entries = [...entries, ...extras];
  }
  if (changesOnly) {
    const names = Object.keys(status?.entries || {}).filter(name => name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    names.sort((a,b) => Number(status!.entries[b].kind === "dir") - Number(status!.entries[a].kind === "dir") || a.localeCompare(b,"ru",{numeric:true}));
    moreChanges = Math.max(0,names.length-changeLimit);
    entries = status ? names.slice(0,changeLimit).map(name=>({name,kind:status.entries[name].kind==="dir"?"dir":"file",size:0})) : undefined;
  }
  const problem = changesOnly ? failed && "Метки изменений временно недоступны" : error;
  return <ul className="file-branch">
    {problem && <li role="status">{problem}</li>}
    {!entries && !problem && <li><small>Чтение каталога…</small></li>}
    {entries && !entries.length && <li><small>{query ? "Совпадений нет" : changesOnly ? "Записанных изменений нет" : "Пустая папка"}</small></li>}
    {entries?.map(entry=>{
      const child=path ? path+"/"+entry.name : entry.name;
      const dir=entry.kind==="dir", expanded=open.has(child);
      const change = status?.entries && Object.hasOwn(status.entries,entry.name) ? status.entries[entry.name] : undefined;
      const marker=change && (markers[dir?"dir":change.kind] || markers.edit);
      return <li key={child}><div className="file-row" data-change={marker && (dir?"dir":change.kind)}>
        <button className="file-entry" aria-expanded={dir?expanded:undefined} aria-current={selected===child?"true":undefined}
          disabled={!dir && entry.kind!=="file"} title={marker ? child+" · "+marker.label+(dir?"":" · Открыть разницу") : child} onClick={()=>{
            if(!dir) return choose(child, marker ? "history":"file");
            setOpen(current=>{const next=new Set(current); if(expanded) next.delete(child); else next.add(child); return next;});
          }}>
          {dir ? <>{expanded?<ChevronDown size={12}/>:<ChevronRight size={12}/>}
            {expanded?<FolderOpen size={15}/>:<Folder size={15}/>}</> :
            entry.kind==="file"?<FileText size={15}/>:<Link2 size={15}/>}
          <span className="file-name">{entry.name}</span>
          {marker && <span className="file-mark" aria-label={marker.label}>{marker.short}</span>}
        </button>
        {dir && <button className="enter-dir" title={"Перейти в "+child} aria-label={"Перейти в "+child} onClick={()=>enter(child)}><ArrowRight size={13}/></button>}
      </div>
      {dir && expanded && <Subdirectory id={id} path={child} selected={selected} choose={choose} enter={enter} refresh={refresh} query="" changesOnly={changesOnly} visible={visible}/>}
      </li>;
    })}
    {!changesOnly && data?.truncated && <li><button disabled={loading} onClick={()=>void more()}>{loading?"Загрузка…":"Показать ещё"} · {data.entries.length} из {data.total ?? "…"}</button></li>}
    {moreChanges>0 && <li><button onClick={()=>setChangeLimit(n=>n+200)}>Показать ещё · {moreChanges}</button></li>}
  </ul>;
}
export function FileTree({id,selected,choose,revision,visible,taskFiles,agentName,root}:{id:string;selected:string;choose:(p:string,tab:FileTab)=>void;revision:number;visible:boolean;taskFiles:ChangedFile[];agentName:string;root:string}){
  const [path,setPath]=useState(() => selected.split("/").slice(0,-1).join("/"));
  const [input,setInput]=useState("");
  const [query,setQuery]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [changesOnly,setChangesOnly]=useState(false);
  const result=useDirectoryStatus(id,path,refresh,visible);
  useEffect(()=>{const t=setTimeout(()=>setQuery(input.trim()),220);return ()=>clearTimeout(t);},[input]);
  function reload(){clearProjectCache(id);setRefresh(r=>r+1);}
  const lastRevision=useRef(revision);
  useEffect(()=>{
    if(lastRevision.current !== revision) {
      lastRevision.current=revision;
      clearProjectCache(id);
      setRefresh(r=>r+1);
    }
  },[id,revision]);
  function enter(next:string){setPath(next);setInput("");setQuery("");}
  return <section className="explorer">
    <div className="side-heading"><h2>Файлы проекта</h2><button aria-label="Обновить дерево" onClick={reload}><RotateCw size={14}/></button></div>
    {!!taskFiles.length && <div className="tree-task-files"><small>Последняя задача · {agentName}</small>
      {taskFiles.filter(f=>f.path.startsWith(root.replace(/\/$/,"")+"/")).slice(0,8).map(f=>{
        const path=f.path.slice(root.replace(/\/$/,"").length+1);
        return <button key={f.path} title={path} onClick={()=>choose(path,"history")}><FileText size={13}/><span>{path}</span></button>;
      })}</div>}
    {result?.data?.cache && <CacheSummary cache={result.data.cache}/>}
    <div className="explorer-filters" role="group" aria-label="Файлы в дереве">
      <button aria-pressed={!changesOnly} onClick={()=>setChangesOnly(false)}>Все файлы</button>
      <button aria-pressed={changesOnly} onClick={()=>setChangesOnly(true)}><History size={13}/>Изменённые</button>
    </div>
    <div className="file-crumbs" aria-label="Путь к каталогу"><button title="Корень проекта" aria-label="Корень проекта" onClick={()=>enter("")}><Home size={14}/></button>
      {path.split("/").filter(Boolean).map((part,i,arr)=><span key={i}><ChevronRight size={11}/><button onClick={()=>enter(arr.slice(0,i+1).join("/"))}>{part}</button></span>)}
      {!path && <small>Корень проекта</small>}
    </div>
    <label className="project-search file-search"><Search size={14}/><input aria-label="Найти в текущей папке" type="search" placeholder="Найти в этой папке" value={input} onChange={e=>setInput(e.target.value)}/></label>
    {result?.failed && !changesOnly && <small role="status">Метки изменений временно недоступны</small>}
    <Branch key={path} id={id} path={path} query={query} selected={selected} choose={choose} enter={enter} refresh={refresh} changesOnly={changesOnly} visible={visible} status={result?.data} failed={result?.failed}/>
  </section>;
}
export function FilePreview({id,path,root,tab,setTab}:{id:string;path:string;root?:string;tab:FileTab;setTab:(t:FileTab)=>void}){
  const [data,setData]=useState<Preview>();
  const [error,setError]=useState("");
  const [version,setVersion]=useState(0);
  const url="/manage/"+id+"/file?path="+encodeURIComponent(path);
  useEffect(()=>{
    let live=true;
    async function read(){try{const next=await cached<Preview>(url,5000);if(live){setData(next);setError("");}}catch(e){if(live)setError(String(e));}}
    if(tab==="file") void read();
    return ()=>{live=false;};
  },[url,tab,version]);
  return <section className="preview">
    <div className="file-inspector"><FileText size={21}/><div><h2>{path.split("/").pop()}</h2>{path.includes("/") && <small>{path.slice(0,path.lastIndexOf("/"))}/</small>}</div></div>
    <div className="inspector-tabs"><button aria-pressed={tab==="file"} onClick={()=>setTab("file")}><FileText size={14}/>Содержимое</button>
      {root && <button aria-pressed={tab==="history"} onClick={()=>setTab("history")}><History size={14}/>История файла</button>}
      {tab==="file" && <button aria-label="Обновить файл" onClick={()=>{cache.delete(url);setVersion(v=>v+1);}}><RotateCw size={14}/></button>}
    </div>
    {tab==="history" && root ? <ProjectHistory id={id} file={root.replace(/\/$/,"")+"/"+path}/> :
      <>{error && <p role="alert">{error}</p>}{data ? <><small>{data.size.toLocaleString("ru")} байт{data.truncated?" · первые 64 КиБ":""}</small>
        {data.text===null ? <p>Для этого формата текстовый просмотр недоступен.</p>:data.text ? <div className="code-surface" tabIndex={0} aria-label="Текст файла">
          <div aria-hidden="true" className="line-numbers">{data.text.split("\n").map((_,i)=>i+1).join("\n")}</div>
          <pre>{data.text}</pre></div> : <p>Пустой файл</p>}</>:!error && <p>Загрузка…</p>}</>}
  </section>;
}

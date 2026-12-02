import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, FileText, Folder, FolderOpen, History, Home, Link2, RotateCw, Search } from "lucide-react";
import { request } from "./VpsProjects";
import { ProjectHistory } from "./VpsHistory";

type Entry = { name: string; kind: "dir" | "file" | "link" | "special"; size: number };
type Listing = { entries: Entry[]; truncated: boolean; total?: number; next_offset?: number };
type Preview = { text: string | null; truncated: boolean; size: number };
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
type BranchProps = {
  id: string; path: string; selected: string; choose: (p:string)=>void;
  enter: (p:string)=>void; refresh: number; query: string;
};
function Branch({id,path,selected,choose,enter,refresh,query}: BranchProps) {
  const [data,setData] = useState<Listing>();
  const [error,setError] = useState("");
  const [loading,setLoading] = useState(false);
  const [open,setOpen] = useState(() => new Set<string>());
  const generation = useRef(0);
  const url = "/manage/"+id+"/tree?path="+encodeURIComponent(path)+"&q="+encodeURIComponent(query);
  useEffect(()=>{
    const seq = ++generation.current;
    setError(""); setData(undefined); setLoading(false);
    cached<Listing>(url,30000).then(v => {if (seq===generation.current) setData(v);})
      .catch(e => {if(seq===generation.current) setError(String(e));});
    return () => {generation.current++;};
  },[url,refresh]);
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
  return <ul className="file-branch">
    {error && <li role="alert">{error}</li>}
    {!data && !error && <li><small>Чтение каталога…</small></li>}
    {data && !data.entries.length && <li><small>{query ? "Совпадений нет" : "Пустая папка"}</small></li>}
    {data?.entries.map(entry=>{
      const child=path ? path+"/"+entry.name : entry.name;
      const dir=entry.kind==="dir", expanded=open.has(child);
      return <li key={child}><div className="file-row">
        <button className="file-entry" aria-expanded={dir?expanded:undefined} aria-current={selected===child?"true":undefined}
          disabled={!dir && entry.kind!=="file"} title={child} onClick={()=>{
            if(!dir) return choose(child);
            setOpen(current=>{const next=new Set(current); if(expanded) next.delete(child); else next.add(child); return next;});
          }}>
          {dir ? <>{expanded?<ChevronDown size={12}/>:<ChevronRight size={12}/>}
            {expanded?<FolderOpen size={15}/>:<Folder size={15}/>}</> :
            entry.kind==="file"?<FileText size={15}/>:<Link2 size={15}/>}
          <span>{entry.name}</span>
        </button>
        {dir && <button className="enter-dir" title={"Перейти в "+child} aria-label={"Перейти в "+child} onClick={()=>enter(child)}><ArrowRight size={13}/></button>}
      </div>
      {dir && expanded && <Branch id={id} path={child} selected={selected} choose={choose} enter={enter} refresh={refresh} query=""/>}
      </li>;
    })}
    {data?.truncated && <li><button disabled={loading} onClick={()=>void more()}>{loading?"Загрузка…":"Показать ещё"} · {data.entries.length} из {data.total ?? "…"}</button></li>}
  </ul>;
}
export function FileTree({id,selected,choose,revision}:{id:string;selected:string;choose:(p:string)=>void;revision:number}){
  const [path,setPath]=useState(() => selected.split("/").slice(0,-1).join("/"));
  const [input,setInput]=useState("");
  const [query,setQuery]=useState("");
  const [refresh,setRefresh]=useState(0);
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
    <div className="file-crumbs" aria-label="Путь к каталогу"><button title="Корень проекта" aria-label="Корень проекта" onClick={()=>enter("")}><Home size={14}/></button>
      {path.split("/").filter(Boolean).map((part,i,arr)=><span key={i}><ChevronRight size={11}/><button onClick={()=>enter(arr.slice(0,i+1).join("/"))}>{part}</button></span>)}
      {!path && <small>Корень проекта</small>}
    </div>
    <label className="project-search file-search"><Search size={14}/><input aria-label="Найти в текущей папке" type="search" placeholder="Найти в этой папке" value={input} onChange={e=>setInput(e.target.value)}/></label>
    <Branch key={path} id={id} path={path} query={query} selected={selected} choose={choose} enter={enter} refresh={refresh}/>
  </section>;
}
export function FilePreview({id,path,root}:{id:string;path:string;root?:string}){
  const [tab,setTab]=useState<"file"|"history">("file");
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
    <div className="file-inspector"><FileText size={21}/><div><h2>{path.split("/").pop()}</h2><small>{path}</small></div></div>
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

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Pencil, Plus, RefreshCw, TerminalSquare, X } from "lucide-react";
import type { PrivateCLI } from "@astralops/protocol";
import { ProjectChat,clientNames,type ChangedFile } from "./VpsChat";
import { request } from "./VpsProjects";

import { emptyCatalog,type AgentCatalog,type AgentPrefs } from "./VpsAgentSettings";

type Thread={settings?:Partial<AgentPrefs>;id:string;title:string;linked:boolean;last_used:string;terminal?:string;running:boolean;waiting?:boolean;live?:boolean};
type Catalog={items:Thread[];notice:string;account?:string;catalog?:AgentCatalog};

export function Conversations({id,client,selectClient,terminal,changed,root,openFile}:{
  root:string;openFile:(p:string)=>void;
  id:string;client:PrivateCLI;selectClient:(c:PrivateCLI)=>void;terminal:(thread?:string,turn?:number)=>Promise<void>;
  changed:(files:ChangedFile[])=>void;
}){
  const base="/manage/"+id+"/chat-list/"+client, key="astralops.conversation."+id+"."+client;
  const [catalog,setCatalog]=useState<AgentCatalog>(emptyCatalog);
  const [items,setItems]=useState<Thread[]>([]);
  const [selected,setSelected]=useState(()=>{try{return localStorage.getItem(key)||"";}catch{return "";}});
  const [busy,setBusy]=useState(false),[syncing,setSyncing]=useState(false);
  const [renaming,setRenaming]=useState(false),[title,setTitle]=useState("");
  const [error,setError]=useState(""),[notice,setNotice]=useState("");
  const [account,setAccount]=useState("checking");
  const [revision,setRevision]=useState(0);
  const current=items.find(t=>t.id===selected)||items[0];
  const active=useRef(true);
  const syncGeneration=useRef(0);
  const indexGen=useRef(0);
  const refresh=useCallback(async()=>{
    const n=++indexGen.current;
    const value=await request<Catalog>(base);
    if(active.current && n===indexGen.current){setItems(value.items);setCatalog(value.catalog||emptyCatalog);setAccount(value.account || "unknown");}
  },[base]);
  useEffect(()=>{
    active.current=true;
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){try{if(!document.hidden)await refresh();}catch(e){if(active.current)setError(String(e));}
      finally{if(active.current)timer=setTimeout(poll,6500);}}
    void poll();
    return ()=>{active.current=false;clearTimeout(timer);};
  },[refresh]);
  useEffect(()=>{
    if(current){setSelected(current.id);try{localStorage.setItem(key,current.id);}catch{}}
    setRenaming(false);changed([]);setNotice("");
  },[current?.id,key,changed]);
  const sync=useCallback(async(list:boolean)=>{
    if(document.hidden)return;
    const gen=++syncGeneration.current;setSyncing(true);
    try{
      const notes:string[]=[];
      if(list){const result=await request<Catalog>(base+"/sync","POST");if(result.notice)notes.push(result.notice);}
      if(current?.linked && !current.running){
        const result=await request<{notice:string}>("/manage/"+id+"/chat/"+client+"/"+current.id+"/sync","POST");
        if(result.notice)notes.push(result.notice);
      }
      if(active.current && gen===syncGeneration.current){await refresh();setNotice(notes.join(" "));setRevision(n=>n+1);}
    }catch(e){if(active.current && gen===syncGeneration.current)setError(String(e));}
    finally{if(active.current && gen===syncGeneration.current)setSyncing(false);}
  },[base,current?.id,current?.linked,current?.running,id,client,refresh]);
  useEffect(()=>{
    if(!current)return;
    void sync(true);
    const interval=setInterval(()=>void sync(true),45000);
    function visible(){if(!document.hidden)void sync(true);}
    document.addEventListener("visibilitychange",visible);
    return ()=>{clearInterval(interval);document.removeEventListener("visibilitychange",visible);};
  },[sync]);
  async function create(){
    if(busy)return;setBusy(true);setError("");
    try{const item=await request<{id:string}>(base,"POST",{request:crypto.randomUUID()});
      await refresh();if(active.current)setSelected(item.id);}
    catch(e){if(active.current)setError(String(e));}
    finally{if(active.current)setBusy(false);}
  }
  async function rename(){
    if(!current || !title.trim() || busy)return;
    setBusy(true);setError("");
    try{await request("/manage/"+id+"/chat/"+client+"/"+current.id+"/rename","POST",{title:title.trim()});
      await refresh();if(active.current)setRenaming(false);}
    catch(e){if(active.current)setError(String(e));}finally{if(active.current)setBusy(false);}
  }
  return <section className="conversation-desk" aria-label="Переписки проекта">
    <div className="conversation-bar"><label>Агент<select aria-label="Агент чата" value={client} onChange={e=>selectClient(e.target.value as PrivateCLI)}>
      {Object.entries(clientNames).map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>
      <label className="thread-picker">Переписка<select aria-label="Выбрать переписку" value={current?.id||""} onChange={e=>setSelected(e.target.value)}>
        {items.map(t=><option key={t.id} value={t.id}>{t.title}{t.waiting?" · ждёт ответа":t.running?" · выполняется":t.terminal?" · в терминале":""}</option>)}
      </select></label>
      <button onClick={()=>void create()} disabled={busy}><Plus size={14}/> Новый чат</button>
      <button title="Переименовать чат" aria-label="Переименовать чат" disabled={!current || busy} onClick={()=>{setTitle(current!.title);setRenaming(true);}}><Pencil size={14}/></button>
      <button title="Синхронизировать с CLI" aria-label="Синхронизировать с CLI" disabled={syncing} onClick={()=>void sync(true)}><RefreshCw size={14} className={syncing?"sync-spinner":""}/></button>
      {client==="codex" && (account==="signed_out"?<button onClick={()=>void terminal()} title="Вход в Codex для проектов этого VPS">Войти в Codex на VPS</button>:<small className="thread-notice" role="status">{account==="chatgpt"?"VPS · ChatGPT":account==="api_key"?"VPS · API-ключ":account==="signed_in"?"VPS · вход выполнен":account==="checking" || syncing?"VPS · проверяем вход…":"VPS · статус входа неизвестен"}</small>)}
      {client!=="codex" && <button title="Открыть профиль агента на этом VPS" onClick={()=>void terminal()}>Аккаунт на VPS</button>}
      {current?.linked && !current.running && <button className="thread-cli" title="Открыть этот разговор в терминале" disabled={!!current.running || busy}
        onClick={()=>void terminal(current.id)}><TerminalSquare size={14}/>{current.terminal?"К терминалу чата":"Продолжить в CLI"}</button>}
    </div>
    {renaming && <form className="thread-rename" onSubmit={e=>{e.preventDefault();void rename();}}>
      <input aria-label="Название чата" autoFocus maxLength={100} value={title} onChange={e=>setTitle(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setRenaming(false);}}/>
      <button disabled={busy || !title.trim()} aria-label="Сохранить название"><Check size={15}/></button><button type="button" aria-label="Отменить переименование" onClick={()=>setRenaming(false)}><X size={15}/></button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {notice && <small className="thread-notice" role="status">{notice}</small>}
    {current && <ProjectChat key={current.id} id={id} client={client} thread={current.id} revision={revision} initialPrefs={current.settings} catalog={catalog} saved={prefs=>{++indexGen.current;setItems(list=>list.map(t=>t.id===current.id?{...t,settings:prefs}:t));}} root={root} openFile={openFile}
      inTerminal={!!current.terminal && !current.live} openTask={turn=>void terminal(current.id,turn)} terminal={()=>void terminal()} changed={changed}/>}
  </section>;
}

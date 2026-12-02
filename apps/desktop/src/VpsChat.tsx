import { Button, IconButton, Theme } from "@radix-ui/themes";
import "@radix-ui/themes/tokens/base.css";
import "@radix-ui/themes/tokens/colors/blue.css";
import "@radix-ui/themes/tokens/colors/slate.css";
import "@radix-ui/themes/components.css";
import { lazy, memo, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUp, Check, ChevronDown, FileDiff, LoaderCircle, MessageSquare, TerminalSquare } from "lucide-react";
import type { PrivateCLI } from "@astralops/protocol";
import { request } from "./VpsProjects";
import { AgentSettings, defaultPrefs, type AgentPrefs, type AgentCatalog } from "./VpsAgentSettings";
import { FilePatch } from "./VpsHistory";

function subscribeAppearance(update:()=>void){
  const observer=new MutationObserver(update);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
  return ()=>observer.disconnect();
}
const appearance=()=>document.documentElement.dataset.theme==="dark"?"dark":"light";

export const clientNames: Record<PrivateCLI,string> = { codex:"Codex", claude:"Claude Code", agy:"Antigravity" };
export type ChangedFile = { path:string; revision:number };
type Question={id:string;title:string;options:{label:string;value:string;description:string}[];multi:boolean;free:boolean;secret:boolean};
type Interaction={terminalOnly?:boolean;ticket:string;title:string;questions:Question[];detail:string};
type Operation={name:string;state:"running"|"done"|"failed";ms?:number;exit?:number;lines?:number};
type Turn = { id:number; stamp:string; prompt:string; answer:string; status:"running"|"done"|"failed";interaction?:Interaction;
  activity?:Operation[]; duration_ms?:number;effective_model?:string;progress?:string; settings?:Partial<AgentPrefs>; replies?:{title?:string;stamp:string;channel:"terminal"|"chat";skipped:boolean}[]; code:string; files:ChangedFile[]; more_files:boolean };
type Page = { items:Turn[]; more:boolean };
type Draft = {text:string; key:string};
const commands=[
  {id:"/explain",label:"Разобрать код",prompt:"Объясни, как работает код, и укажи связанные файлы."},
  {id:"/plan",label:"Составить план",prompt:"Предложи план решения по шагам. Дождись моего ответа перед изменением файлов."},
  {id:"/review",label:"Проверить изменения",prompt:"Проверь изменения проекта. Укажи возможные ошибки и предложи проверки."},
];
function matchCommand(text:string){
  const match=/^(\/[a-z]*)(?:\s([\s\S]*))?$/i.exec(text);
  if(!match)return null;
  const prefix=match[1].toLowerCase();
  if(match[2]!==undefined && !commands.some(c=>c.id===prefix))return null;
  return {prefix,context:match[2] || ""};
}
const emptyDraft = ():Draft => ({text:"", key:crypto.randomUUID()});
const Markdown = lazy(()=>import("./VpsMarkdown"));
const elapsed=(ms:number)=>ms<1000?"< 1 с":Math.round(ms/1000)+" с";
function loadDraft(key:string):Draft {
  try { const v=JSON.parse(sessionStorage.getItem(key) || "null");
    if (typeof v?.text === "string" && typeof v?.key === "string") return v;
  } catch { /* Storage is optional. */ }
  return emptyDraft();
}

function RecordedPatch({id,file}:{id:string;file:ChangedFile}) {
  const [open,setOpen]=useState(false);
  const [patch,setPatch]=useState<string>();
  const [error,setError]=useState("");
  useEffect(()=>{
    if (!open || patch !== undefined) return;
    let active=true;
    setError("");
    request<{patch:string}>(`/manage/${id}/changes/${file.revision}`).then(v=>{if(active)setPatch(v.patch);})
      .catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[id,file.revision,open,patch]);
  return <div className="chat-patch">
    <button aria-expanded={open} onClick={()=>setOpen(!open)} title={file.path}><FileDiff size={14}/>{file.path}<ChevronDown size={13}/></button>
    {open && (patch !== undefined ? <FilePatch patch={patch} empty="Содержимое совпадает"/> :
      <small role="status">{error || "Загрузка разницы…"}</small>)}
  </div>;
}

function InteractionForm({card,base}:{card:Interaction;base:string}){
  const [selected,setSelected]=useState<Record<string,string[]>>({});
  const [custom,setCustom]=useState<Record<string,string>>({});
  const [error,setError]=useState("");
  const [state,setState]=useState<"idle"|"sending"|"sent">("idle");
  const busy=useRef(false);
  const answers=Object.fromEntries(card.questions.map(q=>{
    const values=selected[q.id] || [];
    const text=custom[q.id] || "";
    return [q.id,Array.from(new Set(text.trim() || (q.secret && text) ? [...values,text] : values))];
  }));
  function choose(q:Question,value:string){
    if(!q.multi)setCustom(old=>({...old,[q.id]:""}));
    setSelected(old=>{
      const previous=old[q.id] || [];
      const next=previous.includes(value)?previous.filter(v=>v!==value):[...previous,value];
      return {...old,[q.id]:q.multi?next:[value]};
    });
  }
  function typeAnswer(q:Question,text:string){
    if(!q.multi && text)setSelected(old=>({...old,[q.id]:[]}));
    setCustom(old=>({...old,[q.id]:text}));
  }
  async function reply(skip:boolean){
    if(busy.current)return;
    busy.current=true;
    setError("");setState("sending");
    try{
      await request(base+"/reply","POST",{ticket:card.ticket,skip,answers:skip?{}:answers});
      setState("sent");
    }catch(e){busy.current=false;setState("idle");setError(String(e));}
  }
  return <form className="chat-interaction" onSubmit={e=>{e.preventDefault();void reply(false);}}>
    <strong>{card.title}</strong>{card.detail && <pre>{card.detail}</pre>}
    {card.questions.map(q=><fieldset key={q.id} disabled={state!=="idle"}><legend>{q.title}</legend>
      {q.options.map(o=><label key={o.value}><input type={q.multi?"checkbox":"radio"} name={card.ticket+q.id}
        checked={selected[q.id]?.includes(o.value)||false} onChange={()=>choose(q,o.value)}/><span>{o.label}{o.description && <small>{o.description}</small>}</span></label>)}
      {q.free && <input aria-label={q.options.length?"Свой ответ":q.title} placeholder="Ваш ответ" type={q.secret?"password":"text"}
        autoComplete="off" maxLength={4096} value={custom[q.id] || ""} onChange={e=>typeAnswer(q,e.target.value)}/>}
    </fieldset>)}
    <div><Button type="submit" size="2" disabled={state!=="idle" || card.questions.some(q=>!answers[q.id].length || answers[q.id].length>32)}>{state==="sending"?"Отправляем…":state==="sent"?"Передано агенту":"Отправить выбор"}</Button>
      <Button type="button" variant="soft" color="gray" disabled={state!=="idle"} onClick={()=>void reply(true)}>Пропустить</Button></div>{error && <p role="alert">{error}</p>}
  </form>;
}
const Exchange = memo(function Exchange({turn,id,name,terminal,openTask,base,root,openFile}:{root:string;openFile:(p:string)=>void;openTask:(turn:number)=>void;turn:Turn;id:string;name:string;terminal:()=>void;base:string}) {
  const [all,setAll]=useState(false);
  const time=new Date(turn.stamp);
  return <article className="chat-exchange">
    <div className="chat-question"><span className="chat-byline">Вы <time dateTime={turn.stamp} title={time.toLocaleString("ru")}>{time.toLocaleTimeString("ru",{hour:"2-digit",minute:"2-digit"})}</time></span>
      <p>{turn.prompt}</p></div>
    <div className="chat-answer" data-state={turn.status}><div className="chat-byline"><span className="agent-glyph"><MessageSquare size={13}/></span>{name}
      {(turn.effective_model || turn.settings?.model) && <small>{turn.effective_model || turn.settings?.model}</small>}{turn.status!=="running" && turn.duration_ms!=null && <small>· {elapsed(turn.duration_ms)}</small>}
      {turn.status==="done" && <Check size={13} aria-label="Задача завершена"/>}</div>
      {!!turn.activity?.length && <details className="chat-operations"><summary>Действия агента · {turn.activity.length}</summary><ul>{turn.activity.map((op,i)=><li key={i}>
        <code>{op.name}</code><span>{op.state==="failed"?"Ошибка":op.state==="running"?(turn.status==="running"?"Выполняется":"Без результата"):"Готово"}{op.exit!=null && " · код "+op.exit}{op.ms!=null && " · "+elapsed(op.ms)}{op.lines!=null && " · строк в выводе: "+op.lines}</span>
      </li>)}</ul></details>}
      {turn.progress && <p className="chat-progress-note">{turn.progress}</p>}
      {turn.status==="running" ? turn.interaction?<div className="task-request">{turn.interaction.terminalOnly?<div className="chat-interaction"><strong>{turn.interaction.title}</strong><span>Агент ждёт ответа в терминале этой задачи.</span></div>:<InteractionForm key={turn.interaction.ticket} base={base} card={turn.interaction}/>}<Button size="2" variant="surface" className="task-terminal-action" onClick={()=>openTask(turn.id)}><TerminalSquare size={15}/> Ответить в терминале задачи</Button></div>:<div role="status" className="chat-working"><LoaderCircle size={14}/> Выполняет задачу…</div> :
        turn.status==="failed" ? <p role="alert">{turn.answer}</p> :
        <div className="chat-markdown"><Suspense fallback={<p>{turn.answer}</p>}>
          <Markdown text={turn.answer} root={root} openFile={openFile}/>
        </Suspense></div>}
      {turn.replies?.map((reply,index)=><small key={index} className="thread-notice">{reply.title && <strong>{reply.title} · </strong>}{reply.skipped?"Запрос пропущен":"Ответ передан"} {reply.channel==="terminal"?"в терминале задачи":"в чате"}</small>)}
      {turn.code==="login_required" && <button className="chat-login" onClick={terminal}><TerminalSquare size={14}/> Открыть терминал для входа</button>}
      {!!turn.files.length && <div className="chat-changes"><small>Правки в задаче · {turn.files.length}{turn.more_files?"+":""}</small>
        {(all ? turn.files : turn.files.slice(0,4)).map(f=><RecordedPatch key={f.revision} id={id} file={f}/>)}
        {turn.files.length>4 && <button onClick={()=>setAll(!all)}>{all?"Свернуть":"Показать ещё · "+(turn.files.length-4)}</button>}
      </div>}
    </div>
  </article>;
});

export function ProjectChat({id,client,thread,revision,inTerminal,terminal,openTask,changed,root,openFile,catalog,initialPrefs,saved}:{
  saved:(prefs:AgentPrefs)=>void;
  root:string;openFile:(path:string)=>void;catalog:AgentCatalog;initialPrefs?:Partial<AgentPrefs>;
  id:string;client:PrivateCLI;thread:string;revision:number;inTerminal:boolean;terminal:()=>void;openTask:(turn:number)=>void;
  changed:(files:ChangedFile[])=>void;
}) {
  const base=`/manage/${id}/chat/${client}/${thread}`;
  const draftKey="astralops.draft."+id+"."+client+"."+thread;
  const [editedPrefs,setEditedPrefs]=useState<AgentPrefs>();
  const [saving,setSaving]=useState(false);
  const prefs=editedPrefs||{...defaultPrefs,...initialPrefs};
  const [draft,setDraft]=useState(()=>loadDraft(draftKey));
  const [turns,setTurns]=useState<Turn[]>([]);
  const editor=useRef<HTMLTextAreaElement>(null);
  const [showCommands,setShowCommands]=useState(false);
  const [commandIndex,setCommandIndex]=useState(0);
  const match=matchCommand(draft.text);
  const choices=commands.filter(c=>!match || c.id.startsWith(match.prefix));
  const menu=showCommands && choices.length>0;
  function insertCommand(command:typeof commands[number]){
    const context=match?match.context:draft.text;
    const text=command.prompt+"\n\n"+context;
    if(text.length>8000){setSendError("Шаблон и черновик вместе превышают лимит в 8000 символов.");return;}
    setSendError("");setDraft({text,key:crypto.randomUUID()});
    setShowCommands(false);editor.current?.focus();
  }
  const [more,setMore]=useState(false);
  const [older,setOlder]=useState(false);
  const [ready,setReady]=useState(false);
  const [sending,setSending]=useState(false);
  const [readError,setReadError]=useState("");
  const [sendError,setSendError]=useState("");
  const [refresh,setRefresh]=useState(0);
  const scroll=useRef<HTMLDivElement>(null);
  const atBottom=useRef(true);
  const latest=useRef<Turn | undefined>(undefined);
  const pending=useRef(false);
  const alive=useRef(true);
  const stamp=useRef("");
  const lastSync=useRef(revision);
  const name=clientNames[client];
  const running=turns.at(-1)?.status==="running";
  const awaiting=running && !!turns.at(-1)?.interaction;
  useEffect(()=>{alive.current=true; return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    try { if(draft.text) sessionStorage.setItem(draftKey,JSON.stringify(draft)); else sessionStorage.removeItem(draftKey); } catch {}
  },[draftKey,draft]);
  useEffect(()=>{
    let active=true,reading=false;
    let timer:ReturnType<typeof setTimeout>;
    async function read(){
      if(!active || reading || document.hidden) return;
      clearTimeout(timer);
      reading=true;
      const last=latest.current;
      const after=last ? last.id-(last.status==="running" || lastSync.current!==revision?1:0) : 0;
      try {
        const page=await request<Page>(base+"?after="+after);
        if(!active) return;
        lastSync.current=revision;
        if(!last || page.more) setMore(page.more);
        if(page.items.length){
          latest.current=page.items.at(-1);
          setTurns(prev=>!last || page.more ? page.items : [...prev.filter(t=>t.id<=after),...page.items]);
          const files=latest.current!.files;
          const fingerprint=latest.current!.id+"/"+(files[0]?.revision ?? 0);
          if(fingerprint!==stamp.current){stamp.current=fingerprint;changed(files);}
        } else if(!last) changed([]);
        setReady(true);setReadError("");
      }catch(e){if(active)setReadError(String(e));}
      finally{
        reading=false;
        if(active)timer=setTimeout(read,latest.current?.status==="running"?1200:10000);
      }
    }
    void read();
    document.addEventListener("visibilitychange",read);
    return ()=>{active=false;clearTimeout(timer);document.removeEventListener("visibilitychange",read);};
  },[base,changed,refresh,revision]);
  useEffect(()=>{
    if(atBottom.current && scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
  },[turns]);
  async function loadOlder(){
    if(older || !turns.length) return;
    setOlder(true); const first=turns[0].id;
    const height=scroll.current?.scrollHeight || 0;
    try {
      const page=await request<Page>(base+"?before="+first);
      if(!alive.current) return;
      atBottom.current=false;
      setTurns(prev=>[...page.items.filter(t=>t.id<(prev[0]?.id ?? Infinity)),...prev]);setMore(page.more);
      requestAnimationFrame(()=>{if(scroll.current)scroll.current.scrollTop+=scroll.current.scrollHeight-height;});
    }catch(e){if(alive.current)setReadError(String(e));}
    finally{if(alive.current)setOlder(false);}
  }
  async function savePrefs(next:AgentPrefs){
    if(saving)return;
    setSaving(true);setEditedPrefs(next);setSendError("");
    try{const result=await request<{settings:AgentPrefs}>(base+"/settings","POST",next);if(alive.current)saved(result.settings);}
    catch(e){if(alive.current)setSendError(String(e));}
    finally{if(alive.current){setEditedPrefs(undefined);setSaving(false);}}
  }
  async function submit(){
    if(!ready || saving || inTerminal || pending.current || running || !draft.text.trim()) return;
    pending.current=true;setSending(true);setSendError("");
    try{
      await request(base,"POST",{request:draft.key,prompt:draft.text.trim(),settings:prefs});
      if(!alive.current) return;
      setShowCommands(false);setDraft(emptyDraft());atBottom.current=true;
      setReady(false);setRefresh(r=>r+1);
    }catch(e){if(alive.current)setSendError(String(e));}
    finally{pending.current=false;if(alive.current)setSending(false);}
  }
  const theme=useSyncExternalStore(subscribeAppearance,appearance);
  return <Theme asChild appearance={theme} accentColor="blue" grayColor="slate" radius="medium" hasBackground={false}><section className="project-chat" aria-label="Чат проекта">
    <div className="chat-scroll" ref={scroll} onScroll={e=>{const el=e.currentTarget;atBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<48;}}>
      <div className="chat-column">
        {more && <button className="chat-older" disabled={older} onClick={()=>void loadOlder()}>Предыдущие сообщения</button>}
        {turns.map(turn=><Exchange key={turn.id} turn={turn} id={id} name={name} root={root} openFile={openFile} terminal={terminal} openTask={openTask} base={base}/>)}
        {!turns.length && <div className="chat-empty"><span className="empty-glyph"><MessageSquare size={22}/></span>
          <h2>{ready?"Что сделаем в проекте?":readError?"Чат недоступен":"Загружаем переписку…"}</h2>
          {ready && <><p>Напишите задачу своими словами или начните с шаблона.</p>
            {!draft.text && <div className="chat-starters">{commands.map(c=><Button size="2" variant="surface" color="gray" key={c.id} onClick={()=>insertCommand(c)}>{c.label}</Button>)}</div>}</>}</div>}
      </div>
    </div>
    <form className="chat-composer" onSubmit={e=>{e.preventDefault();if(menu)insertCommand(choices[commandIndex]||choices[0]);else void submit();}}>
      {(readError || sendError) && <p role="alert">{sendError || readError}</p>}
      <textarea aria-describedby={menu?"command-hint":undefined} ref={editor} aria-label="Задача агенту" placeholder={running?"Черновик следующего сообщения…":`Напишите задачу для ${name}…`} value={draft.text}
        maxLength={8000} disabled={sending} rows={2}
        onChange={e=>{setDraft({text:e.target.value,key:crypto.randomUUID()});setShowCommands(!!matchCommand(e.target.value));setCommandIndex(0);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(menu && e.key==="Escape"){e.preventDefault();setShowCommands(false);return;}
          if(menu && (e.key==="ArrowDown" || e.key==="ArrowUp")){e.preventDefault();setCommandIndex(i=>(i+(e.key==="ArrowDown"?1:-1)+choices.length)%choices.length);return;}
          if(menu && e.key==="Enter" && !e.shiftKey){e.preventDefault();insertCommand(choices[commandIndex]||choices[0]);return;}
          if(e.key==="Enter" && !e.shiftKey){e.preventDefault();void submit();}}}/>
      {menu && <div className="command-list" aria-label="Шаблоны задач" onKeyDown={e=>{if(e.key==="Escape"){setShowCommands(false);editor.current?.focus();}}}>
        <small id="command-hint" aria-live="polite">{choices[commandIndex]?.label} · ↑ ↓ выбрать · Enter вставить · Esc закрыть</small>
        {choices.map((c,i)=><button type="button" key={c.id} data-selected={i===commandIndex} onClick={()=>insertCommand(c)}><code>{c.id}</code>{c.label}</button>)}
      </div>}
      <AgentSettings client={client} value={prefs} catalog={catalog} change={next=>void savePrefs(next)} disabled={saving || sending || !!running}/>
      <div className="composer-bar"><Button type="button" size="1" variant="soft" className="command-toggle" aria-expanded={menu} title="Вставить шаблон задачи" disabled={sending} onClick={()=>{setShowCommands(!menu);setCommandIndex(0);editor.current?.focus();}}>/ Команды</Button>{awaiting?<button type="button" className="jump-question" onClick={()=>{const card=scroll.current?.querySelector<HTMLElement>(".task-request");card?.scrollIntoView({block:"center"});card?.querySelector<HTMLElement>("input,button")?.focus({preventScroll:true});}}>К вопросу агента ↑</button>:
        <span>{inTerminal?"Завершите связанный терминал, чтобы писать в чате":running?"Агент работает · можно писать черновик":name}</span>}
        <small title="Enter отправляет сообщение, Shift+Enter добавляет строку">Shift+Enter · новая строка</small>
        <IconButton type="submit" size="2" className="chat-send" aria-label={menu?"Вставить шаблон":"Отправить задачу"} title={menu?"Вставить шаблон · Enter":"Отправить задачу · Enter"} disabled={sending || (!menu && (!ready || saving || inTerminal || running || !draft.text.trim()))}><ArrowUp size={18}/></IconButton>
      </div>
    </form>
  </section></Theme>;
}

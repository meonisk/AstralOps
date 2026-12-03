"""Workspace-scoped chat catalogue and projection of native CLI transcripts."""
from contextlib import closing
import datetime
import hashlib
import json
import re
import sys
import time
import uuid

import chat

UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}",re.I)
catalogues={}
MODES={"codex":[{"id":"auto","label":"Auto · проверка разрешений"}],
       "claude":[{"id":"manual","label":"Вручную"},{"id":"auto","label":"Auto"},{"id":"acceptEdits","label":"Принимать правки"},{"id":"plan","label":"Планирование"}]}
EFFORTS=("none","minimal","low","medium","high","xhigh","max")
OPTION=re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:-]{0,119}")

def catalog(ws,client):
    data=catalogues.get((ws,client),{})
    return {"models":data.get("models",[]),"commands":data.get("commands",[]),"modes":MODES.get(client,data.get("modes",[]))}

def remember_catalog(ws,client,data):
    if not isinstance(data,dict):return
    clean={}
    for kind in ("models","modes"):
        rows=[]
        for item in (data.get(kind) or [])[:200]:
            if not isinstance(item,dict) or not isinstance(item.get("id"),str) or not OPTION.fullmatch(item["id"]):continue
            row={"id":item["id"],"label":str(item.get("label") or item["id"])[:100],"isDefault":item.get("isDefault") is True}
            if kind=="models":row["efforts"]=[e for e in EFFORTS if e in (item.get("efforts") or [])]
            if item.get("defaultEffort") in EFFORTS:row["defaultEffort"]=item["defaultEffort"]
            rows.append(row)
        clean[kind]=rows
    commands=data.get("commands")
    if isinstance(commands,list):
        clean["commands"]=list(dict.fromkeys(name for name in commands[:2048]
            if isinstance(name,str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_:-]{0,119}",name)))
    else:
        clean["commands"]=catalogues.get((ws,client),{}).get("commands",[])
    catalogues[ws,client]=clean

def preferences(ws,client,selected,value):
    previous=json.loads(selected["settings"])
    if value is None:return previous
    if not isinstance(value,dict) or set(value)!={"model","effort","mode"} or not all(isinstance(s,str) and len(s)<=120 for s in value.values()):
        raise ValueError("Некорректные параметры агента")
    options=catalog(ws,client)
    model=next((m for m in options["models"] if (m["id"]==value["model"] if value["model"] else m["isDefault"])),None)
    if value["model"] and not model and value["model"]!=previous.get("model"):
        raise ValueError("Модель недоступна. Синхронизируйте список CLI.")
    if value["effort"] and not (model and value["effort"] in model["efforts"]) and (value["model"],value["effort"])!=(previous.get("model"),previous.get("effort")):
        raise ValueError("Модель не поддерживает выбранный уровень рассуждения.")
    if value["mode"] and value["mode"] not in {m["id"] for m in options["modes"]} and value["mode"]!=previous.get("mode"):
        raise ValueError("Режим недоступен для этого агента.")
    return value

def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def schema(cx):
    cx.execute("""CREATE TABLE IF NOT EXISTS threads(
        id TEXT PRIMARY KEY, workspace TEXT NOT NULL, client TEXT NOT NULL, title TEXT NOT NULL,
        native TEXT, last_used TEXT NOT NULL, legacy INTEGER NOT NULL DEFAULT 0,
        terminal TEXT, launching REAL, UNIQUE(workspace,client,native))""")
    cx.execute("CREATE INDEX IF NOT EXISTS threads_scope ON threads(workspace,client,last_used)")
    if "live_run" not in {r[1] for r in cx.execute("PRAGMA table_info(threads)")}:
        cx.execute("ALTER TABLE threads ADD COLUMN live_run TEXT")
    cx.execute("""CREATE TABLE IF NOT EXISTS turn_replies(run TEXT NOT NULL,ticket TEXT NOT NULL,
               stamp TEXT NOT NULL,channel TEXT NOT NULL,skipped INTEGER NOT NULL,PRIMARY KEY(run,ticket))""")
    if "title" not in {r[1] for r in cx.execute("PRAGMA table_info(turn_replies)")}:
        cx.execute("ALTER TABLE turn_replies ADD COLUMN title TEXT")
    if "thread" not in {r[1] for r in cx.execute("PRAGMA table_info(turns)")}:
        cx.execute("ALTER TABLE turns ADD COLUMN thread TEXT")
        cx.execute("ALTER TABLE turns ADD COLUMN native_key TEXT")
        cx.execute("ALTER TABLE turns ADD COLUMN wire_digest TEXT")
    for table,cols in (("threads",{"settings":"TEXT NOT NULL DEFAULT '{}'"}),("turns",{"settings":"TEXT NOT NULL DEFAULT '{}'","activity":"TEXT NOT NULL DEFAULT '[]'","duration_ms":"INTEGER","effective_model":"TEXT","progress":"TEXT"})):
        present={r[1] for r in cx.execute("PRAGMA table_info("+table+")")}
        for name,definition in cols.items():
            if name not in present:cx.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")
    cx.execute("CREATE UNIQUE INDEX IF NOT EXISTS turn_source ON turns(thread,native_key)")
    cx.execute("CREATE INDEX IF NOT EXISTS thread_history ON turns(thread,id)")
    for ws,client in cx.execute("SELECT DISTINCT workspace,client FROM turns WHERE thread IS NULL").fetchall():
        thread=default(cx,ws,client)
        cx.execute("UPDATE turns SET thread=? WHERE workspace=? AND client=? AND thread IS NULL",(thread,ws,client))


def default(cx,ws,client):
    ident=uuid.uuid5(uuid.NAMESPACE_URL,"astralops/legacy/"+ws+"/"+client).hex
    cx.execute("INSERT OR IGNORE INTO threads(id,workspace,client,title,last_used,legacy) VALUES(?,?,?,?,?,1)",
               (ident,ws,client,"Переписка проекта",now()))
    return ident


def owned(cx,ws,client,ident):
    row=cx.execute("SELECT * FROM threads WHERE id=? AND workspace=? AND client=?",(ident,ws,client)).fetchone()
    if not row:
        raise ValueError("Чат не найден в выбранном проекте")
    return row


def add(ws,client,key,title=""):
    ident=uuid.uuid5(uuid.NAMESPACE_URL,ws+"/"+client+"/"+key).hex
    with closing(chat.db()) as cx,cx:
        cx.execute("INSERT OR IGNORE INTO threads(id,workspace,client,title,last_used) VALUES(?,?,?,?,?)",
                   (ident,ws,client,title.strip()[:100] or "Новый чат",now()))
    return ident


def public(ws,client):
    with closing(chat.db()) as cx:
        rows=cx.execute("""SELECT id,title,settings,native IS NOT NULL AS linked,last_used,terminal,live_run IS NOT NULL AS live,
            EXISTS(SELECT 1 FROM turns WHERE thread=threads.id AND status='running') AS running
            FROM threads WHERE workspace=? AND client=? ORDER BY last_used DESC,id""",(ws,client))
        return [{**dict(row),"settings":json.loads(row["settings"])} for row in rows]


def discover(ws,client,items):
    with closing(chat.db()) as cx,cx:
        cx.execute("BEGIN IMMEDIATE")
        if cx.execute("SELECT 1 FROM turns WHERE workspace=? AND client=? AND status='running'",(ws,client)).fetchone():
            return
        for item in items:
            native=item.get("id","")
            if UUID.fullmatch(native):
                cx.execute("""INSERT OR IGNORE INTO threads(id,workspace,client,title,native,last_used)
                    VALUES(?,?,?,?,?,?)""",(uuid.uuid4().hex,ws,client,item["title"][:100],native,now()))


def import_activity(cx,ident,key,item):
    activity=json.dumps(item["activity"][-64:],ensure_ascii=False) if isinstance(item.get("activity"),list) else None
    duration=item.get("durationMs") if isinstance(item.get("durationMs"),int) else None
    progress=item["progress"][:4096] if isinstance(item.get("progress"),str) else None
    if any(v is not None for v in (activity,duration,progress)):
        cx.execute("""UPDATE turns SET activity=coalesce(?,activity),duration_ms=coalesce(?,duration_ms),progress=coalesce(?,progress)
            WHERE thread=? AND native_key=? AND (activity IS NOT coalesce(?,activity) OR duration_ms IS NOT coalesce(?,duration_ms) OR progress IS NOT coalesce(?,progress))""",
            (activity,duration,progress,ident,key,activity,duration,progress))

def import_turns(ws,client,ident,native,items):
    with closing(chat.db()) as cx,cx:
        cx.execute("BEGIN IMMEDIATE")
        thread=owned(cx,ws,client,ident)
        if thread["native"]!=native or cx.execute("SELECT 1 FROM turns WHERE thread=? AND status='running'",(ident,)).fetchone():
            return
        touched=False
        for item in items:
            key=str(item["key"])
            prompt,answer=item["prompt"][:131072],item["answer"][:131072]
            if not prompt or not answer: continue
            existing=cx.execute("SELECT id,answer FROM turns WHERE thread=? AND native_key=?",(ident,key)).fetchone()
            if existing:
                import_activity(cx,ident,key,item)
                if existing["answer"]!=answer:
                    cx.execute("UPDATE turns SET answer=? WHERE id=?",(answer,existing["id"]))
                    touched=True
                continue
            # A native user message belongs to a submitted turn only if its exact input matches.
            local=cx.execute("""SELECT id FROM turns WHERE thread=? AND native_key IS NULL AND
                (prompt=? OR wire_digest=?)
                AND (status='done' OR code='interrupted') ORDER BY id LIMIT 1""",(ident,prompt,hashlib.sha256(prompt.encode()).hexdigest())).fetchone()
            if local:
                cx.execute("UPDATE turns SET native_key=?,answer=?,status='done',code='' WHERE id=?",(key,answer,local["id"]))
            else:
                token=uuid.uuid4().hex
                cx.execute("""INSERT INTO turns(workspace,client,thread,request,run,prompt,answer,status,stamp,native_key)
                  VALUES(?,?,?,?,?,?,?,'done',?,?)""",(ws,client,ident,"cli-"+token,token,prompt,answer,item.get("stamp") or now(),key))
            import_activity(cx,ident,key,item)
            touched=True
        if touched:cx.execute("UPDATE threads SET last_used=? WHERE id=?",(now(),ident))


def get(ws,client,ident):
    with closing(chat.db()) as cx:
        return dict(owned(cx,ws,client,ident))


def reconcile(ws,tabs):
    with closing(chat.db()) as cx,cx:
        for row in cx.execute("SELECT id,client,terminal,launching FROM threads WHERE workspace=? AND (terminal IS NOT NULL OR launching IS NOT NULL)",(ws,)).fetchall():
            term=tabs.get(row["terminal"]) or {}
            if (row["terminal"] and not (term.get("workspace_id")==ws and term.get("shell")==row["client"] and term.get("status")=="open")
                or row["launching"] and time.time()-row["launching"]>180):
                cx.execute("UPDATE threads SET terminal=NULL,launching=NULL,live_run=NULL WHERE id=?",(row["id"],))


def claim_terminal(ws,client,ident,turn=None):
    with closing(chat.db()) as cx,cx:
        cx.execute("BEGIN IMMEDIATE")
        row=owned(cx,ws,client,ident)
        active=cx.execute("SELECT id,run FROM turns WHERE thread=? AND status='running'",(ident,)).fetchone()
        if turn is not None and (not active or active["id"]!=turn):
            raise chat.Busy("Эта задача уже завершилась. Её результат доступен в чате.")
        if turn is None and active:
            raise chat.Busy("Для выполняющейся задачи откройте «Терминал задачи».")
        target=active["run"] if turn is not None else None
        if row["terminal"] and row["live_run"]==target:return row["terminal"]
        if not target and not row["native"]:raise ValueError("Сохранённая сессия CLI ещё не создана.")
        if row["launching"]:raise chat.Busy("Терминал уже открывается.")
        cx.execute("UPDATE threads SET launching=?,terminal=NULL,live_run=? WHERE id=?",(time.time(),target,ident))


def bind_terminal(ident,term):
    with closing(chat.db()) as cx,cx:
        cx.execute("UPDATE threads SET launching=NULL,terminal=?,live_run=CASE WHEN ? IS NULL THEN NULL ELSE live_run END WHERE id=?",(term,term,ident))


def terminal_target(ws,client,term):
    # The daemon allocates the PTY ID before the portal can bind it to a thread.
    # An unrelated terminal can never consume this launch, even for the same agent.
    if not chat.STORE.exists():return ""
    with closing(chat.db()) as cx:
        if not cx.execute("SELECT 1 FROM sqlite_master WHERE name='threads'").fetchone():return ""
        for _ in range(150):
            row=cx.execute("SELECT native,live_run FROM threads WHERE workspace=? AND client=? AND terminal=?",(ws,client,term)).fetchone()
            if row:
                if row["live_run"] and re.fullmatch(r"[a-f0-9]{32}",row["live_run"]):return "live:"+row["live_run"]
                if not UUID.fullmatch(row[0]):raise ValueError("Invalid native session")
                return row[0]
            if not cx.execute("SELECT 1 FROM threads WHERE workspace=? AND client=? AND launching>?",(ws,client,time.time()-180)).fetchone():return ""
            time.sleep(.1)
    raise RuntimeError("Время ожидания привязки терминала истекло")


if __name__=="__main__":
    print(terminal_target(*sys.argv[1:4]))

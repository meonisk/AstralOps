"""Durable private CLI conversations for the single-owner VPS portal."""
import asyncio
from contextlib import closing
import json
import hashlib
import os
from pathlib import Path
import signal
import sqlite3
import uuid

import changes
import projects
import threads
import task_terminal

STORE = Path.home() / ".AstralOps" / "chat.sqlite"
PAGE = 12
OUTPUT_LIMIT = 128 * 1024
CLIENTS = ("codex","claude","agy")
jobs = set()
waiting = {}


def respond(ws,client,ident,request,channel="chat"):
    for record in waiting.values():
        scope,card,future=record
        if scope!=(ws,client,ident) or card["ticket"]!=request.get("ticket") or future.done():
            continue
        skip=request.get("skip")
        answers=request.get("answers")
        if type(skip) is not bool or not isinstance(answers,dict):
            raise ValueError("Некорректный ответ")
        if card.get("form") and not skip:
            if channel!="terminal" or answers or not isinstance(request.get("content"),dict):
                raise ValueError("Ответьте на эту форму в терминале задачи.")
        elif not skip:
            if set(answers)!={q["id"] for q in card["questions"]}:raise ValueError("Ответьте на каждый вопрос")
            for q in card["questions"]:
                values=answers[q["id"]]
                if (not isinstance(values,list) or not 1<=len(values)<=32 or (not q["multi"] and len(values)!=1)
                    or not all(isinstance(v,str) and 0<len(v)<=4096 for v in values)
                    or not q["free"] and not set(values)<={o["value"] for o in q["options"]}):
                    raise ValueError("Проверьте выбранные ответы")
        reply={"ticket":card["ticket"],"skip":skip,"answers":{} if skip else answers}
        if card.get("form") and not skip:reply["content"]=request["content"]
        future.set_result((channel,reply))
        return
    raise Busy("Запрос уже закрыт или на него ответили с другого устройства.")


def db():
    cx = sqlite3.connect(STORE, timeout=8)
    cx.row_factory = sqlite3.Row
    return cx


def initialize():
    STORE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(db()) as cx, cx:
        cx.execute("BEGIN IMMEDIATE")
        cx.execute("""CREATE TABLE IF NOT EXISTS turns(
            id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, client TEXT NOT NULL,
            request TEXT NOT NULL, run TEXT NOT NULL UNIQUE, prompt TEXT NOT NULL,
            stamp TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            status TEXT NOT NULL DEFAULT 'running', answer TEXT NOT NULL DEFAULT '',
            code TEXT NOT NULL DEFAULT '', UNIQUE(workspace,request))""")
        cx.execute("CREATE INDEX IF NOT EXISTS conversation ON turns(workspace,client,id)")
        threads.schema(cx)
        cx.execute("DROP INDEX IF EXISTS active")
        cx.execute("CREATE UNIQUE INDEX IF NOT EXISTS active_thread ON turns(thread) WHERE status='running'")
        return [r[0] for r in cx.execute("SELECT run FROM turns WHERE status='running'")]


class Busy(ValueError):
    pass


def reserve(ws, client, key, prompt, thread=None, settings=None):
    with closing(db()) as cx, cx:
        cx.execute("BEGIN IMMEDIATE")
        thread=thread or threads.default(cx,ws,client)
        selected=threads.owned(cx,ws,client,thread)
        old = cx.execute("SELECT * FROM turns WHERE workspace=? AND request=?", (ws,key)).fetchone()
        if old:
            if old["client"] != client or old["prompt"] != prompt or old["thread"] != thread:
                raise ValueError("Этот запрос уже использован для другой задачи")
            return old["id"], None
        if (selected["terminal"] and not selected["live_run"]) or selected["launching"]:
            raise Busy("Этот разговор открыт в CLI. Завершите связанный терминал, чтобы продолжить в чате.")
        if cx.execute("SELECT 1 FROM turns WHERE thread=? AND status='running'", (thread,)).fetchone():
            raise Busy("В этом чате уже выполняется задача.")
        if selected["live_run"]:
            cx.execute("UPDATE threads SET terminal=NULL,live_run=NULL WHERE id=?",(thread,))
        if cx.execute("SELECT count(*) FROM turns WHERE status='running'").fetchone()[0] >= 3:
            raise Busy("Все три исполнителя заняты. Повторите отправку после завершения одной из задач.")
        run = uuid.uuid4().hex
        prefs=json.dumps(threads.preferences(ws,client,selected,settings),sort_keys=True)
        row = cx.execute("INSERT INTO turns(workspace,client,request,run,prompt,thread,settings) VALUES(?,?,?,?,?,?,?)",
                         (ws,client,key,run,prompt,thread,prefs))
        cx.execute("UPDATE threads SET settings=? WHERE id=?",(prefs,thread))
        title=prompt.splitlines()[0][:80] if selected["title"]=="Новый чат" else selected["title"]
        cx.execute("UPDATE threads SET title=?,last_used=? WHERE id=?",(title,threads.now(),thread))
        return row.lastrowid, run


def history(ws, client, after, before, thread=None):
    with closing(db()) as cx,cx:
        thread=thread or threads.default(cx,ws,client)
        threads.owned(cx,ws,client,thread)
        rows = cx.execute("""SELECT id,run,stamp,prompt,status,answer,code,settings,activity,duration_ms,effective_model,progress FROM turns
            WHERE thread=? AND id>? AND (?=0 OR id<?)
            ORDER BY id DESC LIMIT ?""", (thread,after,before,before,PAGE+1)).fetchall()
        receipts={}
        for r in cx.execute("""SELECT run,title,channel,stamp,skipped FROM turn_replies
            WHERE run IN (SELECT run FROM turns WHERE thread=? AND id>? AND (?=0 OR id<?) ORDER BY id DESC LIMIT ?)
            ORDER BY rowid""",(thread,after,before,before,PAGE)):
            receipts.setdefault(r["run"],[]).append({k:r[k] for k in ("title","channel","stamp","skipped")})
    items = []
    if rows:
        with closing(changes.connection(ws)) as journal:
            for row in reversed(rows[:PAGE]):
                files = journal.execute("""SELECT c.path,max(c.id) AS revision FROM chat_changes t
                    JOIN changes c ON c.id=t.change_id WHERE t.run=? GROUP BY c.path
                    ORDER BY revision DESC LIMIT 201""",(row["run"],)).fetchall()
                pending=waiting.get(row["run"])
                card=pending[1] if pending and not pending[2].done() else None
                if card and card.get("form"):
                    card={"ticket":card["ticket"],"title":card["title"],"terminalOnly":True}
                replies=receipts.get(row["run"],[])
                items.append({**{k:row[k] for k in row.keys() if k != "run"},
                              "settings":json.loads(row["settings"]),"activity":json.loads(row["activity"]),"replies":replies,
                              "interaction":card,
                              "files":[dict(f) for f in files[:200]], "more_files":len(files)>200})
    return {"items":items, "more":len(rows)>PAGE}


def instructions(ws, client, row):
    with closing(db()) as cx:
        current = cx.execute("SELECT prompt,thread FROM turns WHERE workspace=? AND client=? AND id=?", (ws,client,row)).fetchone()
        thread=threads.owned(cx,ws,client,current["thread"])
        if thread["native"] or not thread["legacy"]:return current["prompt"].encode()
        previous = cx.execute("""SELECT prompt,answer FROM turns WHERE thread=?
            AND status='done' AND id<? ORDER BY id DESC LIMIT 8""",(thread["id"],row)).fetchall()
    transcript = []
    budget = 32 * 1024
    for prompt, answer in previous:
        message = {"user":prompt,"assistant":answer[:3500]}
        size = len(json.dumps(message,ensure_ascii=False).encode())
        if size > budget:
            break
        transcript.insert(0,message)
        budget -= size
    return ("Работай в выбранном проекте через инструменты astralops_remote. "
            "Для изменений файлов используй write, edit или multiedit этого сервера. "
            "Если проект недоступен, сообщи об этом.\n"
            + ("Предыдущие сообщения:\n"+json.dumps(transcript,ensure_ascii=False)+"\n" if transcript else "")
            + "Текущая задача пользователя:\n"+current["prompt"]).encode()


def finish(run, status, code, message):
    with closing(db()) as cx, cx:
        cx.execute("UPDATE turns SET duration_ms=coalesce(duration_ms,max(0,round((julianday('now')-julianday(stamp))*86400000))), status=?,code=?,answer=? WHERE run=? AND status='running'",
                   (status,code,message,run))


async def remove_container(run):
    proc = await asyncio.create_subprocess_exec("docker","rm","-f","astralops-chat-"+run,
        stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL)
    try:
        await asyncio.wait_for(proc.wait(), 10)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()


async def read_output(stream,limit=OUTPUT_LIMIT):
    parts = bytearray()
    total = 0
    while chunk := await stream.read(16384):
        total += len(chunk)
        parts.extend(chunk[:max(0,limit-len(parts))])
    return parts.decode(errors="replace").strip(), total > limit


def native_env(mode,run):
    return {"HOME":str(Path.home()),"PATH":os.defpath+":/usr/local/bin","TMPDIR":"/run/astralops-portal",
            "ASTRALOPS_HELPER":str(projects.INSTALL/"astralopsd"),"ASTRALOPS_NATIVE_MODE":mode,
            "ASTRALOPS_CONTAINER_NAME":"astralops-chat-"+run}


async def execute(ws, client, row, run):
    proc = None
    status, code, answer = "failed", "agent_failed", "Агент завершил работу с ошибкой. Проверьте его в отдельном терминале."
    try:
        try:
            await asyncio.to_thread(projects.core, "/v1/workspaces/"+ws+"/connect", {}, 150)
        except Exception:
            code,answer = "workspace_unavailable","Не удалось подключить проект. Проверьте состояние предоставляющего компьютера."
            return
        prompt = await asyncio.to_thread(instructions,ws,client,row)
        with closing(db()) as cx,cx:
            turn=cx.execute("SELECT thread,settings FROM turns WHERE id=?",(row,)).fetchone()
            ident=turn["thread"]
            prefs=json.loads(turn["settings"])
            if client=="codex" and prefs:
                model=next((m for m in threads.catalog(ws,client)["models"] if (m["id"]==prefs["model"] if prefs["model"] else m["isDefault"])),None)
                if model:
                    prefs["model"]=model["id"]
                    prefs["effort"]=prefs["effort"] or model.get("defaultEffort","")
            old=threads.owned(cx,ws,client,ident)["native"]
            cx.execute("UPDATE turns SET wire_digest=? WHERE id=?",(hashlib.sha256(prompt).hexdigest(),row))
        env=dict(native_env("turn",run),ASTRALOPS_CHAT_RUN=run)
        proc = await asyncio.create_subprocess_exec("bash",str(projects.INSTALL/"run.sh"),client,ws,old or "",
            env=env,start_new_session=True,limit=1024*1024,stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
        async def exchange():
            proc.stdin.write(json.dumps({"prompt":prompt.decode(),"settings":prefs}).encode()+b"\n")
            await proc.stdin.drain()
            payload={}
            async for line in proc.stdout:
                data=json.loads(line)
                if isinstance(data.get("progress"),str):
                    with closing(db()) as cx,cx:cx.execute("UPDATE turns SET progress=? WHERE run=?",(data["progress"][:4096],run))
                    continue
                if "activity" in data:
                    with closing(db()) as cx,cx:cx.execute("UPDATE turns SET activity=? WHERE run=?",(json.dumps(data["activity"][-64:],ensure_ascii=False),run))
                    continue
                if data.get("catalog"):threads.remember_catalog(ws,client,data["catalog"])
                if data.get("binding"):
                    binding=data["binding"]
                    if not threads.UUID.fullmatch(binding) or old and binding!=old:raise ValueError("CLI session mismatch")
                    with closing(db()) as cx,cx:
                        cx.execute("UPDATE threads SET native=? WHERE id=? AND native IS NULL",(binding,ident))
                        if isinstance(data.get("model"),str) and threads.OPTION.fullmatch(data["model"]):
                            cx.execute("UPDATE turns SET effective_model=? WHERE run=?",(data["model"],run))
                if "ask" in data:
                    card=data["ask"]
                    if not threads.UUID.fullmatch(card["ticket"]) or not (card["questions"] or card.get("form")) or len(line)>180000:
                        raise ValueError("Invalid interactive request")
                    future=asyncio.get_running_loop().create_future()
                    waiting[run]=((ws,client,ident),card,future)
                    try:
                        ended=asyncio.create_task(proc.wait())
                        try:
                            await asyncio.wait((future,ended),return_when=asyncio.FIRST_COMPLETED)
                            if not future.done():raise ValueError("CLI closed during request")
                            channel,reply=future.result()
                        finally:
                            ended.cancel()
                            await asyncio.gather(ended,return_exceptions=True)
                        proc.stdin.write(json.dumps(reply).encode()+b"\n")
                        await proc.stdin.drain()
                        with closing(db()) as cx,cx:
                            cx.execute("INSERT INTO turn_replies(run,ticket,stamp,channel,skipped,title) VALUES(?,?,?,?,?,?)",
                                       (run,card["ticket"],threads.now(),channel,reply["skip"],card["title"][:300]))
                    finally:
                        waiting.pop(run,None)
                else:
                    payload=data
            return payload
        payload,(err,_),rc=await asyncio.wait_for(asyncio.gather(exchange(),read_output(proc.stderr),proc.wait()),1200)
        if rc == 0 and isinstance(payload.get("answer"),str) and threads.UUID.fullmatch(payload.get("binding","")):
            if old and payload["binding"]!=old:raise ValueError("CLI session mismatch")
            with closing(db()) as cx,cx:
                cx.execute("UPDATE threads SET native=? WHERE id=?",(payload["binding"],ident))
                if isinstance(payload.get("durationMs"),int):cx.execute("UPDATE turns SET duration_ms=? WHERE run=?",(payload["durationMs"],run))
            status,code,answer = "done","",payload["answer"]
        elif payload.get("error")=="login_required" or any(term in err.lower() for term in
                 ("authentication required","unauthorized","401","not logged in","/login","please sign in","missing bearer","authentication failed","sign in with","not authenticated")):
            code,answer = "login_required","Войдите в аккаунт агента на этом VPS через терминал и отправьте задачу ещё раз."
            if not old:
                with closing(db()) as cx,cx:cx.execute("UPDATE threads SET native=NULL WHERE id=?",(ident,))
        elif not rc:
            code,answer = "empty_reply","Агент завершил работу без текстового ответа."
    except asyncio.CancelledError:
        code,answer = "interrupted","Служба перезапустилась во время задачи. Проверьте записанные изменения перед повторной отправкой."
        raise
    except asyncio.TimeoutError:
        code,answer = "timeout","Истекли 20 минут выполнения. Записанные изменения доступны в проекте."
    except (ValueError,TypeError):
        code,answer = "native_response","Не удалось прочитать ответ сессии CLI."
    except OSError:
        code,answer = "launcher_unavailable","Не удалось запустить приватный клиент на VPS."
    finally:
        try:
            if proc and proc.returncode is None:
                await remove_container(run)
                if proc.returncode is None:
                    try:
                        os.killpg(proc.pid,signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                    await proc.wait()
        finally:
            await asyncio.to_thread(finish,run,status,code,answer)


async def start(ws, client, key, prompt, thread=None, settings=None):
    # Reserve and dispatch together, even if the submitting browser disconnects.
    row, run = reserve(ws,client,key,prompt,thread,settings)
    if run:
        task = asyncio.create_task(execute(ws,client,row,run))
        jobs.add(task)
        task.add_done_callback(jobs.discard)
    return row


async def terminal_request(reader,writer):
    """Only the bound host PTY may submit on this local socket, outside the agent mount."""
    try:
        packet=json.loads(await asyncio.wait_for(reader.readline(),5))
        if not isinstance(packet,dict) or not {"term","run"}<=packet.keys()<= {"term","run","reply"}:
            raise ValueError("Некорректный запрос терминала")
        term,run=packet["term"],packet["run"]
        if not isinstance(term,str) or not isinstance(run,str):raise ValueError("Некорректный сеанс")
        with closing(db()) as cx:
            row=cx.execute("""SELECT t.workspace,t.client,t.id,u.status FROM threads t
                JOIN turns u ON u.thread=t.id AND u.run=t.live_run WHERE t.terminal=? AND u.run=?""",(term,run)).fetchone()
        if not row or row["status"]!="running":
            result={"end":"Задача завершилась или терминал отсоединён. Результат доступен в чате."}
        elif "reply" in packet:
            if not isinstance(packet["reply"],dict):raise ValueError("Некорректный ответ")
            respond(row["workspace"],row["client"],row["id"],packet["reply"],channel="terminal")
            result={"accepted":True}
        else:
            record=waiting.get(run)
            result={"card":record[1] if record and not record[2].done() else None}
    except (ValueError,KeyError,asyncio.TimeoutError) as exc:
        result={"error":str(exc) or "Терминал недоступен"}
    try:
        writer.write(json.dumps(result,ensure_ascii=False).encode()+b"\n")
        await writer.drain()
    except ConnectionError:pass
    finally:
        writer.close()


async def lifecycle(app):
    for run in await asyncio.to_thread(initialize):
        await remove_container(run)
        await asyncio.to_thread(finish,run,"failed","interrupted","Служба перезапустилась во время задачи. Проверьте записанные изменения.")
    sock=task_terminal.SOCKET
    sock.unlink(missing_ok=True)
    server=await asyncio.start_unix_server(terminal_request,path=str(sock),limit=180000)
    sock.chmod(0o600)
    yield
    server.close()
    await server.wait_closed()
    sock.unlink(missing_ok=True)
    active = list(jobs)
    for task in active:
        task.cancel()
    await asyncio.gather(*active,return_exceptions=True)

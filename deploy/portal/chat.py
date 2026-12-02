"""Durable private CLI conversations for the single-owner VPS portal."""
import asyncio
from contextlib import closing
import json
import os
from pathlib import Path
import signal
import sqlite3
import uuid

import changes
import projects

STORE = Path.home() / ".AstralOps" / "chat.sqlite"
PAGE = 12
OUTPUT_LIMIT = 128 * 1024
CLIENTS = {
    "codex": ["exec", "--ephemeral", "--skip-git-repo-check", "--color", "never", "-"],
    "claude": ["--print", "--disable-slash-commands", "--no-session-persistence",
               "--allowedTools", "mcp__astralops_remote__read,mcp__astralops_remote__glob,mcp__astralops_remote__grep,mcp__astralops_remote__edit,mcp__astralops_remote__write,mcp__astralops_remote__multiedit"],
    "agy": [],  # run.sh passes stdin to print mode inside the container.
}
jobs = set()


def db():
    cx = sqlite3.connect(STORE, timeout=8)
    cx.row_factory = sqlite3.Row
    return cx


def initialize():
    STORE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(db()) as cx, cx:
        cx.execute("""CREATE TABLE IF NOT EXISTS turns(
            id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, client TEXT NOT NULL,
            request TEXT NOT NULL, run TEXT NOT NULL UNIQUE, prompt TEXT NOT NULL,
            stamp TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            status TEXT NOT NULL DEFAULT 'running', answer TEXT NOT NULL DEFAULT '',
            code TEXT NOT NULL DEFAULT '', UNIQUE(workspace,request))""")
        cx.execute("CREATE INDEX IF NOT EXISTS conversation ON turns(workspace,client,id)")
        cx.execute("CREATE UNIQUE INDEX IF NOT EXISTS active ON turns(workspace) WHERE status='running'")
        return [r[0] for r in cx.execute("SELECT run FROM turns WHERE status='running'")]


class Busy(ValueError):
    pass


def reserve(ws, client, key, prompt):
    with closing(db()) as cx, cx:
        cx.execute("BEGIN IMMEDIATE")
        old = cx.execute("SELECT * FROM turns WHERE workspace=? AND request=?", (ws,key)).fetchone()
        if old:
            if old["client"] != client or old["prompt"] != prompt:
                raise ValueError("Этот запрос уже использован для другой задачи")
            return old["id"], None
        if cx.execute("SELECT 1 FROM turns WHERE workspace=? AND status='running'", (ws,)).fetchone():
            raise Busy("В этом проекте уже выполняется задача. Дождитесь ответа агента.")
        if cx.execute("SELECT count(*) FROM turns WHERE status='running'").fetchone()[0] >= 3:
            raise Busy("Все три исполнителя заняты. Повторите отправку после завершения одной из задач.")
        run = uuid.uuid4().hex
        row = cx.execute("INSERT INTO turns(workspace,client,request,run,prompt) VALUES(?,?,?,?,?)",
                         (ws,client,key,run,prompt))
        return row.lastrowid, run


def history(ws, client, after, before):
    with closing(db()) as cx:
        rows = cx.execute("""SELECT id,run,stamp,prompt,status,answer,code FROM turns
            WHERE workspace=? AND client=? AND id>? AND (?=0 OR id<?)
            ORDER BY id DESC LIMIT ?""", (ws,client,after,before,before,PAGE+1)).fetchall()
    items = []
    if rows:
        with closing(changes.connection(ws)) as journal:
            for row in reversed(rows[:PAGE]):
                files = journal.execute("""SELECT c.path,max(c.id) AS revision FROM chat_changes t
                    JOIN changes c ON c.id=t.change_id WHERE t.run=? GROUP BY c.path
                    ORDER BY revision DESC LIMIT 201""",(row["run"],)).fetchall()
                items.append({**{k:row[k] for k in row.keys() if k != "run"},
                              "files":[dict(f) for f in files[:200]], "more_files":len(files)>200})
    return {"items":items, "more":len(rows)>PAGE}


def instructions(ws, client, row):
    with closing(db()) as cx:
        current = cx.execute("SELECT prompt FROM turns WHERE id=?", (row,)).fetchone()[0]
        previous = cx.execute("""SELECT prompt,answer FROM turns WHERE workspace=? AND client=?
            AND status='done' AND id<? ORDER BY id DESC LIMIT 8""",(ws,client,row)).fetchall()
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
            + "Текущая задача пользователя:\n"+current).encode()


def finish(run, status, code, message):
    with closing(db()) as cx, cx:
        cx.execute("UPDATE turns SET status=?,code=?,answer=? WHERE run=? AND status='running'",
                   (status,code,message,run))


async def remove_container(run):
    proc = await asyncio.create_subprocess_exec("docker","rm","-f","astralops-chat-"+run,
        stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL)
    try:
        await asyncio.wait_for(proc.wait(), 10)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()


async def read_output(stream):
    parts = bytearray()
    total = 0
    while chunk := await stream.read(16384):
        total += len(chunk)
        parts.extend(chunk[:max(0,OUTPUT_LIMIT-len(parts))])
    return parts.decode(errors="replace").strip(), total > OUTPUT_LIMIT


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
        env = {"HOME":str(Path.home()),"PATH":os.defpath+":/usr/local/bin",
               "TMPDIR":"/run/astralops-portal", "ASTRALOPS_HELPER":str(projects.INSTALL/"astralopsd"),
               "ASTRALOPS_CHAT_RUN":run,"ASTRALOPS_CONTAINER_NAME":"astralops-chat-"+run}
        proc = await asyncio.create_subprocess_exec("bash",str(projects.INSTALL/"run.sh"),client,ws,*CLIENTS[client],
            env=env,start_new_session=True,stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
        async def send():
            try:
                proc.stdin.write(prompt)
                await proc.stdin.drain()
            except (BrokenPipeError,ConnectionResetError):
                pass
            finally:
                proc.stdin.close()
        _, (out, cut), (err, _), rc = await asyncio.wait_for(asyncio.gather(
            send(),read_output(proc.stdout),read_output(proc.stderr),proc.wait()), 1200)
        if rc == 0 and out:
            status,code,answer = "done","",out + ("\n[Ответ сокращён до 128 КиБ]" if cut else "")
        elif any(term in (err+" "+out).lower() for term in
                 ("authentication required","unauthorized","401","not logged in","/login","please sign in","missing bearer","authentication failed","sign in with","not authenticated")):
            code,answer = "login_required","Войдите в аккаунт агента через терминал этого проекта и отправьте задачу ещё раз."
        elif not rc:
            code,answer = "empty_reply","Агент завершил работу без текстового ответа."
    except asyncio.CancelledError:
        code,answer = "interrupted","Служба перезапустилась во время задачи. Проверьте записанные изменения перед повторной отправкой."
        raise
    except asyncio.TimeoutError:
        code,answer = "timeout","Истекли 20 минут выполнения. Записанные изменения доступны в проекте."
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


async def start(ws, client, key, prompt):
    # Reserve and dispatch together, even if the submitting browser disconnects.
    row, run = reserve(ws,client,key,prompt)
    if run:
        task = asyncio.create_task(execute(ws,client,row,run))
        jobs.add(task)
        task.add_done_callback(jobs.discard)
    return row


async def lifecycle(app):
    for run in await asyncio.to_thread(initialize):
        await remove_container(run)
        await asyncio.to_thread(finish,run,"failed","interrupted","Служба перезапустилась во время задачи. Проверьте записанные изменения.")
    yield
    active = list(jobs)
    for task in active:
        task.cancel()
    await asyncio.gather(*active,return_exceptions=True)

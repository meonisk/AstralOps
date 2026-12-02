import asyncio
import json
from contextlib import closing
from urllib.error import URLError, HTTPError
import subprocess
import os
import re
import secrets
import socket
import time
from pathlib import Path

import aiohttp
import baseline
import observe
import changes
import chat
import chat_sync
import threads
import devices
import project_links
from signin import COOKIE, signed_in, forget, login, enroll
from aiohttp import web
import projects

ORIGIN = "https://" + os.environ["ASTRALOPS_PUBLIC_HOST"] + ":9443"
busy = asyncio.Semaphore(3)

@web.middleware
async def access(r, handler):
    if (r.method not in ("GET", "HEAD") or r.headers.get("Upgrade", "").lower() == "websocket") and r.headers.get("Origin") != ORIGIN:
        raise web.HTTPForbidden()
    if r.path in ("/login", "/enroll"):
        return await handler(r)
    if not signed_in(r.cookies.get(COOKIE)):
        if r.path in ("/", "/ui/vps.html") and r.method == "GET":
            raise web.HTTPFound("/login")
        raise web.HTTPUnauthorized()
    try:
        return await handler(r)
    except HTTPError as exc:
        return web.json_response({"code":"core_request_failed","message":"Служба проекта не выполнила операцию. Проверьте состояние окружения."},status=502)
    except URLError:
        return web.json_response({"code":"core_unavailable","message":"Служба проектов временно недоступна. Повторите запуск через несколько секунд."},status=503)
    except (TimeoutError, subprocess.TimeoutExpired):
        return web.json_response({"code":"timeout","message":"Компьютер не ответил вовремя. Проверьте подключение."}, status=504)
    except ValueError as exc:
        return web.json_response({"code": "invalid_operation", "message": str(exc)}, status=400)


async def logout(r):
    forget(r.cookies.get(COOKIE))
    res = web.HTTPSeeOther("/login")
    res.del_cookie(COOKIE)
    return res


async def static(r):
    path = r.path
    if path == "/":
        raise web.HTTPFound("/ui/vps.html")
    if path != "/ui/vps.html" and not re.fullmatch(r"/ui/assets/[\w.-]+", path):
        raise web.HTTPNotFound()
    file = projects.INSTALL / "web" / path[4:]
    if not file.is_file():
        raise web.HTTPNotFound()
    return web.FileResponse(file)


async def snapshot():
    return await asyncio.to_thread(projects.core, "/v1/workbench")


def view(ws):
    return {k: ws[k] for k in ("id", "name", "target")}


def task_overview():
    with closing(chat.db()) as cx:
        # Keep active tasks visible even after many newer tasks finish.
        rows = cx.execute("""WITH recent AS (
            SELECT id FROM turns ORDER BY id DESC LIMIT 20
        ), relevant AS (
            SELECT id FROM recent UNION SELECT id FROM turns WHERE status='running'
        )
        SELECT t.id,t.workspace,t.client,t.thread,t.status,t.run,h.title,substr(t.prompt,1,100) AS summary,t.stamp
        FROM relevant r JOIN turns t ON t.id=r.id JOIN threads h ON h.id=t.thread
        ORDER BY (t.status='running') DESC,t.id DESC""")
        return [dict(row) for row in rows]


async def workbench(r):
    state, records, task_rows = await asyncio.gather(
        snapshot(), asyncio.to_thread(projects.core, "/v1/workspaces"),
        asyncio.to_thread(task_overview),
    )
    workspaces = {}
    for w in records:
        if w["target"] != "ssh":
            continue
        mode = devices.mode_for(w)
        machine = "VPS" if mode == "container" else "SSH"
        if mode in ("folder", "vm", "host"):
            label = devices.device(w["ssh"]["endpoint"]) / "label"
            machine = label.read_text() if label.exists() else w["name"]
        workspaces[w["id"]] = dict(view(w),resource_mode=mode,machine=machine,root=w["ssh"]["remote_cwd"])
    terms = {k: {f: t.get(f) for f in ("terminal_id", "workspace_id", "shell", "status")}
             for k, t in (state.get("terminal_tabs") or {}).items() if t.get("workspace_id") in workspaces
             and t.get("shell") in ("codex", "claude", "agy")}
    if terms:
        with closing(chat.db()) as cx:
            for record in cx.execute("SELECT workspace,client,terminal,title,id,live_run FROM threads WHERE terminal IS NOT NULL"):
                tab=terms.get(record["terminal"])
                if tab and tab["workspace_id"]==record["workspace"] and tab["shell"]==record["client"]:
                    tab.update(chat_title=record["title"],chat_thread=record["id"],terminal_role="task" if record["live_run"] else "conversation")
    tasks = []
    for task in task_rows:
        pending = chat.waiting.get(task.pop("run"))
        if task["workspace"] in workspaces:
            if pending and not pending[2].done():
                task["status"] = "waiting"
            tasks.append(task)
    return web.json_response({"workspaces": workspaces, "terminal_tabs": terms, "tasks": tasks},
                             headers={"Cache-Control": "no-store"})


async def fields(r, *keys):
    if r.content_length is None or r.content_length > 4096:
        raise web.HTTPBadRequest()
    data = await r.json()
    if not isinstance(data, dict) or set(data) != set(keys) or not all(isinstance(v, str) for v in data.values()):
        raise ValueError("Некорректные поля запроса")
    return data


async def create(r):
    ssh = r.path.endswith("/ssh")
    data = await fields(r, *(("name", "endpoint", "port", "cwd", "hostKey") if ssh else ("name",)))
    name = data["name"].strip()
    if not name or len(name) > 100:
        raise ValueError("Введите имя длиной до 100 символов")
    async with busy:
        if ssh:
            if not re.fullmatch(r"(?:[a-z_][\w-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*", data["endpoint"]) or not data["cwd"].startswith("/") or not 1 <= int(data["port"]) <= 65535:
                raise ValueError("Проверьте параметры SSH")
            ws = await asyncio.to_thread(projects.register_ssh, data)
        else:
            ws = await asyncio.to_thread(projects.create, name)
    return web.json_response(view(ws))


async def workspace(r):
    state = await snapshot()
    ws = state["workspaces"].get(r.match_info["ws"])
    if not ws or ws["target"] != "ssh":
        raise web.HTTPNotFound()
    return ws, state


async def ssh_key(r):
    return web.json_response({"key": (projects.SSH / "workspace.pub").read_text().strip()})


async def automatic_prepare(r):
    data = await fields(r,"mode")
    async with busy:
        return web.json_response(await asyncio.to_thread(project_links.prepare, data["mode"]))


async def automatic_register(r):
    data = await fields(r,"device","name","deviceName","transportKey","hostKey")
    if not 0 < len(data["name"].strip()) <= 100:
        raise ValueError("Некорректное имя проекта")
    async with busy:
        return web.json_response(view(await asyncio.to_thread(project_links.register, data)))


async def device_prepare(r):
    data = await fields(r,"mode")
    async with busy:
        return web.json_response(await asyncio.to_thread(devices.prepare,data["mode"]))


async def device_register(r):
    data = await fields(r,"name","device","deviceName","endpoint","port","hostKey","cwd")
    if not 0 < len(data["name"].strip()) <= 100:
        raise ValueError("Введите имя проекта")
    async with busy:
        return web.json_response(view(await asyncio.to_thread(devices.register,data)))


async def device_details(r):
    path = devices.device(r.match_info["key"])
    return web.json_response({"id":path.name,"mode":(path/"mode").read_text(),"key":(path/"login.pub").read_text().strip()})


async def kit(r):
    return web.Response(body=await asyncio.to_thread(devices.folder_kit,r.match_info["key"]), content_type="application/zip",
                        headers={"Content-Disposition":"attachment; filename=AstralOps-Folder.zip"})


async def desktop_download(r):
    raise web.HTTPFound("https://github.com/meonisk/AstralOps/releases/latest/download/AstralOps-Windows-x64-portable.zip")


async def history(r):
    ws, _ = await workspace(r)
    key = int(r.match_info.get("entry", "0"))
    cursor = r.query.get("before", "0")
    if not re.fullmatch(r"[0-9]{1,18}", cursor):
        raise web.HTTPBadRequest()
    result = await asyncio.to_thread(changes.read, ws["id"], key, int(cursor),r.query.get("file"))
    if not key:
        result["observer"] = observe.health.get(ws["id"])
    if result is None:
        raise web.HTTPNotFound()
    return web.json_response(result, headers={"Cache-Control": "no-store"})


async def conversation(r):
    ws, _ = await workspace(r)
    client = r.match_info["client"]
    ident = r.match_info.get("thread")
    if r.method == "POST":
        if r.content_length is None or r.content_length > 65536:
            raise ValueError("Сообщение слишком большое")
        data = await r.json()
        if (not isinstance(data,dict) or set(data) not in ({"request","prompt"},{"request","prompt","settings"}) or ("settings" in data and not isinstance(data["settings"],dict))
            or not isinstance(data["request"],str) or not re.fullmatch(r"[0-9a-f-]{36}",data["request"])
            or not isinstance(data["prompt"],str) or not 1 <= len(data["prompt"].strip()) <= 8000):
            raise ValueError("Введите задачу длиной до 8000 символов")
        try:
            async with resume_locks.setdefault(ws["id"],asyncio.Lock()):
                tabs=(await snapshot()).get("terminal_tabs") or {}
                threads.reconcile(ws["id"],tabs)
                row = await chat.start(ws["id"],client,data["request"],data["prompt"].strip(),ident,data.get("settings"))
        except chat.Busy as exc:
            return web.json_response({"code":"chat_busy","message":str(exc)},status=409)
        return web.json_response({"id":row},status=202)
    bounds = [r.query.get(k,"0") for k in ("after","before")]
    if not all(re.fullmatch(r"[0-9]{1,18}",n) for n in bounds):
        raise web.HTTPBadRequest()
    result = await asyncio.to_thread(chat.history,ws["id"],client,*map(int,bounds),ident)
    return web.json_response(result,headers={"Cache-Control":"no-store"})


async def chat_list(r):
    ws,state=await workspace(r)
    wid,client=ws["id"],r.match_info["client"]
    notice=""
    if r.method=="POST":
        if r.path.endswith("/sync"):
            notice=await chat_sync.fetch(wid,client)
        else:
            data=await fields(r,"request")
            if not threads.UUID.fullmatch(data["request"]):raise ValueError("Некорректный запрос")
            return web.json_response({"id":threads.add(wid,client,data["request"])},status=201)
    items=threads.public(wid,client)
    if not items:
        threads.add(wid,client,"initial")
        items=threads.public(wid,client)
    awaiting={scope[2] for scope,_,future in chat.waiting.values() if not future.done()}
    for item in items:
        item["waiting"]=item["id"] in awaiting
        if ((state.get("terminal_tabs") or {}).get(item["terminal"]) or {}).get("status")!="open":
            item["terminal"]=None
    return web.json_response({"items":items,"notice":notice,"catalog":threads.catalog(wid,client),"account":chat_sync.account_status.get(wid,"unknown") if client=="codex" else None})


async def chat_action(r):
    ws,_=await workspace(r)
    wid,client,ident,action=ws["id"],r.match_info["client"],r.match_info["thread"],r.match_info["action"]
    threads.get(wid,client,ident)
    if action=="settings":
        data=await fields(r,"model","mode","effort")
        with closing(chat.db()) as cx,cx:
            cx.execute("BEGIN IMMEDIATE")
            prefs=threads.preferences(wid,client,threads.owned(cx,wid,client,ident),data)
            cx.execute("UPDATE threads SET settings=? WHERE id=?",(json.dumps(prefs,sort_keys=True),ident))
        return web.json_response({"settings":prefs})
    if action=="sync":
        return web.json_response({"notice":await chat_sync.fetch(wid,client,ident)})
    if action=="reply":
        if not r.content_length or r.content_length>65536:raise ValueError("Ответ слишком большой")
        data=await r.json()
        if not isinstance(data,dict) or set(data)!={"ticket","skip","answers"}:raise ValueError("Некорректный ответ")
        try:chat.respond(wid,client,ident,data)
        except chat.Busy as exc:return web.json_response({"code":"request_closed","message":str(exc)},status=409)
        return web.json_response({"answered":True})
    if action=="rename":
        data=await fields(r,"title")
        title=data["title"].strip()
        if not 1<=len(title)<=100:raise ValueError("Введите название длиной до 100 символов")
        with closing(chat.db()) as cx,cx:cx.execute("UPDATE threads SET title=? WHERE id=?",(title,ident))
        return web.json_response({"title":title})
    async with resume_locks.setdefault(wid,asyncio.Lock()):
        state=await snapshot()
        threads.reconcile(wid,state.get("terminal_tabs") or {})
        existing=threads.get(wid,client,ident)
        turn=None
        if action=="live-terminal":
            data=await fields(r,"turn")
            if not re.fullmatch(r"[1-9][0-9]{0,17}",data["turn"]):raise ValueError("Некорректная задача")
            turn=int(data["turn"])
        if turn is None and not existing["terminal"] and existing["native"]:
            await asyncio.to_thread(projects.core,"/v1/workspaces/"+wid+"/connect",{},150)
        try:term=threads.claim_terminal(wid,client,ident,turn)
        except chat.Busy as exc:return web.json_response({"code":"chat_busy","message":str(exc)},status=409)
        if not term:
            try:
                result=await asyncio.to_thread(projects.core,"/v1/workspaces/"+wid+"/private-cli/"+client,{},90)
                term=result["terminal_id"]
            finally:threads.bind_terminal(ident,term)
        return web.json_response({"terminal_id":term})


async def manage(r):
    workspaces = await asyncio.to_thread(projects.core, "/v1/workspaces")
    ws = next((w for w in workspaces if w["id"] == r.match_info["ws"] and w["target"] == "ssh"), None)
    if ws is None:
        raise web.HTTPNotFound()
    if r.path.endswith("/file-status"):
        result=await asyncio.to_thread(baseline.status,ws,r.query.get("path",""))
        return web.json_response(result,headers={"Cache-Control":"no-store"})
    action = r.match_info.get("action")
    async with busy:
        if r.match_info.get("browse"):
            kind = r.match_info["browse"]
            path = r.query.get("path","")
            folder = devices.mode_for(ws) == "folder"
            mode = "tree-cache" if folder and kind == "tree" else kind
            result = await asyncio.to_thread(devices.browse,ws,mode,path,int(r.query.get("offset","0")),r.query.get("q",""))
            prefix = "/workspace/" + (path + "/" if path else "")
            seeds = {prefix + name:text for name,text in result.pop("seeds",{}).items()}
            if folder and kind == "file" and not result.get("truncated"):
                seeds["/workspace/"+path] = result.get("text")
            if seeds:
                await asyncio.to_thread(observe.seed,ws["id"],seeds)
            return web.json_response(result)
        mode = devices.mode_for(ws)
        if mode != "container" and not action:
            return web.json_response({"mode":mode, "device":ws["ssh"]["endpoint"] if mode in ("folder","vm") else ""})
        if action in ("start", "stop"):
            stack, port = projects.stack_for(ws)
            await asyncio.to_thread(projects.compose, stack, port, action)
        elif action == "upload":
            data = await r.read()
            await asyncio.to_thread(projects.upload, ws, r.query.get("name", ""), data)
        elif action == "clone":
            data = await fields(r, "url")
            await asyncio.to_thread(projects.clone, ws, data["url"])
        return web.json_response(await asyncio.to_thread(projects.status, ws))


# One decision per workspace, including concurrent desktop launches.
resume_locks = {}


async def resume_terminal(r):
    ws, _ = await workspace(r)
    client = r.match_info["client"]
    wid = ws["id"]
    async with resume_locks.setdefault(wid, asyncio.Lock()):
        state = await snapshot()
        tabs = [t for t in (state.get("terminal_tabs") or {}).values()
                if t.get("workspace_id") == wid and t.get("shell") == client and t.get("status") == "open"]
        linked={t["terminal"] for t in threads.public(wid,client)}
        tabs=[t for t in tabs if t["terminal_id"] not in linked]
        if tabs:
            return web.json_response({"terminal_id":tabs[-1]["terminal_id"]})
        path = "/v1/workspaces/" + wid
        try:
            await asyncio.to_thread(projects.core, path + "/connect", {}, 150)
        except HTTPError:
            return web.json_response({"message":"Не удалось подключить рабочее окружение. Проверьте, что предоставляющий компьютер и окружение включены, и повторите запуск."},status=502)
        try:
            result = await asyncio.to_thread(projects.core, path + "/private-cli/" + client, {}, 90)
        except HTTPError:
            return web.json_response({"message":f"Проект подключён, но служба VPS не запустила {client}. Повторите запуск из раздела Терминалы."},status=502)
        return web.json_response({"terminal_id":result["terminal_id"]})


async def proxy(r):
    ws, state = await workspace(r)
    action = r.match_info["action"]
    term = r.query.get("terminal_id", "") if action == "pty" else action.split("/")[-1]
    if action == "pty" or r.method == "DELETE":
        tab = (state.get("terminal_tabs") or {}).get(term, {})
        if tab.get("workspace_id") != ws["id"] or tab.get("shell") not in ("codex", "claude", "agy"):
            raise web.HTTPForbidden()
    base, headers = projects.runtime()
    url = base + r.path
    async with aiohttp.ClientSession(headers=headers) as client:
        if action != "pty":
            async with client.request(r.method, url, json={} if r.method == "POST" else None) as response:
                if response.status >= 400:
                    return web.Response(status=response.status, body=await response.read(), content_type="application/json")
                result = await response.json()
                visible = ("workspace_id", "terminal_id", "target", "shell", "status", "can_input", "output_seq")
                return web.json_response({k: result[k] for k in visible if k in result}, status=response.status)
        seq = r.query.get("after_seq", "0")
        if not re.fullmatch(r"[0-9]{1,18}", seq):
            raise web.HTTPBadRequest()
        async with client.ws_connect(url, params={"terminal_id": term, "after_seq": seq}) as upstream:
            browser = web.WebSocketResponse()
            await browser.prepare(r)
            async def relay(source, target):
                async for msg in source:
                    if msg.type == aiohttp.WSMsgType.TEXT:
                        await target.send_str(msg.data)
                    elif msg.type == aiohttp.WSMsgType.BINARY:
                        await target.send_bytes(msg.data)
            async def session_ended():
                while signed_in(r.cookies.get(COOKIE)):
                    await asyncio.sleep(2)
            tasks = [asyncio.create_task(relay(browser, upstream)), asyncio.create_task(relay(upstream, browser)), asyncio.create_task(session_ended())]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for t in tasks:
                    t.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                await browser.close()
            return browser


app = web.Application(middlewares=[access], client_max_size=32 * 1024**2 + 1)
async def observer_context(app):
    tasks = [asyncio.create_task(fn()) for fn in (observe.collect,baseline.collect)]
    yield
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)

app.cleanup_ctx.append(observer_context)
app.cleanup_ctx.append(chat.lifecycle)
for method, path, handler in [
    ("GET", "/login", login), ("POST", "/enroll", enroll),
    ("POST","/devices/automatic",automatic_prepare), ("POST","/devices/automatic/register",automatic_register),
    ("POST","/devices/prepare",device_prepare), ("POST","/devices/register",device_register),
    ("GET","/devices/{key:pc-[0-9a-f]+}",device_details),
    ("GET","/devices/{key:pc-[0-9a-f]+}/kit.zip",kit), ("GET","/download/windows",desktop_download),
    ("GET","/manage/{ws:ws_[0-9a-f]+}/{browse:tree|file}",manage), ("POST", "/login", login), ("POST", "/logout", logout),
    ("GET", "/", static), ("GET", "/ui/{file:.*}", static), ("GET", "/v1/workbench", workbench),
    ("POST", "/manage/projects", create), ("POST", "/manage/ssh", create),
    ("GET", "/manage/ssh-key", ssh_key),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}/file-status", manage),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}/changes", history),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}/chat/{client:codex|claude|agy}", conversation),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}/chat-list/{client:codex|claude|agy}", chat_list),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/chat-list/{client:codex|claude|agy}", chat_list),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/chat-list/{client:codex|claude|agy}/sync", chat_list),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}/chat/{client:codex|claude|agy}/{thread:[a-f0-9]{32}}", conversation),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/chat/{client:codex|claude|agy}/{thread:[a-f0-9]{32}}", conversation),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/chat/{client:codex|claude|agy}/{thread:[a-f0-9]{32}}/{action:sync|reply|terminal|live-terminal|rename|settings}", chat_action),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/chat/{client:codex|claude|agy}", conversation),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}/changes/{entry:[1-9][0-9]{0,17}}", history),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}", manage),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/{action:start|stop|upload|clone}", manage),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/resume/{client:codex|claude|agy}", resume_terminal),
    ("POST", "/v1/workspaces/{ws:ws_[0-9a-f]+}/{action:connect|private-cli/(?:codex|claude|agy)}", proxy),
    ("DELETE", "/v1/workspaces/{ws:ws_[0-9a-f]+}/{action:terminals/term_[0-9a-f]+}", proxy),
    ("GET", "/v1/workspaces/{ws:ws_[0-9a-f]+}/{action:pty}", proxy)
]:
    app.router.add_route(method, path, handler)

if __name__ == "__main__":
    sock = Path("/run/astralops-portal/http.sock")
    sock.unlink(missing_ok=True)
    listener = socket.socket(socket.AF_UNIX)
    listener.bind(str(sock))
    os.chmod(sock, 0o660)
    web.run_app(app, sock=listener, access_log=None)

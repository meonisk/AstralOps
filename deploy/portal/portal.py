import asyncio
import collections
import os
import re
import secrets
import socket
import time
from pathlib import Path

import aiohttp
import bcrypt
from aiohttp import web
import projects

ORIGIN = "https://" + os.environ["ASTRALOPS_PUBLIC_HOST"] + ":9443"
COOKIE = "__Host-astralops"
sessions = {}
attempts = collections.deque()
busy = asyncio.Semaphore(3)
LOGIN = """<!doctype html><html lang="ru"><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">
<title>Вход · AstralOps</title><style>body{font:16px system-ui;background:#101719;color:#edf5f2;max-width:23em;margin:15vh auto;padding:24px}input,button{box-sizing:border-box;width:100%;padding:12px;border:1px solid #536a64;border-radius:6px;margin:6px 0 16px;background:#1a2828;color:white}button{background:#9eeace;color:#10271f;cursor:pointer}</style>
<h1>AstralOps</h1><form action="/login" method="post"><label>Логин<input required name="user" autocomplete=username></label><label>Пароль<input required name="password" type=password autocomplete=current-password></label><button>Войти на VPS</button></form></html>"""


@web.middleware
async def access(r, handler):
    if (r.method not in ("GET", "HEAD") or r.headers.get("Upgrade", "").lower() == "websocket") and r.headers.get("Origin") != ORIGIN:
        raise web.HTTPForbidden()
    if r.path == "/login":
        return await handler(r)
    if sessions.get(r.cookies.get(COOKIE), 0) <= time.monotonic():
        if r.path in ("/", "/ui/vps.html") and r.method == "GET":
            raise web.HTTPFound("/login")
        raise web.HTTPUnauthorized()
    try:
        return await handler(r)
    except ValueError as exc:
        return web.json_response({"code": "invalid_operation", "message": str(exc)}, status=400)


async def login(r):
    if r.method == "GET":
        return web.Response(text=LOGIN, content_type="text/html")
    if r.content_length is None or r.content_length > 4096:
        raise web.HTTPBadRequest()
    now = time.monotonic()
    while attempts and attempts[0] < now - 60:
        attempts.popleft()
    if len(attempts) >= 12:
        raise web.HTTPTooManyRequests(text="Повторите вход через минуту")
    attempts.append(now)
    data = await r.post()
    pw = str(data.get("password", "")).encode()
    if data.get("user") != "admin" or len(pw) > 72 or not await asyncio.to_thread(bcrypt.checkpw, pw, os.environ["ASTRALOPS_PASSWORD_HASH"].encode()):
        raise web.HTTPUnauthorized(text="Неверный логин или пароль")
    for key in list(sessions):
        if sessions[key] <= now:
            del sessions[key]
    sid = secrets.token_urlsafe(32)
    sessions[sid] = now + 12 * 3600
    res = web.HTTPSeeOther("/")
    res.set_cookie(COOKIE, sid, max_age=43200, secure=True, httponly=True, samesite="Strict", path="/")
    return res


async def logout(r):
    sessions.pop(r.cookies.get(COOKIE), None)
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


async def workbench(r):
    state = await snapshot()
    workspaces = {k: view(w) for k, w in state["workspaces"].items() if w["target"] == "ssh"}
    terms = {k: {f: t.get(f) for f in ("terminal_id", "workspace_id", "shell", "status")}
             for k, t in (state.get("terminal_tabs") or {}).items() if t.get("workspace_id") in workspaces
             and t.get("shell") in ("codex", "claude", "agy")}
    return web.json_response({"workspaces": workspaces, "terminal_tabs": terms})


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


async def manage(r):
    workspaces = await asyncio.to_thread(projects.core, "/v1/workspaces")
    ws = next((w for w in workspaces if w["id"] == r.match_info["ws"] and w["target"] == "ssh"), None)
    if ws is None:
        raise web.HTTPNotFound()
    action = r.match_info.get("action")
    async with busy:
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
            tasks = [asyncio.create_task(relay(browser, upstream)), asyncio.create_task(relay(upstream, browser))]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for t in tasks:
                    t.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                await browser.close()
            return browser


app = web.Application(middlewares=[access], client_max_size=32 * 1024**2 + 1)
for method, path, handler in [
    ("GET", "/login", login), ("POST", "/login", login), ("POST", "/logout", logout),
    ("GET", "/", static), ("GET", "/ui/{file:.*}", static), ("GET", "/v1/workbench", workbench),
    ("POST", "/manage/projects", create), ("POST", "/manage/ssh", create),
    ("GET", "/manage/ssh-key", ssh_key),
    ("GET", "/manage/{ws:ws_[0-9a-f]+}", manage),
    ("POST", "/manage/{ws:ws_[0-9a-f]+}/{action:start|stop|upload|clone}", manage),
    ("POST", "/v1/workspaces/{ws:ws_[0-9a-f]+}/{action:connect|private-cli/(?:codex|claude|agy)}", proxy),
    ("DELETE", "/v1/workspaces/{ws:ws_[0-9a-f]+}/{action:terminals/term_[0-9a-f]+}", proxy),
    ("GET", "/v1/workspaces/{ws:ws_[0-9a-f]+}/{action:pty}", proxy)
]:
    app.router.add_route(method, path, handler)

sock = Path("/run/astralops-portal/http.sock")
sock.unlink(missing_ok=True)
listener = socket.socket(socket.AF_UNIX)
listener.bind(str(sock))
os.chmod(sock, 0o660)
web.run_app(app, sock=listener, access_log=None)

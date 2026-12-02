"""Single-owner portal authentication. Only the local SSH operator can bootstrap TOTP."""
import asyncio
import base64
import collections
import hashlib
import hmac
import html
import json
import math
import os
import re
import secrets
import struct
import subprocess
import sqlite3
from contextlib import closing
from functools import lru_cache
import time
from pathlib import Path
from urllib.parse import quote

import bcrypt
from aiohttp import web

COOKIE = "__Host-astralops"
sessions = {}
attempts = collections.OrderedDict()
pending = {}
STATE = Path.home() / ".AstralOps/portal-auth.json"
BOOT = Path("/etc/astralops-bootstrap.sha256")
workers = asyncio.Semaphore(4)


@lru_cache(maxsize=1)
def appearance():
    assets = Path(__file__).parent
    if not (assets / "appearance.css").is_file():
        assets = assets.parents[1] / "apps/vps-tauri/launch"
    return ("<style>" + (assets/"appearance.css").read_text(encoding="utf-8") + "</style>"
            + "<script>" + (assets/"appearance.js").read_text(encoding="utf-8") + "</script>")


def page(content, status=200, headers=None):
    return web.Response(text="""<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Вход · AstralOps</title>
""" + appearance() + """<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:var(--rail);color:var(--ink);font:15px/1.5 "Segoe UI",system-ui,sans-serif}
main{width:min(27rem,calc(100% - 24px));margin:6vh auto;padding:clamp(18px,4vw,32px);border:1px solid var(--line);border-radius:14px;background:var(--canvas)}
h1{font-size:1.75rem;letter-spacing:-.04em;margin:12px 0}main label{display:block;margin-top:12px}main input,main button{width:100%;padding:11px;font:inherit;border:1px solid var(--line-strong);border-radius:6px;background:var(--canvas);color:var(--ink)}
main button{background:var(--primary);border-color:var(--primary);color:var(--on-primary);font-weight:600;cursor:pointer;margin-top:16px}a{color:var(--accent)}img{background:white;max-width:100%}code{overflow-wrap:anywhere}p[role=alert]{color:var(--bad)}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}header{display:flex;justify-content:flex-end;padding:12px 20px}
</style><header><astral-appearance></astral-appearance></header><main><h1>AstralOps</h1>""" + content + "</main></html>", content_type="text/html", status=status, headers=headers)


def form(error="", status=200, wait=0, user="admin"):
    otp = STATE.exists()
    extra = ('<label>Код из приложения или резервный код<input name="code" autocomplete="one-time-code" required></label>'
             if otp else '<label>Ключ первой настройки<input name="setup" type="password" required autocomplete="off"></label>'
             '<p>На основном ПК запустите Copy-AstralOps-Setup-Key.cmd и вставьте ключ. Дальше появится QR-код для приложения.</p>')
    return page((f'<p role="alert">{html.escape(error)}</p>' if error else "") +
                '<form action="/login" method="post"><label>Логин<input name="user" autocomplete="username" required value="' +
                html.escape(user[:100], quote=True) + '"></label><label>Пароль<input name="password" type="password" autocomplete="current-password" required autofocus></label>' +
                extra + '<label><input style="width:auto" type="checkbox" name="remember" value="yes"> Запомнить вход на этом ПК на 30 дней</label><button>Продолжить</button></form>', status, {"Retry-After": str(wait)} if wait else None)


def counter_for(seed, code):
    if not re.fullmatch(r"[0-9]{6}", code):
        return None
    now = int(time.time()) // 30
    for counter in (now, now - 1, now + 1):
        digest = hmac.digest(base64.b32decode(seed), struct.pack(">Q", counter), "sha1")
        offset = digest[-1] & 15
        value = (struct.unpack(">I", digest[offset:offset+4])[0] & 0x7fffffff) % 1000000
        if hmac.compare_digest(code, f"{value:06d}"):
            return counter
    return None


def save(state):
    tmp = STATE.with_suffix(".tmp")
    with open(tmp, "w", opener=lambda path, flags: os.open(path, flags, 0o600)) as f:
        json.dump(state, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, STATE)


def prune(table):
    for k in list(table):
        if table[k][0] <= time.monotonic():
            del table[k]


def trusted_db():
    db = sqlite3.connect(STATE.with_name("portal-devices.sqlite"))
    db.execute("CREATE TABLE IF NOT EXISTS trusted (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)")
    return db


def signed_in(sid):
    if not sid or len(sid) > 100:
        return False
    if sessions.get(sid, 0) > time.monotonic():
        return True
    if not sid.startswith("device-"):
        return False
    with closing(trusted_db()) as db:
        return db.execute("SELECT 1 FROM trusted WHERE digest=? AND expires>?",
                          (hashlib.sha256(sid.encode()).hexdigest(), time.time())).fetchone() is not None


def forget(sid):
    sessions.pop(sid, None)
    if sid and sid.startswith("device-"):
        with closing(trusted_db()) as db, db:
            db.execute("DELETE FROM trusted WHERE digest=?", (hashlib.sha256(sid.encode()).hexdigest(),))


def finish_login(response, remember=False):
    now = time.monotonic()
    for key in list(sessions):
        if sessions[key] <= now:
            del sessions[key]
    sid = secrets.token_urlsafe(32)
    ttl = 30 * 86400 if remember else 43200
    if remember:
        sid = "device-" + sid
        with closing(trusted_db()) as db, db:
            db.execute("DELETE FROM trusted WHERE expires<=?", (time.time(),))
            db.execute("INSERT INTO trusted VALUES (?,?)", (hashlib.sha256(sid.encode()).hexdigest(), int(time.time())+ttl))
    else:
        sessions[sid] = now + ttl
    response.set_cookie(COOKIE, sid, max_age=ttl, secure=True, httponly=True, samesite="Strict", path="/")
    return response


def prompt(seed, error=""):
    uri = "otpauth://totp/" + quote("AstralOps:" + os.environ["ASTRALOPS_PUBLIC_HOST"], safe="") + "?issuer=AstralOps&secret=" + seed
    png = subprocess.run(["qrencode", "-t", "PNG", "-o", "-"], input=uri.encode(), capture_output=True, check=True).stdout
    return page('<h2>Подключите приложение-аутентификатор</h2><p>Добавьте аккаунт по QR-коду в Aegis, Google Authenticator или другом приложении TOTP.</p>'
                '<img alt="QR-код настройки" src="data:image/png;base64,' + base64.b64encode(png).decode() + '">'
                '<details><summary>Ввести ключ вручную</summary><code>' + seed + '</code></details>' + error +
                '<form method="post" action="/enroll"><label>Первый шестизначный код<input name="code" required inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code"></label><button>Подтвердить</button></form>')


async def enroll(r):
    prune(pending)
    ticket = r.cookies.get("__Host-astral-enroll")
    item = pending.get(ticket)
    if STATE.exists() or not item or item[2] >= 6:
        return form("Начните настройку заново.", 401)
    if r.content_length is None or r.content_length > 4096:
        raise web.HTTPBadRequest()
    data = await r.post()
    # Re-check after awaiting the request body so only one enrollment can commit.
    if STATE.exists() or pending.get(ticket) is not item or item[2] >= 6:
        return form("Начните вход заново.", 401)
    item[2] += 1
    counter = counter_for(item[1], str(data.get("code", "")).strip())
    if counter is None:
        return prompt(item[1], '<p role="alert">Код не подошёл. Включите автоматическое время на телефоне и введите текущий код.</p>')
    codes = [secrets.token_hex(8) for _ in range(8)]
    save({"seed":item[1], "used":counter, "recovery":[hashlib.sha256(c.encode()).hexdigest() for c in codes]})
    pending.clear()
    response = page('<h2>Второй фактор включён</h2><p>Сохраните одноразовые резервные коды в менеджер паролей. Они пригодятся при потере телефона.</p><pre>' +
                    "\n".join(codes) + '</pre><a href="/">Открыть проекты</a>')
    response.del_cookie("__Host-astral-enroll", path="/",)
    return finish_login(response, item[3])


async def login(r):
    if r.method == "GET":
        return form()
    if r.content_length is None or r.content_length > 4096:
        return form("Проверьте поля и повторите вход.", 400)
    data = await r.post()
    user = str(data.get("user",""))
    pw = str(data.get("password","")).encode()
    now = time.monotonic()
    peer = r.headers.get("X-AstralOps-Peer", "local")
    while attempts and next(iter(attempts.values()))[0] <= now:
        attempts.popitem(last=False)
    if peer not in attempts:
        if len(attempts) >= 8192:
            attempts.popitem(last=False)
        attempts[peer] = [now + 60, 0]
    bucket = attempts[peer]
    if bucket[1] >= 12:
        wait = max(1, math.ceil(bucket[0] - now))
        return form(f"Слишком много попыток с этого адреса. Повторите через {wait} с.", 429, wait, user)
    bucket[1] += 1
    async with workers:
        valid = user == "admin" and len(pw) <= 72 and await asyncio.to_thread(bcrypt.checkpw, pw, os.environ["ASTRALOPS_PASSWORD_HASH"].encode())
    if valid and not STATE.exists():
        digest = hashlib.sha256(str(data.get("setup","")).encode()).hexdigest()
        if BOOT.is_file() and hmac.compare_digest(digest, BOOT.read_text().strip()):
            prune(pending)
            ticket = secrets.token_urlsafe(32)
            seed = base64.b32encode(secrets.token_bytes(20)).decode()
            pending[ticket] = [now + 600, seed, 0, data.get("remember")=="yes"]
            response = prompt(seed)
            response.set_cookie("__Host-astral-enroll", ticket, max_age=600, secure=True, httponly=True, samesite="Strict", path="/")
            return response
    elif valid:
        state = json.loads(STATE.read_text())
        code = str(data.get("code","")).strip()
        counter = counter_for(state["seed"], code)
        digest = hashlib.sha256(code.encode()).hexdigest()
        if counter is not None and counter > state["used"]:
            state["used"] = counter
        elif digest in state["recovery"]:
            state["recovery"].remove(digest)
        else:
            return form("Проверьте пароль и код. Если код уже использовался, дождитесь следующего.", 401, user=user)
        save(state)
        attempts.pop(peer, None)
        return finish_login(web.HTTPSeeOther("/"), data.get("remember")=="yes")
    return form("Не удалось войти. Проверьте введённые данные и попробуйте ещё раз.", 401, user=user)

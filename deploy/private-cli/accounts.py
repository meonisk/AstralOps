"""Reconcile the vendor's Linux login files across one owner's private CLI homes."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import sys
from contextlib import closing, contextmanager, ExitStack


# Only the account record travels. Native history, settings and MCP grants stay local.
FILES = {"codex": ".codex/auth.json", "claude": ".claude/.credentials.json",
         "agy": ".gemini/antigravity-cli/antigravity-oauth-token"}
LIMIT = 512 * 1024
DIR = os.O_DIRECTORY | os.O_NOFOLLOW


@contextmanager
def parent(profile, parts):
    with ExitStack() as stack:
        fd = os.open(profile, DIR)
        stack.callback(os.close, fd)
        for name in parts:
            try:
                os.mkdir(name, 0o700, dir_fd=fd)
            except FileExistsError:
                pass
            fd = os.open(name, DIR, dir_fd=fd)
            stack.callback(os.close, fd)
        yield fd


def read(fd, name):
    try:
        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except FileNotFoundError:
        return None
    with os.fdopen(handle, "rb") as stream:
        info = os.fstat(handle)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
            raise ValueError("Небезопасный файл учётных данных")
        data = stream.read(LIMIT + 1)
        if not data or len(data) > LIMIT:
            raise ValueError("Файл входа ещё не готов")
        return data


def put(fd, name, data):
    if data is None:
        os.unlink(name, dir_fd=fd)
        return
    temp = ".astral-login-" + secrets.token_hex(12)
    handle = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
    try:
        with os.fdopen(handle, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
    finally:
        try:
            os.unlink(temp, dir_fd=fd)
        except FileNotFoundError:
            pass


def digest(value):
    return hashlib.sha256(value).hexdigest() if value is not None else ""


def reconcile(root, client):
    """A generation check prevents an idle project from restoring an older login."""
    relative = Path(FILES[client])
    homes = root / client
    if not homes.is_dir():
        return
    vault = root / "accounts"
    vault.mkdir(mode=0o700, exist_ok=True)
    with (vault / (client + ".lock")).open("a") as lock, closing(sqlite3.connect(vault / (client + ".sqlite"))) as db:
        fcntl.flock(lock, fcntl.LOCK_EX)
        db.execute("PRAGMA secure_delete=ON")
        db.execute("CREATE TABLE IF NOT EXISTS account(id INTEGER PRIMARY KEY CHECK(id=1), value BLOB)")
        db.execute("CREATE TABLE IF NOT EXISTS seen(project TEXT PRIMARY KEY, digest TEXT NOT NULL)")
        record = db.execute("SELECT value FROM account WHERE id=1").fetchone()
        value = record[0] if record else None
        generation = digest(value)
        seen = dict(db.execute("SELECT project,digest FROM seen"))
        with ExitStack() as stack:
            snapshots = []
            proposed = {}
            conflicts = []
            for path in sorted(homes.glob("ws_*")):
                if not re.fullmatch(r"ws_[A-Za-z0-9_-]+", path.name):
                    continue
                fd = stack.enter_context(parent(path, relative.parts[:-1]))
                local = read(fd, relative.name)
                if local is not None and client in ("codex","claude") and not isinstance(json.loads(local),dict):
                    raise ValueError("Некорректный формат файла входа")
                version = digest(local)
                previous = seen.get(path.name)
                if previous is None and local is not None and record and version != generation:
                    conflicts.append(path.name)
                if (previous == generation or previous is None and not record) and version != generation:
                    proposed[version] = local
                snapshots.append((path.name, fd, local, version))
            if conflicts or len(proposed) > 1:
                raise ValueError("В старых профилях разные входы. Выберите один аккаунт перед объединением.")
            if proposed:
                value = next(iter(proposed.values()))
            # Commit the source first. A crash during fan-out is recoverable on the next launch.
            with db:
                if not record or record[0] != value:
                    db.execute("INSERT OR REPLACE INTO account VALUES(1,?)", (value,))
                for project, _, _, version in snapshots:
                    db.execute("INSERT OR IGNORE INTO seen VALUES(?,?)", (project, version))
            for project, fd, local, version in snapshots:
                if local != value:
                    if read(fd, relative.name) != local:
                        continue
                    put(fd, relative.name, value)
                if seen.get(project, version) != digest(value):
                    with db:
                        db.execute("UPDATE seen SET digest=? WHERE project=?", (digest(value), project))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        reconcile(Path(sys.argv[1]), sys.argv[2])
    except (OSError, sqlite3.Error, ValueError, KeyError) as error:
        print(str(error) if type(error) is ValueError else "Не удалось синхронизировать вход агента на VPS.", file=sys.stderr)
        sys.exit(1)

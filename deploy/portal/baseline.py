"""Resumable background walk for owner-provided folders and the file tree API."""
import asyncio
import json
import shlex
import shutil
import sqlite3
import subprocess
import threading
import time
import zlib
from functools import lru_cache

import changes
import devices
import observe
import projects

MIN_FREE = 2 * 1024**3
offline = set()


def init(db):
    observe.tables(db)
    db.execute("CREATE TABLE IF NOT EXISTS scan_dirs(path TEXT PRIMARY KEY, after TEXT NOT NULL DEFAULT '')")
    db.execute("""CREATE TABLE IF NOT EXISTS scan_state(id INTEGER PRIMARY KEY,
               state TEXT NOT NULL, omitted INTEGER NOT NULL DEFAULT 0, finished INTEGER DEFAULT 0)""")
    if not db.execute("SELECT 1 FROM scan_state").fetchone():
        db.execute("INSERT OR IGNORE INTO scan_state(id,state) VALUES(1,'scanning')")
        db.execute("INSERT OR IGNORE INTO scan_dirs(path) VALUES('')")


def scan_page(ws):
    wid = ws["id"]
    db = changes.connection(wid)
    try:
        with db:
            init(db)
        state,finished = db.execute("SELECT state,finished FROM scan_state").fetchone()
        if state == "ready" and time.time()-finished < 86400:
            return False
        free = shutil.disk_usage(changes.ROOT).free
        used = db.execute("SELECT bytes FROM cache_size").fetchone()[0]
        if free < MIN_FREE or used >= observe.MAX_CACHE:
            with db:
                db.execute("UPDATE scan_state SET state='limited'")
            return False
        with db:
            if not db.execute("SELECT 1 FROM scan_dirs LIMIT 1").fetchone():
                db.execute("INSERT OR IGNORE INTO scan_dirs(path) VALUES('')")
                db.execute("UPDATE scan_state SET omitted=0")
        jobs = [list(row) for row in db.execute("SELECT path,after FROM scan_dirs ORDER BY rowid LIMIT 32")]
        command = shlex.join(["perl","-",json.dumps(jobs,ensure_ascii=True,separators=(",",":"))])
        scan_start = time.time()
        result = json.loads(projects.run(*observe.ssh(ws),command,
                            data=(projects.INSTALL/"baseline.pl").read_bytes(),timeout=60))
        stamp = time.time()
        files = [("/workspace/"+name,zlib.compress(text.encode())) for name,text in result["files"].items()]
        with db:
            # INSERT OR IGNORE keeps a newer watcher snapshot if capture overlapped a save.
            db.executemany("""INSERT OR IGNORE INTO snapshots(path,body,stamp)
                           SELECT ?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE NOT EXISTS(
                           SELECT 1 FROM changes WHERE id=(SELECT MAX(id) FROM changes WHERE path=?)
                           AND kind='delete' AND julianday(stamp)>=julianday(?,'unixepoch'))""",
                           ((p,b,p,scan_start) for p,b in files))
            for page in result["pages"]:
                db.executemany("INSERT OR IGNORE INTO scan_dirs(path) VALUES(?)", ((p,) for p in page["dirs"]))
                if page["after"] is None:
                    db.execute("DELETE FROM scan_dirs WHERE path=?", (page["path"],))
                else:
                    db.execute("UPDATE scan_dirs SET after=? WHERE path=?", (page["after"],page["path"]))
            pending = bool(db.execute("SELECT 1 FROM scan_dirs LIMIT 1").fetchone())
            db.execute("UPDATE scan_state SET state=?,omitted=omitted+?,finished=?",
                       ("scanning" if pending else "ready",result["omitted"],int(stamp)))
        return pending
    finally:
        db.close()


async def collect():
    while True:
        work = False
        try:
            records = await asyncio.to_thread(projects.core,"/v1/workspaces")
            for ws in records:
                if ws.get("target") != "ssh" or devices.mode_for(ws) != "folder":
                    continue
                try:
                    work |= await asyncio.to_thread(scan_page,ws)
                    offline.discard(ws["id"])
                except (ValueError,OSError,sqlite3.Error,TimeoutError,subprocess.TimeoutExpired):
                    offline.add(ws["id"])
        except Exception as exc:
            print("Folder baseline unavailable:",type(exc).__name__,flush=True)
        await asyncio.sleep(.1 if work else 12)


class DirectoryMarks:
    def __init__(self):
        self.lock = threading.Lock()
        self.last = 0
        self.entries = {}

    def read(self, db, prefix, last):
        with self.lock:
            if self.last == last:
                return self.entries
            cursor = self.last if self.last <= last else 0
            entries = self.entries.copy() if cursor else {}
            # The next character after '/' bounds this directory's indexed prefix.
            rows = db.execute("""SELECT path,kind,stamp FROM changes WHERE id>? AND id<=?
                               AND path>=? AND path<? AND kind!='gap' ORDER BY id""",
                              (cursor,last,prefix,prefix[:-1]+"0"))
            for path,kind,stamp in rows:
                name,sep,_ = path[len(prefix):].partition("/")
                if name:
                    entries[name] = {"kind":"dir" if sep else kind,"stamp":stamp}
            self.last = last
            self.entries = entries
            return entries


@lru_cache(maxsize=128)
def directory_marks(wid, prefix):
    return DirectoryMarks()


def status(ws,path):
    parts = path.split("/") if path else []
    if len(path)>2048 or any(p in ("",".","..") for p in parts):
        raise ValueError("Некорректный путь каталога")
    root = ws["ssh"]["remote_cwd"].rstrip("/")
    prefix = root+"/"+(path+"/" if path else "")
    wid = ws["id"]
    db = changes.connection(wid)
    try:
        last = db.execute("SELECT COALESCE(MAX(id),0) FROM changes").fetchone()[0]
        cache = None
        if devices.mode_for(ws) == "folder":
            with db:
                init(db)
            state,omitted=db.execute("SELECT state,omitted FROM scan_state").fetchone()
            files,size=db.execute("SELECT files,bytes FROM cache_size").fetchone()
            cache={"state":"offline" if wid in offline else state,"files":files,"bytes":size,"omitted":omitted}
        return {"entries":directory_marks(wid,prefix).read(db,prefix,last),"cache":cache}
    finally:
        db.close()

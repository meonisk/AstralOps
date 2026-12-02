"""Private, per-workspace history of confirmed remote MCP file operations."""
import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile

ROOT = Path.home() / ".AstralOps" / "changes"
PAGE = 50
LIMIT = 256 * 1024


def connection(workspace):
    if not re.fullmatch(r"ws_[a-zA-Z0-9_-]+", workspace):
        raise ValueError("Invalid workspace")
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(ROOT / (workspace + ".sqlite"), timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("""CREATE TABLE IF NOT EXISTS changes (
        id INTEGER PRIMARY KEY, stamp TEXT NOT NULL, agent TEXT NOT NULL,
        path TEXT NOT NULL, kind TEXT NOT NULL, patch TEXT NOT NULL)""")
    return db


def delta(before, after):
    if "\x00" in before or "\x00" in after:
        return "Двоичный файл"
    if max(len(before), len(after)) > LIMIT:
        return "Файл слишком большой для построчного сравнения"
    with tempfile.TemporaryDirectory() as folder:
        paths = [Path(folder) / name for name in ("before", "after")]
        for path, content in zip(paths, (before, after)):
            path.write_bytes(content.encode("utf-8"))
        diff = subprocess.run(["diff", "-U3", "--label", "до", "--label", "после", *paths],
                              capture_output=True, timeout=10, env={**os.environ, "LC_ALL": "C"})
        if diff.returncode not in (0, 1):
            raise RuntimeError("diff failed")
        if len(diff.stdout) > LIMIT:
            return "Разница превышает 256 КиБ"
        return diff.stdout.decode("utf-8")


def record(workspace, agent, tool, output):
    before = output.get("originalFile") or ""
    if tool == "write":
        after = output["content"]
    else:
        after = before
        for edit in output.get("edits", [output]):
            after = after.replace(edit["oldString"], edit["newString"], -1 if edit["replaceAll"] else 1)
    created = output.get("type") == "create"
    if not created and before == after:
        return
    patch = delta(before, after)
    db = connection(workspace)
    try:
        with db:
            db.execute("INSERT INTO changes(stamp,agent,path,kind,patch) VALUES(?,?,?,?,?)",
                       (datetime.datetime.now(datetime.timezone.utc).isoformat(), agent, output["filePath"],
                        "create" if created else "edit", patch))
    finally:
        db.close()


def read(workspace, key=0, before=0):
    db = connection(workspace)
    try:
        if key:
            row = db.execute("SELECT patch FROM changes WHERE id=?", (key,)).fetchone()
            return dict(row) if row else None
        rows = db.execute("""SELECT id,stamp,agent,path,kind FROM changes
                             WHERE (?=0 OR id<?) ORDER BY id DESC LIMIT ?""", (before,before,PAGE+1)).fetchall()
        return {"items": [dict(row) for row in rows[:PAGE]], "more": len(rows)>PAGE}
    finally:
        db.close()


if __name__ == "__main__":
    os.umask(0o077)
    record(*sys.argv[1:4], json.load(sys.stdin))

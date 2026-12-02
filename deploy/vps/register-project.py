import json
import pathlib
import time
import urllib.request

runtime = pathlib.Path("/var/lib/astralops/.AstralOps/runtime/daemon.json")
for attempt in range(60):
    try:
        info = json.loads(runtime.read_text())
        url = f"http://127.0.0.1:{info['port']}/v1/workspaces"
        headers = {"Authorization": "Bearer " + info["token"], "Content-Type": "application/json"}
        request = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(request, timeout=3) as response:
            workspaces = json.load(response)
        break
    except (OSError, ValueError):
        if attempt == 59:
            raise
        time.sleep(0.5)

alias = "astralops-vps-workspace"
if not any((ws.get("ssh") or {}).get("endpoint") == alias for ws in workspaces):
    project = {"name": "VPS workspace", "target": "ssh",
               "ssh": {"endpoint": alias, "port": 2222, "remote_cwd": "/workspace"}}
    with urllib.request.urlopen(urllib.request.Request(url, data=json.dumps(project).encode(), headers=headers)) as response:
        print("Created project", json.load(response)["name"])

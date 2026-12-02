"""Manage only stacks owned by this AstralOps installation."""
import fcntl
import json
import os
import re
import secrets
import socket
import subprocess
import time
from pathlib import Path
from urllib.request import Request, urlopen

HOME = Path.home()
SSH = HOME / ".ssh"
ROOT = HOME / ".AstralOps/containers"
INSTALL = Path("/opt/astralops")
IMAGE = "astralops-ssh-workspace:offline"
DEFAULT = "astralops-vps-workspace"


def run(*args, data=None, env=None, timeout=90):
    proc = subprocess.run(args, input=data, capture_output=True, timeout=timeout, env=env)
    if proc.returncode:
        raise ValueError(proc.stderr.decode(errors="replace").strip()[-500:] or "Операция завершилась ошибкой")
    return proc.stdout


def runtime():
    info = json.loads((HOME / ".AstralOps/runtime/daemon.json").read_text())
    return f"http://127.0.0.1:{info['port']}", {"Authorization": "Bearer " + info["token"]}


def core(path, payload=None, timeout=20):
    url, headers = runtime()
    headers["Content-Type"] = "application/json"
    req = Request(url + path, headers=headers, data=None if payload is None else json.dumps(payload).encode())
    with urlopen(req, timeout=timeout) as res:
        return json.load(res)


def stack_for(ws):
    alias = (ws.get("ssh") or {}).get("endpoint", "")
    if alias == DEFAULT:
        return "astralops-vps", 2222
    if re.fullmatch("astral-[0-9a-f]{16}", alias) and (ROOT / alias / "port").is_file():
        return alias, int((ROOT / alias / "port").read_text())
    raise ValueError("Этот SSH-проект управляется на своём сервере")


def compose(stack, port, *args):
    env = dict(os.environ, ASTRALOPS_AUTHORIZED_KEYS=str(SSH / "workspace.pub"), ASTRALOPS_SSH_PORT=str(port))
    return run("docker", "compose", "-p", stack, "-f", INSTALL / "compose.yaml", "-f", INSTALL / "offline.yaml",
               "-f", INSTALL / "limits.yaml", *args, env=env)


def create(name):
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (ROOT / ".create.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if len(list(ROOT.glob("astral-*"))) >= 24:
            raise ValueError("Достигнут предел в 24 проекта")
        alias = "astral-" + secrets.token_hex(8)
        folder = ROOT / alias
        folder.mkdir(mode=0o700)
        conf = SSH / "projects" / (alias + ".conf")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        (folder / "port").write_text(str(port))
        try:
            compose(alias, port, "up", "-d", "--no-build")
            for attempt in range(25):
                try:
                    hostkey = compose(alias, port, "exec", "-T", "workspace", "cat", "/keys/host.pub").decode().split()
                    break
                except ValueError:
                    if attempt == 24:
                        raise
                    time.sleep(.2)
            (folder / "known_hosts").write_text(f"{alias} {hostkey[0]} {hostkey[1]}\n")
            conf.write_text(f"Host {alias}\n HostName 127.0.0.1\n User agent\n Port {port}\n"
                            f" IdentityFile {SSH}/workspace\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n"
                            f" HostKeyAlias {alias}\n UserKnownHostsFile {folder}/known_hosts\n")
            return core("/v1/workspaces", {"target": "ssh", "name": name,
                        "ssh": {"endpoint": alias, "port": port, "remote_cwd": "/workspace"}})
        except Exception:
            # Only tear down the newly allocated stack if Core did not register it.
            if not any((w.get("ssh") or {}).get("endpoint") == alias for w in core("/v1/workspaces")):
                compose(alias, port, "down", "-v")
                conf.unlink(missing_ok=True)
                for file in folder.iterdir():
                    file.unlink()
                folder.rmdir()
            raise


def gitkey(stack):
    folder = ROOT / stack
    folder.mkdir(mode=0o700, exist_ok=True, parents=True)
    key = folder / "deploy"
    with (folder / "key.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not key.exists():
            run("ssh-keygen", "-q", "-t", "ed25519", "-C", stack, "-N", "", "-f", key)
    return key


def register_ssh(data):
    endpoint = data["endpoint"]
    port = int(data["port"])
    public = data["hostKey"].strip()
    if public:
        target = re.fullmatch(r"([a-z_][a-z0-9_-]*)@([A-Za-z0-9][A-Za-z0-9.-]*)", endpoint)
        key = re.fullmatch(r"(ssh-ed25519) ([a-zA-Z0-9+/=]{68})(?: [^\r\n]*)?", public)
        if not target or not key:
            raise ValueError("Укажите пользователя, адрес и публичный ключ хоста ssh-ed25519")
        endpoint = "external-" + secrets.token_hex(8)
        folder = ROOT / endpoint
        folder.mkdir(parents=True, mode=0o700)
        (folder / "known_hosts").write_text(f"{endpoint} {key[1]} {key[2]}\n")
        (SSH / "projects" / (endpoint + ".conf")).write_text(
            f"Host {endpoint}\n HostName {target[2]}\n User {target[1]}\n Port {port}\n"
            f" IdentityFile {SSH}/workspace\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n"
            f" HostKeyAlias {endpoint}\n UserKnownHostsFile {folder}/known_hosts\n")
    return core("/v1/workspaces", {"target": "ssh", "name": data["name"].strip(), "ssh": {
        "endpoint": endpoint, "remote_cwd": data["cwd"], "port": port}})


def status(ws):
    stack, port = stack_for(ws)
    running = compose(stack, port, "ps", "--status", "running", "--services").decode().split()
    files = []
    if "workspace" in running:
        raw = compose(stack, port, "exec", "-T", "-u", "1000:1000", "workspace",
                      "find", "/workspace", "-mindepth", "1", "-maxdepth", "1", "-printf", "%f\\0")
        files = sorted(raw.decode(errors="replace").split("\x00")[:-1])[:500]
    return {"running": set(running) == {"workspace", "gateway"}, "files": files,
            "publicKey": Path(str(gitkey(stack)) + ".pub").read_text().strip()}


def upload(ws, name, data):
    if not name or len(name.encode()) > 240 or name in (".", "..") or re.search(r"[/\\\x00-\x1f]", name):
        raise ValueError("Некорректное имя файла")
    stack, _ = stack_for(ws)
    # Run inside the target container as the project user. Atomic publish rejects existing names and symlinks.
    script = """cd /workspace
tmp=$(mktemp .astral-upload.XXXXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp"
ln -T -- "$tmp" "$1" """
    run("docker", "exec", "-i", "-u", "1000:1000", stack + "-workspace-1", "sh", "-ec", script, "upload", name, data=data)


def clone(ws, url):
    match = re.fullmatch(r"(?:https://github\.com/|git@github\.com:)([\w.-]+)/([\w.-]+)", url, flags=re.ASCII)
    if not match or any(p in (".", "..") or p.startswith("-") for p in match.groups()):
        raise ValueError("Введите HTTPS- или SSH-адрес репозитория GitHub")
    name = match[2].removesuffix(".git")
    if not name or name.startswith("."):
        raise ValueError("Некорректное имя репозитория")
    stack, _ = stack_for(ws)
    runner = "astral-import-" + secrets.token_hex(8)
    script = """cd /tmp
umask 077
cat >/tmp/key
export GIT_SSH_COMMAND='ssh -i /tmp/key -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/github_hosts'
export GIT_TERMINAL_PROMPT=0
git -c core.hooksPath=/dev/null clone --depth 1 -- "$1" /tmp/repo
rm /tmp/key
cd /workspace
tmp=$(mktemp -d .astral-import.XXXXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
cp -a /tmp/repo "$tmp/repo"
mv -nT -- "$tmp/repo" "$2"
test ! -e "$tmp/repo" """
    try:
        run("docker", "run", "--rm", "-i", "--name", runner, "--user", "1000:1000", "--cap-drop=ALL",
            "--security-opt=no-new-privileges", "--read-only", "--memory=384m", "--pids-limit=96",
            "--tmpfs", "/tmp:mode=1777,size=256m", "-v", stack + "_project:/workspace", "-v",
            str(INSTALL / "github_hosts") + ":/github_hosts:ro", IMAGE, "sh", "-ec", script, "git", url, name,
            data=gitkey(stack).read_bytes() if url.startswith("git@") else b"", timeout=180)
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "rm", "-f", runner], capture_output=True)
        raise ValueError("Истекло время импорта Git")

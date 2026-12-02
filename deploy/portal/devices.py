"""Owner-provisioned resources. Credentials stay on the operator's VPS."""
import io
import json
import re
import secrets
import shlex
import zipfile
from pathlib import Path
import projects

BASE = projects.HOME / ".AstralOps/devices"


def device(key):
    if not re.fullmatch("pc-[a-f0-9]{24}", key):
        raise ValueError("Неизвестный компьютер")
    path = BASE / key
    if not path.is_dir():
        raise ValueError("Подготовьте подключение")
    return path


def prepare(mode):
    if mode not in ("folder", "vm", "host"):
        raise ValueError("Выберите ресурс")
    BASE.mkdir(parents=True, mode=0o700, exist_ok=True)
    identifier = "pc-" + secrets.token_hex(12)
    path = BASE / identifier
    path.mkdir(mode=0o700)
    projects.run("ssh-keygen", "-q", "-t", "ed25519", "-C", identifier, "-N", "", "-f", path / "login")
    (path / "mode").write_text(mode)
    return {"id":identifier, "key":(path / "login.pub").read_text().strip()}


def register(data):
    path = device(data["device"])
    login = re.fullmatch(r"([a-z_][a-z0-9_-]*)@([A-Za-z0-9][A-Za-z0-9.-]*)", data["endpoint"])
    key = re.fullmatch(r"(ssh-ed25519) ([a-zA-Z0-9+/=]{68})(?: [^\r\n]*)?", data["hostKey"].strip())
    port = int(data["port"])
    if not login or not key or not 1 <= port <= 65535 or not data["cwd"].startswith("/") or re.search(r"[\x00-\x1f]", data["cwd"]):
        raise ValueError("Проверьте адрес, порт, путь и публичный ключ хоста")
    label = data["deviceName"].strip()
    if not 0 < len(label) <= 100:
        raise ValueError("Введите имя предоставляющего ПК")
    mode = (path/"mode").read_text()
    if mode == "folder" and (data["cwd"] != "/workspace" or login[1] != "agent"):
        raise ValueError("Для папки используйте agent и /workspace")
    import fcntl
    with (path / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for ws in projects.core("/v1/workspaces"):
            if (ws.get("ssh") or {}).get("endpoint") == path.name:
                return ws
        (path / "known_hosts").write_text(f"{path.name} {key[1]} {key[2]}\n")
        conf = projects.SSH / "projects" / (path.name + ".conf")
        conf.write_text(f"Host {path.name}\n HostName {login[2]}\n User {login[1]}\n Port {port}\n"
                        f" IdentityFile {path}/login\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n"
                        f" HostKeyAlias {path.name}\n UserKnownHostsFile {path}/known_hosts\n")
        projects.run("ssh","-o","ConnectTimeout=6","-o","BatchMode=yes",path.name,
                              shlex.join(["sh","-ec",'cd "$1" && command -v perl >/dev/null && perl -MJSON::PP -e 1', "check", data["cwd"]]), timeout=12)
        (path/"label").write_text(label)
        return projects.core("/v1/workspaces", {"name":data["name"], "target":"ssh", "ssh":{
            "endpoint":path.name, "port":port, "remote_cwd":data["cwd"]}})


def mode_for(ws):
    alias = (ws.get("ssh") or {}).get("endpoint", "")
    if re.fullmatch("pc-[a-f0-9]{24}", alias):
        return (device(alias) / "mode").read_text()
    if alias == projects.DEFAULT or re.fullmatch("astral-[0-9a-f]{16}", alias):
        return "container"
    return "ssh"


def browse(ws, mode, relative, offset=0, query=""):
    if offset < 0:
        raise ValueError("Неверная позиция списка")
    parts = relative.split("/") if relative else []
    if len(relative) > 2048 or any(x in (".", "..", "") or "\x00" in x for x in parts):
        raise ValueError("Путь должен находиться внутри проекта")
    if mode == "file" and not parts:
        raise ValueError("Выберите файл")
    params = ["perl", "-", query[:255], ws["ssh"]["remote_cwd"], mode, str(offset), *parts]
    if mode_for(ws) == "container":
        stack, _ = projects.stack_for(ws)
        cmd = ["docker", "exec", "-i", "-u", "1000:1000", stack+"-workspace-1", *params]
    else:
        cmd = ["ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6", "-p", str(ws["ssh"]["port"]),
               "--", ws["ssh"]["endpoint"], shlex.join(params)]
    return json.loads(projects.run(*cmd, data=(projects.INSTALL / "browse.pl").read_bytes(), timeout=20))


def folder_kit(key):
    path = device(key)
    if (path/"mode").read_text() != "folder":
        raise ValueError("Выберите режим папки")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf,"w",zipfile.ZIP_DEFLATED) as z:
        z.write(projects.INSTALL / "AstralOps-Folder.exe","AstralOps-Folder.exe")
        z.writestr("authorized_keys",(path/"login.pub").read_text())
        z.writestr("project-id",path.name)
    return buf.getvalue()

"""Allocate one loopback listener and one forwarding-only key per managed sandbox."""
import fcntl
import re
import socket
import time
from pathlib import Path
import devices
import projects

LINKS = projects.HOME / ".AstralOps/device-links"
HOST_KEY = Path("/etc/ssh/ssh_host_ed25519_key.pub")


def prepare(mode):
    if mode not in ("folder", "vm"):
        raise ValueError("Выберите папку или виртуальную машину")
    grant = devices.prepare(mode)
    LINKS.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (LINKS / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ports = {int(p.read_text()) for p in LINKS.glob("pc-*.port")}
        for port in range(26000, 30000):
            if port in ports:
                continue
            with socket.socket() as sock:
                try:
                    sock.bind(("127.0.0.1", port))
                except OSError:
                    continue
            (LINKS / (grant["id"] + ".port")).write_text(str(port))
            break
        else:
            raise ValueError("Нет свободного порта проекта")
    return dict(grant, mode=mode, port=str(port), pin=" ".join(HOST_KEY.read_text().split()[:2]))


def register(data):
    path = devices.device(data["device"])
    allocation=LINKS / (path.name + ".port")
    if not allocation.is_file():
        raise ValueError("Это подключение не было подготовлено мастером")
    port=allocation.read_text()
    mode = (path/"mode").read_text()
    if mode not in ("vm", "folder"):
        raise ValueError("Неподдерживаемый тип подключения")
    key = data["transportKey"].split()
    if len(key)<2 or key[0]!="ssh-ed25519" or not re.fullmatch(r"[a-zA-Z0-9+/=]{68}", key[1]):
        raise ValueError("Некорректный ключ подключения")
    line = f'restrict,port-forwarding,permitlisten="127.0.0.1:{port}" ssh-ed25519 {key[1]} {path.name}\n'
    keyfile = LINKS / (path.name + ".pub")
    with (LINKS / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if keyfile.exists() and keyfile.read_text()!=line:
            raise ValueError("Ключ этого окружения изменился")
        keyfile.write_text(line)
        tmp = LINKS / "authorized_keys.tmp"
        tmp.write_text("".join(p.read_text() for p in sorted(LINKS.glob("pc-*.pub"))))
        tmp.replace(LINKS / "authorized_keys")
    deadline = time.monotonic()+35
    while True:
        try:
            with socket.create_connection(("127.0.0.1",int(port)),timeout=1):
                break
        except OSError:
            if time.monotonic()>deadline:
                raise ValueError("Окружение не подключилось к VPS. Проверьте доступность TCP 9444 и повторите.")
            time.sleep(.5)
    return devices.register(dict(device=path.name,name=data["name"],deviceName=data["deviceName"],
                                 hostKey=data["hostKey"],endpoint="agent@127.0.0.1",port=port,cwd="/workspace"))

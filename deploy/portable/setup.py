"""First-run Windows wizard. SSH passwords live only in this process."""
import base64
import hashlib
import ipaddress
import os
from pathlib import Path
import re
import shlex
import sys
import threading
import time
import tkinter as tk
from tkinter import messagebox, ttk
import urllib.request
import paramiko

BASE = Path(os.environ["LOCALAPPDATA"]) / "AstralOps"
BUNDLE = Path(sys.executable).parent / "server.tar.gz"


def remote(client, command, password=None, *, action="Выполнение команды на VPS"):
    stdin, stdout, _ = client.exec_command(command, timeout=1800)
    if password is not None:
        stdin.write(password + "\n")
        stdin.flush()
    stdin.channel.shutdown_write()
    data = stdout.read()
    code = stdout.channel.recv_exit_status()
    if code:
        raise RuntimeError(f"{action} — код завершения {code}.")
    return data


def install_error(log, fallback):
    stages = {"packages":"Установка системных пакетов", "agents":"Сборка образа агентов",
              "workspace":"Подготовка контейнера проекта", "core":"Запуск службы проектов",
              "portal":"Настройка панели", "system":"Проверка системы"}
    text = log.decode(errors="replace").lower()
    markers = re.findall(r"astralops_failed stage=([a-z]+) line=(\d+)", text)
    stage, line = markers[-1] if markers else ("","")
    context = stages.get(stage, fallback)
    for pattern, reason in [
        ("no space left", "на сервере закончилось место"),
        ("temporary failure resolving", "сервер не может разрешить DNS-имя"),
        ("toomanyrequests", "достигнут лимит загрузки образов из реестра"),
        ("another installation is running", "на сервере уже выполняется установка"),
        ("unable to locate package", "пакет отсутствует в подключённых репозиториях Ubuntu"),
        ("cannot connect to the docker daemon", "служба Docker недоступна"),
        ("could not get lock", "менеджер пакетов занят другой операцией"),
    ]:
        if pattern in text:
            return f"{context} — {reason}."
    return context + (f" — сбой в строке {line} установщика." if line else "") + " Журнал на VPS: /var/log/astralops-install.log."


class ConfirmKey(paramiko.MissingHostKeyPolicy):
    def __init__(self, ask):
        self.ask = ask

    def missing_host_key(self, client, hostname, key):
        digest = base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode().rstrip("=")
        if not self.ask(f"Сверьте отпечаток с консолью провайдера VPS.\n\n{hostname}\nSHA256:{digest}\n\nДоверять этому серверу?"):
            raise RuntimeError("Подключение отменено до отправки пароля.")
        client.get_host_keys().add(hostname, key.get_name(), key)
        client.save_host_keys(str(BASE / "known_hosts"))


def remember(ip):
    ip = str(ipaddress.IPv4Address(ip))
    folder = BASE / "servers" / ip
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "paired").touch()
    target = BASE / "selected-server.txt"
    tmp = target.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(f"https://{ip}:9443", encoding="ascii")
    tmp.replace(target)


def saved_servers():
    ips = set()
    for flag in (BASE / "servers").glob("*/paired"):
        try: ips.add(str(ipaddress.IPv4Address(flag.parent.name)))
        except ValueError: pass
    previous = BASE / "selected-server.txt"
    if previous.is_file():
        match = re.fullmatch(r"https://([0-9.]+):9443", previous.read_text().strip())
        if match:
            old = str(ipaddress.IPv4Address(match[1]))
            folder = BASE / "servers" / old
            folder.mkdir(parents=True, exist_ok=True)
            (folder / "paired").touch()
            ips.add(old)
    return sorted(ips, key=ipaddress.IPv4Address)


def install(ip, username, password, ask, status):
    ip = str(ipaddress.IPv4Address(ip))
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_.-]{0,31}", username) or not password:
        raise ValueError("Введите имя пользователя Linux и пароль SSH.")
    BASE.mkdir(parents=True, exist_ok=True)
    with paramiko.SSHClient() as client:
        known = BASE / "known_hosts"
        if known.exists():
            client.load_host_keys(str(known))
        client.set_missing_host_key_policy(ConfirmKey(ask))
        status("Подключаемся по SSH…")
        client.connect(ip, username=username, password=password, allow_agent=False, look_for_keys=False,
                       timeout=12, auth_timeout=20, banner_timeout=20)
        state = remote(client, "systemctl is-active --quiet astralops-portal && systemctl is-active --quiet astralops-web && echo active || echo setup").strip()
        sudo = "" if username == "root" else "sudo -S -p '' "
        auth = None if username == "root" else password
        if state != b"active":
            if not BUNDLE.is_file():
                raise RuntimeError("Распакуйте ZIP полностью. Рядом с приложением нужен server.tar.gz.")
            remote(client, sudo + "true", auth, action="Проверка прав root / sudo")
            info = remote(client, '. /etc/os-release && printf "%s %s %s" "$ID" "$VERSION_ID" "$(uname -m)"', action="Определение версии Linux").decode().split()
            if len(info) != 3 or info[0] != "ubuntu" or info[2] != "x86_64" or not re.fullmatch(r"[0-9]+\.[0-9]+",info[1]) or tuple(map(int,info[1].split("."))) < (24,4):
                raise RuntimeError("Обнаружена система " + " ".join(info)[:80] + ". Для установки нужна Ubuntu 24.04 или новее на x86-64.")
            stage = remote(client, "mktemp -d /tmp/astralops-XXXXXXXXXXXX").decode().strip()
            if not re.fullmatch(r"/tmp/astralops-[a-zA-Z0-9]{12}", stage):
                raise RuntimeError("VPS не предоставил каталог установки.")
            try:
                status("Передаём серверный комплект…")
                with client.open_sftp() as sftp:
                    last = -1
                    def transferred(sent, total):
                        nonlocal last
                        percent = sent * 100 // max(total, 1)
                        if percent != last:
                            last = percent
                            status(f"Передача серверного комплекта · {percent}%", percent)
                    sftp.put(str(BUNDLE), stage + "/server.tar.gz", callback=transferred)
                status("Устанавливаем службы и собираем окружения. Это может занять несколько минут…")
                command = f"cd {stage} && tar -xzf server.tar.gz && " + sudo + "sh -c " + shlex.quote(
                    "umask 077; bash bootstrap.sh " + ip + " </dev/null >/var/log/astralops-install.log 2>&1")
                try:
                    remote(client, command, auth, action="Установка служб")
                except RuntimeError as failure:
                    log = remote(client, sudo + "tail -c 16384 /var/log/astralops-install.log 2>/dev/null || true", auth)
                    raise RuntimeError(install_error(log, str(failure))) from failure
            finally:
                remote(client, "rm -rf -- " + shlex.quote(stage))
        if username == "root" or state != b"active":
            status("Проверяем доступ службы к странице проектов…")
            check = (
                'cd /opt/astralops/web && test -f vps.html && '
                'test -d assets && chmod 755 . assets && '
                'chmod 644 vps.html && '
                r'find assets -maxdepth 1 -type f \( -name "*.js" -o -name "*.css" \) -exec chmod 644 {} + && '
                'runuser -u astralops -- head -c 1 vps.html >/dev/null'
            )
            remote(client, sudo + "sh -c " + shlex.quote(check), auth,
                   action="Восстановление доступа к файлам панели")
        status("Проверяем защищённый вход на VPS…")
        origin = "https://" + ip + ":9443"
        for attempt in range(45):
            try:
                with urllib.request.urlopen(origin + "/login", timeout=5) as response:
                    if response.status != 200 or b"AstralOps" not in response.read(64000):
                        raise RuntimeError("Адрес не вернул страницу входа AstralOps.")
                break
            except OSError:
                if attempt == 44:
                    raise RuntimeError("Службы запущены, но HTTPS-вход пока недоступен. Проверьте входящие TCP 80 и 9443 и повторите.")
                time.sleep(2)
        # Read first-login details only after privileged SSH authentication and only before TOTP enrollment.
        command = "if test ! -e /var/lib/astralops/.AstralOps/portal-auth.json && test -f /root/.astralops-first-login; then cat /root/.astralops-first-login; fi"
        # Ordinary users can connect to an existing installation without sudo.
        if username == "root" or state != b"active" or remote(client, "sudo -S -p '' -v 2>/dev/null && echo yes || true", auth).strip()==b"yes":
            credentials = remote(client, sudo + "sh -c " + shlex.quote(command), auth).decode().splitlines()
            if len(credentials) == 2:
                protect(ip, credentials)
        remember(ip)


def protect(ip, credentials):
    folder = BASE / "servers" / ip
    folder.mkdir(parents=True, exist_ok=True)
    import ctypes
    from ctypes import wintypes
    import tempfile

    class Blob(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]

    encrypt = ctypes.WinDLL("crypt32", use_last_error=True).CryptProtectData
    encrypt.argtypes = [ctypes.POINTER(Blob), wintypes.LPCWSTR, ctypes.POINTER(Blob),
                        ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    encrypt.restype = wintypes.BOOL
    free = ctypes.WinDLL("kernel32").LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    # PowerShell's SecureString reader expects hex-encoded user-scope DPAPI over UTF-16LE.
    for name, value in (("portal-setup", credentials[1]), ("portal", credentials[0])):
        raw = value.encode("utf-16le")
        buf = (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw)
        output = Blob()
        try:
            if not encrypt(ctypes.byref(Blob(len(raw), buf)), None, None, None, None, 1, ctypes.byref(output)):
                raise RuntimeError(f"Windows не смогла защитить данные входа (DPAPI {ctypes.get_last_error()}).")
            encrypted = ctypes.string_at(output.data, output.size).hex()
        finally:
            ctypes.memset(buf, 0, len(raw))
            if output.data:
                free(output.data)
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
            tmp.write(encrypted.encode("ascii"))
        path = Path(tmp.name)
        try:
            path.replace(folder / (name + ".dpapi"))
        finally:
            path.unlink(missing_ok=True)


def password_field(row, message):
    entry = ttk.Entry(row, width=32, show="•")
    entry.pack(side="left", fill="x", expand=True)

    def paste(*, replace=False):
        try:
            value = entry.clipboard_get()
        except tk.TclError:
            message.set("В буфере обмена нет текста. Скопируйте пароль ещё раз.")
            return "break"
        if replace:
            entry.delete(0, "end")
        elif entry.selection_present():
            entry.icursor("sel.first")
            entry.delete("sel.first", "sel.last")
        entry.insert("insert", value)
        entry.focus_set()
        message.set("")
        return "break"

    def ctrl_key(event):
        # Windows reports the physical V key even with a Cyrillic layout.
        if event.keycode == 86:
            return paste()

    entry.bind("<Control-KeyPress>", ctrl_key)
    entry.bind("<Control-v>", lambda _: paste())
    entry.bind("<<Paste>>", lambda _: paste())
    ttk.Button(row, text="Вставить", command=lambda: paste(replace=True)).pack(side="left", padx=(6, 0))
    return entry


def main():
    root = tk.Tk()
    root.title("AstralOps · Подключение VPS")
    panel = ttk.Frame(root, padding=24)
    panel.pack(fill="both", expand=True)
    saved = saved_servers()
    profile_buttons=[]
    if saved:
        ttk.Label(panel,text="Мои VPS",font=("Segoe UI",16)).pack(anchor="w")
        def select(ip):
            nonlocal finished
            remember(ip)
            finished=True
            root.destroy()
        for ip in saved:
            saved_button=ttk.Button(panel,text="Открыть "+ip,command=lambda value=ip:select(value))
            saved_button.pack(fill="x",pady=2)
            profile_buttons.append(saved_button)
        ttk.Separator(panel).pack(fill="x",pady=10)
    ttk.Label(panel,text="Подключить Linux VPS",font=("Segoe UI",16)).pack(anchor="w")
    ttk.Label(panel,text="Для новой установки нужна Ubuntu 24.04 или новее, x86-64 и учётная запись с правами root или sudo. Для готовой панели достаточно доступа по SSH.",wraplength=390).pack(anchor="w",pady=8)
    msg=tk.StringVar()
    fields=[]
    for label,default in [("IPv4 сервера",os.environ.get("ASTRALOPS_SETUP_IP","")),("Пользователь SSH","root"),("Пароль SSH","")]:
        ttk.Label(panel,text=label).pack(anchor="w")
        if len(fields) == 2:
            row = ttk.Frame(panel)
            row.pack(fill="x", pady=(0,8))
            entry = password_field(row, msg)
        else:
            entry=ttk.Entry(panel,width=48)
            entry.insert(0,default)
            entry.pack(fill="x",pady=(0,8))
        fields.append(entry)
    finished=False
    def ask(text):
        event=threading.Event()
        choice=[]
        def prompt():
            choice.append(messagebox.askyesno("Ключ SSH",text,parent=root))
            event.set()
        root.after(0,prompt)
        event.wait()
        return choice[0]
    bar=ttk.Progressbar(panel)
    def report(text,percent=None):
        def draw():
            msg.set(text)
            bar.stop()
            if percent is None:
                bar.configure(mode="indeterminate")
                bar.start(16)
            else:
                bar.configure(mode="determinate",value=percent)
        root.after(0,draw)
    def worker(args):
        nonlocal finished
        try:
            install(*args,ask,report)
        except Exception as exc:
            text="Неверное имя пользователя или пароль SSH." if isinstance(exc,paramiko.AuthenticationException) else str(exc)
            root.after(0,bar.stop)
            root.after(0,bar.pack_forget)
            root.after(0,msg.set,text)
            root.after(0,lambda:[b.config(state="normal") for b in [button,*profile_buttons]])
        else:
            finished=True
            root.after(0,root.destroy)
    def submit(*_):
        if button.instate(["disabled"]):return
        args=[field.get() for field in fields]
        bar.pack(fill="x",pady=5)
        fields[2].delete(0,"end")
        for b in [button,*profile_buttons]: b.config(state="disabled")
        threading.Thread(target=worker,args=(args,),daemon=True).start()
    button=ttk.Button(panel,text="Подключить и настроить",command=submit)
    button.pack(fill="x",pady=6)
    ttk.Label(panel,textvariable=msg,wraplength=390).pack(anchor="w")
    root.bind("<Return>",submit)
    fields[0].focus()
    root.mainloop()
    return 0 if finished else 1


if __name__ == "__main__":
    sys.exit(main())

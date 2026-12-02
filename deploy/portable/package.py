"""Pack only named build products and deployment sources. Linux scripts use LF."""
import argparse
import io
import json
from pathlib import Path
import tarfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]


def bundle(stage):
    out = stage / "out"
    with tarfile.open(out/"server.tar.gz", "w:gz", compresslevel=5) as tar:
        def add(name, data, executable=False):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755 if executable else 0o644
            tar.addfile(info, io.BytesIO(data))

        for name in ("astralopsd","proxy-agent","caddy"):
            add(name,(stage/"payload"/name).read_bytes(),True)
        add("AstralOps-Folder.exe",(stage/"payload/AstralOps-Folder.exe").read_bytes())
        scripts = {
            "deploy/vps": "install.sh register-project.py stop-clients.sh offline.yaml astralops-host.service",
            "deploy/private-cli": "run.sh accounts.py",
            "deploy/ssh-workspace": "compose.yaml",
            "deploy/portable":"bootstrap.sh",
        }
        def source(directory, name, prefix=""):
            add(prefix+name,(ROOT/directory/name).read_bytes().replace(b"\r\n",b"\n"),name.endswith(".sh"))
        for directory,names in scripts.items():
            for name in names.split():source(directory,name)
        for directory,names in {
            "portal":"Caddyfile portal.py devices.py signin.py projects.py chat.py threads.py task_terminal.py chat_sync.py native.cjs changes.py observe.py baseline.py baseline.pl project_links.py browse.pl limits.yaml sshd-link.conf astralops-link.service astralops-portal.service astralops-web.service",
            "private-cli":"Dockerfile",
            "ssh-workspace":"Dockerfile sshd_config",
        }.items():
            for name in names.split():source("deploy/"+directory,name,directory+"/")
        for name in ("appearance.css","appearance.js"):
            source("apps/vps-tauri/launch",name,"portal/")
        with urllib.request.urlopen("https://api.github.com/meta",timeout=30) as resp:
            keys=json.load(resp)["ssh_keys"]
        add("github_hosts","".join("github.com "+key+"\n" for key in keys).encode())
        dist=ROOT/"apps/desktop/dist"
        for f in [dist/"vps.html",*sorted((dist/"assets").glob("*.css")),*sorted((dist/"assets").glob("*.js"))]:
            add("web/"+f.relative_to(dist).as_posix(),f.read_bytes())
    with zipfile.ZipFile(stage/"AstralOps-Windows-x64-portable.zip","w",zipfile.ZIP_DEFLATED) as z:
        for name in ("AstralOps-VPS.exe","AstralOps-Setup.exe","server.tar.gz"):
            z.write(out/name,name)
        z.write(ROOT/"deploy/portable/README.md","README.md")
        z.write(ROOT/"LICENSE","LICENSE")
        for license in sorted((stage/"licenses").rglob("*")):
            if license.is_file(): z.write(license,"licenses/"+license.relative_to(stage/"licenses").as_posix())


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("stage",type=Path)
    bundle(parser.parse_args().stage)

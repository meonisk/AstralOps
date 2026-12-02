#!/usr/bin/env bash
# Ubuntu amd64 with systemd, invoked over an authenticated SSH connection.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
cd "$(dirname "$0")"
ip=${1:?public IPv4}
source /etc/os-release
[[ $ID == ubuntu && $(uname -m) == x86_64 && $(id -u) == 0 ]] && dpkg --compare-versions "$VERSION_ID" ge 24.04 || { echo "Requires Ubuntu 24.04 or newer, amd64, and root or sudo"; exit 1; }
stage=system
trap 'printf "ASTRALOPS_FAILED stage=%s line=%s\n" "$stage" "$LINENO" >&2' ERR
exec 9>/run/astralops-install.lock
flock -n 9 || { echo "Another installation is running"; exit 1; }
if systemctl is-active --quiet astralops-portal && systemctl is-active --quiet astralops-web; then exit 0; fi
stage=packages
# apt update and apt install use different locks. Retry only lock contention.
install_packages() {
    local output code deadline=$((SECONDS + 900))
    output=$(mktemp)
    while true; do
        if LC_ALL=C apt-get -o Acquire::Retries=3 -o DPkg::Lock::Timeout=10 "$@" >"$output" 2>&1; then
            cat "$output"
            rm -f "$output"
            return 0
        else
            code=$?
        fi
        if ! grep -Eq '^E: (Could not get lock|Unable to acquire the dpkg frontend lock.*(another process|locked))' "$output" || (( SECONDS >= deadline )); then
            cat "$output" >&2
            rm -f "$output"
            return "$code"
        fi
        echo "Waiting for the Ubuntu package manager to release its lock"
        sleep 5
    done
}
install_packages update -qq
install_packages install -y python3-aiohttp python3-jsonschema python3-bcrypt qrencode openssh-server ca-certificates
if ! docker compose version >/dev/null 2>&1; then install_packages install -y docker.io docker-compose-v2; fi
systemctl enable --now docker
stage=agents
docker build -t astralops-private-cli:latest private-cli
stage=workspace
docker build -t astralops-ssh-workspace:offline ssh-workspace
gateway=$(awk '$1 == "image:" {print $2}' compose.yaml)
docker pull "$gateway"
docker tag "$gateway" astralops-ssh-gateway:offline
stage=core
ASTRALOPS_PREBUILT_IMAGES=1 bash install.sh
stage=portal
base=/opt/astralops
state=/var/lib/astralops
getent group astralops-web >/dev/null || groupadd --system astralops-web
id astralops-web >/dev/null 2>&1 || useradd --system --gid astralops-web --no-create-home --shell /usr/sbin/nologin astralops-web
id astralops-link >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin astralops-link
usermod -aG docker astralops
install -m 644 AstralOps-Folder.exe "$base/"
install -m 755 caddy /usr/local/bin/caddy
install -m 644 portal/{portal.py,projects.py,chat.py,threads.py,task_terminal.py,chat_sync.py,native.cjs,changes.py,observe.py,baseline.py,baseline.pl,project_links.py,devices.py,signin.py,appearance.css,appearance.js,sshd-link.conf,Caddyfile,limits.yaml,browse.pl} github_hosts "$base/"
install -m 644 portal/*.service /etc/systemd/system/
install -d -m 700 -o astralops -g astralops "$state/.ssh/projects"
grep -Fxq 'Include ~/.ssh/projects/*.conf' "$state/.ssh/config" || sed -i '1iInclude ~/.ssh/projects/*.conf' "$state/.ssh/config"
install -d -m 755 /run/sshd
/usr/sbin/sshd -t -f "$base/sshd-link.conf"
python3 - "$ip" <<'PY'
import os,sys,hashlib,secrets,bcrypt
from pathlib import Path
import ipaddress
ip=str(ipaddress.IPv4Address(sys.argv[1]))
env=Path("/etc/astralops-web.env")
if not env.exists():
    os.umask(0o077)
    pw=secrets.token_urlsafe(27)
    key=secrets.token_urlsafe(32)
    Path("/root/.astralops-first-login").write_text(pw+"\n"+key+"\n")
    boot=Path("/etc/astralops-bootstrap.sha256")
    boot.write_text(hashlib.sha256(key.encode()).hexdigest())
    boot.chmod(0o644)
    env.write_text("ASTRALOPS_PUBLIC_HOST="+ip+"\nASTRALOPS_PASSWORD_HASH="+bcrypt.hashpw(pw.encode(),bcrypt.gensalt()).decode()+"\n")
PY
systemctl daemon-reload
systemctl enable --now astralops-link astralops-portal astralops-web
if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  for port in 80 9443 9444; do ufw allow "$port/tcp"; done
fi

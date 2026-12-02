#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ $(id -u) == 0 && $(uname -m) == x86_64 ]] || { echo "Run as root on Linux x86_64" >&2; exit 1; }
for tool in systemctl docker python3 ssh-keygen runuser; do command -v "$tool" >/dev/null; done
docker compose version >/dev/null
if [[ ${ASTRALOPS_PREBUILT_IMAGES:-0} != 1 ]]; then docker load -i images.tar; fi
getent passwd astralops >/dev/null || useradd --system --user-group --home-dir /var/lib/astralops --create-home --shell /usr/sbin/nologin astralops
base=/opt/astralops
state=/var/lib/astralops
install -d -m 755 "$base"
install -d -m 700 -o astralops -g astralops "$state" "$state/.ssh"
install -m 755 astralopsd "$base/astralopsd.new"
mv "$base/astralopsd.new" "$base/astralopsd"
install -m 755 proxy-agent "$base/proxy-agent"
# Retire the login synchronizer left by older bundles, including pending cleanup hooks.
if [[ -f "$base/accounts.py" ]]; then install -m 644 /dev/null "$base/accounts.py"; fi
install -m 755 run.sh stop-clients.sh "$base/"
# Only the static UI is public. The portable installer runs with umask 077.
install -d -m 755 "$base/web" "$base/web/assets"
install -m 644 web/assets/* "$base/web/assets/"
install -m 644 web/*.html "$base/web/"
install -m 644 compose.yaml offline.yaml "$base/"
key="$state/.ssh/workspace"
[[ -s $key ]] || runuser -u astralops -- ssh-keygen -q -t ed25519 -N '' -f "$key"
export ASTRALOPS_AUTHORIZED_KEYS="$key.pub"
export ASTRALOPS_SSH_PORT=2222
compose=(docker compose --project-name astralops-vps -f "$base/compose.yaml" -f "$base/offline.yaml")
"${compose[@]}" up -d --no-build --pull never
for attempt in {1..30}; do
  "${compose[@]}" exec -T workspace test -s /keys/host.pub && break
  sleep 1
done
host_key=$("${compose[@]}" exec -T workspace cat /keys/host.pub)
printf 'astralops-vps-workspace %s\n' "$host_key" > "$state/.ssh/astralops_known_hosts"
cat > "$state/.ssh/astralops_config" <<EOF
Host astralops-vps-workspace
    HostName 127.0.0.1
    Port 2222
    User agent
    IdentityFile $key
    IdentitiesOnly yes
    StrictHostKeyChecking yes
    HostKeyAlias astralops-vps-workspace
    UserKnownHostsFile $state/.ssh/astralops_known_hosts
EOF
config="$state/.ssh/config"
if ! grep -Fxq 'Include ~/.ssh/astralops_config' "$config" 2>/dev/null; then
  { echo 'Include ~/.ssh/astralops_config'; [[ ! -f $config ]] || cat "$config"; } > "$config.new"
  mv "$config.new" "$config"
fi
chown astralops:astralops "$config" "$state/.ssh/astralops_config" "$state/.ssh/astralops_known_hosts"
chmod 600 "$config" "$state/.ssh/astralops_config" "$state/.ssh/astralops_known_hosts"
runuser -u astralops -- ssh -o BatchMode=yes astralops-vps-workspace 'test -w /workspace'
install -m 644 astralops-host.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable astralops-host.service
systemctl restart astralops-host.service
python3 register-project.py

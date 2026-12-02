#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 )) || [[ ! $2 =~ ^ws_[a-zA-Z0-9_-]+$ ]]; then
  echo "Usage: run.sh codex|claude|agy WORKSPACE_ID [CLI arguments]" >&2
  exit 2
fi
client=$1
export ASTRALOPS_WORKSPACE_ID=$2
shift 2
install_dir="$(dirname "$(realpath "$0")")"
if [[ ${ASTRALOPS_CONTAINER_NAME:-} =~ ^astralops-(term_[0-9a-f]+)$ && -f $install_dir/threads.py ]]; then
  terminal_id=${BASH_REMATCH[1]}
  target=$(python3 "$install_dir/threads.py" "$ASTRALOPS_WORKSPACE_ID" "$client" "$terminal_id")
  if [[ $target =~ ^live:([0-9a-f]{32})$ ]]; then
    exec python3 "$install_dir/task_terminal.py" "$terminal_id" "${BASH_REMATCH[1]}"
  fi
  if [[ -n $target ]]; then
    case "$client" in
      codex) set -- resume "$target" ;;
      claude) set -- --resume "$target" ;;
      agy) set -- --conversation "$target" ;;
    esac
  fi
fi
case "$client" in
  codex) args=(-c 'mcp_servers.astralops_remote.command="socat"' -c 'mcp_servers.astralops_remote.args=["STDIO","UNIX-CONNECT:/bridge/mcp.sock"]') ;;
  claude)
    args=(--mcp-config /bridge/mcp.json --strict-mcp-config)
    if [[ ${1:-} == mcp ]]; then args=(); fi ;;
  agy) args=() ;;
  *) echo "Unknown client: $client" >&2; exit 2 ;;
esac
export ASTRALOPS_HELPER
ASTRALOPS_HELPER=$(command -v "${ASTRALOPS_HELPER:-astralopsd}")
umask 077
profile="${XDG_DATA_HOME:-$HOME/.local/share}/astralops-cli/$client/$ASTRALOPS_WORKSPACE_ID"
mkdir -p "$profile"
account_root=$(dirname "$(dirname "$profile")")
python3 "$install_dir/accounts.py" "$account_root" "$client"
bridge=$(mktemp -d)
cat > "$bridge/mcp.json" <<'JSON'
{"mcpServers":{"astralops_remote":{"command":"socat","args":["STDIO","UNIX-CONNECT:/bridge/mcp.sock"]}}}
JSON
# The accepted connection is bound to the workspace chosen by the operator.
recorder="$(dirname "$(realpath "$0")")/changes.py"
if [[ -f $recorder ]]; then
  export ASTRALOPS_CHANGE_RECORDER="$recorder" ASTRALOPS_PRIVATE_CLIENT="$client"
fi
"$ASTRALOPS_HELPER" workspace-mcp-listen "$ASTRALOPS_WORKSPACE_ID" "$bridge/mcp.sock" &
broker=$!
cleanup() {
  kill "$broker" 2>/dev/null || true
  wait "$broker" 2>/dev/null || true
  rm -f "$bridge/mcp.sock" "$bridge/mcp.json"
  rmdir "$bridge"
  python3 "$install_dir/accounts.py" "$account_root" "$client"
}
trap cleanup EXIT
for ((i=0; i<100; i++)); do
  [[ -S "$bridge/mcp.sock" ]] && break
  kill -0 "$broker"
  sleep .02
done
[[ -S "$bridge/mcp.sock" ]] || { echo "Workspace socket unavailable" >&2; exit 1; }
tty=()
if [[ -t 0 && -t 1 ]]; then tty=(-t); fi
client_mount=()
entrypoint=$client
case "$client" in
  agy)
    mkdir -p "$profile/.gemini/config"
    client_mount=(--mount "type=bind,src=$bridge/mcp.json,dst=/profile/.gemini/config/mcp_config.json,readonly") ;;
  claude)
    client_mount=(--mount "type=bind,src=$bridge/mcp.json,dst=/work/.mcp.json,readonly") ;;
esac
if [[ ${ASTRALOPS_NATIVE_MODE:-} =~ ^(list|read|turn)$ ]]; then
  client_mount+=(--mount "type=bind,src=$install_dir/native.cjs,dst=/native.cjs,readonly")
  entrypoint=node
  args=(--max-old-space-size=192 /native.cjs "$client" "$ASTRALOPS_NATIVE_MODE")
fi
container_name=()
if [[ -n ${ASTRALOPS_CONTAINER_NAME:-} ]]; then container_name=(--name "$ASTRALOPS_CONTAINER_NAME"); fi
service_label=()
if [[ -n ${ASTRALOPS_SERVICE_TAG:-} ]]; then service_label=(--label "org.astralops.service=$ASTRALOPS_SERVICE_TAG"); fi
docker run "${service_label[@]}" "${container_name[@]}" --rm -i "${tty[@]}" --user "$(id -u):$(id -g)" --cap-drop ALL \
  --security-opt no-new-privileges --read-only --tmpfs /tmp:mode=1777 \
  --mount "type=bind,src=$profile,dst=/profile" --env HOME=/profile \
  --mount "type=bind,src=$bridge,dst=/bridge,readonly" \
  "${client_mount[@]}" \
  --entrypoint "$entrypoint" "${ASTRALOPS_CLI_IMAGE:-astralops-private-cli}" "${args[@]}" "$@"

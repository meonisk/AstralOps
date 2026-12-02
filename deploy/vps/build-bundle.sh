#!/usr/bin/env bash
# Build on an online Linux x86_64 machine; the target only loads these files.
set -euo pipefail
out=$(realpath -m "${1:?Usage: build-bundle.sh OUTPUT_DIRECTORY}")
cd "$(dirname "$0")/../.."
mkdir -p "$out/web"
npm ci
npm run build -w apps/desktop
cp -R apps/desktop/dist/. "$out/web/"
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o "$out/astralopsd" ./daemon
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o "$out/proxy-agent" ./proxy-agent
docker build --platform linux/amd64 -t astralops-private-cli deploy/private-cli
docker build --platform linux/amd64 -t astralops-ssh-workspace:offline deploy/ssh-workspace
gateway=$(awk '$1 == "image:" {print $2}' deploy/ssh-workspace/compose.yaml)
docker pull --platform linux/amd64 "$gateway"
docker tag "$gateway" astralops-ssh-gateway:offline
docker save -o "$out/images.tar" astralops-private-cli:latest astralops-ssh-workspace:offline astralops-ssh-gateway:offline
cp deploy/vps/{install.sh,open-ui.py,register-project.py,stop-clients.sh,offline.yaml,astralops-host.service} deploy/private-cli/{run.sh,accounts.py} deploy/ssh-workspace/compose.yaml "$out/"

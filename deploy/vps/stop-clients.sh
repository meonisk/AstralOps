#!/bin/sh
set -eu
docker ps -aq --filter label=org.astralops.service=astralops-vps | xargs -r docker rm -f

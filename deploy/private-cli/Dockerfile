FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends socat ca-certificates curl unzip && rm -rf /var/lib/apt/lists/* && \
    npm install -g @openai/codex @anthropic-ai/claude-code && \
    curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/install-agy && \
    bash /tmp/install-agy && install /root/.local/bin/agy /usr/local/bin/agy && rm /tmp/install-agy && \
    codex --version && claude --version && agy --version
WORKDIR /work

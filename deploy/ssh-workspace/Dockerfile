FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    openssh-server build-essential ca-certificates git ripgrep && \
    rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_* && \
    useradd --create-home --uid 1000 --shell /bin/bash agent && \
    passwd -d agent && install -d -o agent -g agent /workspace && mkdir -p /run/sshd /etc/astralops
COPY sshd_config /etc/ssh/sshd_config
CMD ["sh", "-ec", "install -m 0644 /etc/astralops/authorized_keys /run/sshd/authorized_keys; if [ ! -s /keys/host ]; then ssh-keygen -q -t ed25519 -N '' -f /keys/host; fi; exec /usr/sbin/sshd -D -e"]

"""Open the VPS browser console through a local OpenSSH tunnel."""
import argparse
import json
import re
import socket
import subprocess
import sys
import urllib.parse
import webbrowser

parser = argparse.ArgumentParser()
parser.add_argument("host", help="SSH alias or user@host")
parser.add_argument("-p", "--ssh-port", type=int, default=22)
args = parser.parse_args()
ssh = ["ssh", "-p", str(args.ssh_port), "-o", "ExitOnForwardFailure=yes",
       "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3"]
runtime = json.loads(subprocess.check_output(
    [*ssh, "--", args.host, "cat /var/lib/astralops/.AstralOps/runtime/daemon.json"]))
port = int(runtime["port"])
if not 1 <= port <= 65535 or not re.fullmatch(r"[a-f0-9]{64}", runtime["token"]):
    sys.exit("Invalid AstralOps runtime")
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    local_port = sock.getsockname()[1]
forward = f"127.0.0.1:{local_port}:127.0.0.1:{port}"
with subprocess.Popen([*ssh, "-T", "-L", forward, "--", args.host, "echo READY && cat >/dev/null"],
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE) as tunnel:
    try:
        if tunnel.stdout.readline().strip() != b"READY":
            sys.exit("SSH tunnel did not start")
        url = f"http://127.0.0.1:{local_port}/ui/vps.html#token=" + urllib.parse.quote(runtime["token"])
        if not webbrowser.open(url):
            print("Open this private URL in your browser:", url)
        print("AstralOps connected. Keep this window open. Ctrl+C closes the tunnel.", flush=True)
        tunnel.wait()
    except KeyboardInterrupt:
        pass
    finally:
        tunnel.terminate()

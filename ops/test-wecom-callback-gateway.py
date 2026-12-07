"""Exercise the shipped Nginx snippet and fallback offline with synthetic markers."""
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, build_opener

ops = Path(__file__).resolve().parent
nginx = os.environ.get("NGINX_BIN") or shutil.which("nginx")
if not nginx:
    raise SystemExit("An Nginx executable is required")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


opener = build_opener(NoRedirect())
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    bridge = root / "srvfapp-wecom-bridge.html"
    live_bytes = (ops / "wecom-callback.html").read_bytes()
    snippet = (ops / "wecom-callback.nginx.conf").read_text().replace(
        "/www/sites/app.srvf.team/index", str(root)
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    conf = root / "nginx.conf"
    conf.write_text(f"""pid {root}/nginx.pid;
error_log {root}/error.log;
events {{}}
http {{
    access_log {root}/access.log combined;
    server {{
        listen 127.0.0.1:{port};
        absolute_redirect off;
        {snippet}
        location = /control {{ return 200 "ok"; }}
    }}
}}
""")
    base = f"http://127.0.0.1:{port}"
    args = [nginx, "-p", str(root), "-c", str(conf)]
    subprocess.run(args + ["-t"], check=True, capture_output=True)
    server = subprocess.Popen(args + ["-g", "daemon off;"], stderr=subprocess.DEVNULL)
    markers = []
    control = secrets.token_hex(12)
    try:
        for _ in range(100):
            try:
                with opener.open(f"{base}/control?probe={control}", timeout=1) as response:
                    assert response.status == 200
                break
            except URLError:
                if server.poll() is not None:
                    raise RuntimeError("Nginx stopped during startup")
                time.sleep(0.05)
        else:
            raise RuntimeError("Nginx failed to start")
        # Restore the asset after an empty interval to also cover a rollback.
        for phase in ("installed", "missing", "restored"):
            if phase == "missing":
                bridge.unlink()
            else:
                bridge.write_bytes(live_bytes)
            for client in ("", "&client=srvf-app"):
                code, state = secrets.token_hex(12), secrets.token_hex(12)
                markers.extend((code, state))
                query = f"code={code}&state={state}{client}"
                try:
                    response = opener.open(f"{base}/auth/wecom/callback?{query}", timeout=3)
                except HTTPError as error:
                    response = error
                with response:
                    assert response.headers["Cache-Control"] == "no-store"
                    assert response.headers["Referrer-Policy"] == "no-referrer"
                    if phase == "missing":
                        assert response.status == 302
                        assert response.headers["Location"] == f"/h5/#/wecom-return?{query}"
                    else:
                        assert response.status == 200 and response.read() == live_bytes
    finally:
        server.terminate()
        server.wait(timeout=8)
    assert control in (root / "access.log").read_text()
    logs = (root / "access.log").read_text() + (root / "error.log").read_text()
    assert all(marker not in logs for marker in markers)
    print("PASS: old/new clients across installed, missing, restored; access/error logs clean")

"""Run both gateway modes on loopback with only synthetic files and callback markers."""
import http.client
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path

from root_release import LEGACY, ROUTES, controls_bundle

NGINX = os.environ.get("NGINX_BIN") or shutil.which("nginx")
FILES = controls_bundle()


def check_gateway(root, mode, active):
    mounts = {
        "/srv/app-root": root / "new", "/srv/h5/srvfapp": root / "old",
        "/srv/app-ops": root / "ops", "/srv/previous": root / "history",
        "/www/sites/app.srvf.team/index": root / "callback",
    }
    for directory in mounts.values():
        directory.mkdir()
    bridge = root / "callback/srvfapp-wecom-bridge.html"
    for name, base in (("new", "/"), ("old", LEGACY)):
        directory = root / name
        (directory / "assets").mkdir()
        (directory / "index.html").write_text(base)
        (directory / "assets/current.js").write_text(base)
        (directory / "sw.js").write_text("active")
        (directory / "manifest.webmanifest").write_text(base)
    (root / "ops/retire-scope.js").write_bytes(FILES["retire-scope.js"])
    historical = root / "history/h5/srvfapp/assets"
    historical.mkdir(parents=True)
    (historical / "earlier.js").write_text("previous")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    prefix = "rollback-" if mode == "rollback" else ""
    snippets = ["h5-static.nginx.conf", mode + "-entry.nginx.conf", prefix + "wecom-callback.nginx.conf"]
    config = "\n".join(FILES[name].decode() for name in snippets)
    for source, target in mounts.items():
        config = config.replace(source, str(target))
    conf = root / "nginx.conf"
    conf.write_text(f"""pid {root}/nginx.pid;
error_log {root}/error.log;
events {{}}
http {{
    types {{ text/html html; application/javascript js; }}
    access_log {root}/access.log combined;
    server {{
        listen 127.0.0.1:{port};
        {config}
        location = /control {{ return 200 "ok"; }}
        location ^~ /api/ {{ return 401; }}
        location ^~ /_AMapService/ {{ return 403; }}
    }}
}}
""")

    def request(path, method="GET"):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            connection.request(method, path)
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    args = [NGINX, "-p", str(root), "-c", str(conf)]
    subprocess.run(args + ["-t"], check=True, capture_output=True)
    server = subprocess.Popen(args + ["-g", "daemon off;"], stderr=subprocess.DEVNULL)
    markers = []
    control = secrets.token_hex(12)
    try:
        for _ in range(100):
            try:
                assert request("/control?probe=" + control)[2] == b"ok"
                break
            except OSError:
                if server.poll() is not None:
                    raise RuntimeError("Nginx stopped during startup")
                time.sleep(0.05)
        else:
            raise RuntimeError("Nginx failed to start")

        for entry in ("/", LEGACY, LEGACY[:-1], LEGACY + "index", LEGACY + "index.html",
                      "/index", "/index.html"):
            status, headers, body = request(entry + "?from=chat")
            assert headers["Cache-Control"] == "no-store"
            if entry == active or (mode == "root" and entry == "/index.html"):
                assert status == 200 and body == active.encode()
            else:
                assert status == 302 and headers["Location"] == active
        for base in ("/", LEGACY):
            assert request(base, "HEAD")[::2] == (200, b"")
            status, headers, body = request(base + "sw.js")
            assert status == 200 and headers["Cache-Control"] == "no-store"
            assert body == (b"active" if base == active else FILES["retire-scope.js"])
            status, headers, body = request(base + "manifest.webmanifest")
            assert status == 200 and body == active.encode() and headers["Cache-Control"] == "no-store"
            status, headers, body = request(base + "assets/current.js")
            assert status == 200 and body == base.encode() and "immutable" in headers["Cache-Control"]
        assert request(LEGACY + "assets/earlier.js")[::2] == (200, b"previous")
        assert request("/api/synthetic")[0] == 401
        assert request("/_AMapService/test")[0] == 403
        for missing in ("/nginx.conf", "/admin/index.html", "/srvfapp-wecom-bridge.html",
                        "/assets/no.js", LEGACY + "assets/no.js", "/missing"):
            status, headers, body = request(missing)
            assert status == 404 and headers["Content-Type"].startswith("text/plain")
            assert b"html" not in body.lower()

        live_bytes = FILES[prefix + "wecom-callback.html"]
        assert f"window.location.replace('{active}#/wecom-return?'".encode() in live_bytes
        for phase in ("installed", "missing", "restored"):
            if phase == "missing":
                bridge.unlink()
            else:
                bridge.write_bytes(live_bytes)
            for client in ("", "&client=srvf-app"):
                code, state = secrets.token_hex(12), secrets.token_hex(32)
                markers.extend((code, state))
                status, headers, body = request(f"/auth/wecom/callback?code={code}&state={state}{client}")
                assert headers["Cache-Control"] == "no-store"
                assert headers["Referrer-Policy"] == "no-referrer"
                if phase == "missing":
                    assert status == 302 and headers["Location"] == active + "#/wecom-return?"
                else:
                    assert status == 200 and body == live_bytes
        # A broken active mount must fail the startup probe.
        (root / ("new" if mode == "root" else "old") / "index.html").unlink()
        assert request(active)[0] == 503
        assert request("/", "HEAD")[0] == request(LEGACY, "HEAD")[0] == 503
    finally:
        server.terminate()
        server.wait(timeout=8)
    logs = (root / "access.log").read_text() + (root / "error.log").read_text()
    assert control in logs and all(marker not in logs for marker in markers)
    print("PASS", mode, "entry, probes, assets, worker, bridge, clean access/error logs")


if __name__ == "__main__":
    if not NGINX or not __debug__:
        raise SystemExit("Run with Nginx and Python assertions enabled")
    for name, base in ROUTES.items():
        with tempfile.TemporaryDirectory() as tmp:
            check_gateway(Path(tmp), name, base)

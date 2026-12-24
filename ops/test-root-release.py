"""用临时静态目录验证封存与自启校验。无需网络，也不读取任何现有配置。"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from root_release import LEGACY, OPS

ORIGIN = "https://app.example.test"


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def fixture(folder, base):
    manifest = {"start_url": base, "scope": base, "icons": []}
    if base == "/":
        manifest["id"] = LEGACY
    write(folder / "manifest.webmanifest", json.dumps(manifest))
    write(folder / "index.html", f'<script src="{base}assets/index-12341234.js"></script>')
    write(folder / "assets/index-12341234.js", "fixture")
    write(folder / "sw.js", 'load("workbox-abcdef");precache([{url:"index.html"}])')
    write(folder / "workbox-abcdef.js", "fixture")


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / "root"
        self.old = self.base / "old"
        self.history = self.base / "history"
        self.controls = self.base / "controls"
        self.manifest = self.base / "sealed.json"
        fixture(self.root, "/")
        fixture(self.old, LEGACY)
        write(self.history / "assets/previous-12341234.js", "previous")
        self.cmd = [
            sys.executable, "-B", OPS / "root_release.py", "--origin", ORIGIN,
            "--root", self.root, "--old", self.old, "--history", self.history,
            "--old-bridge", OPS / "wecom-callback.html",
            "--old-callback-config", OPS / "wecom-callback.nginx.conf",
            "--controls", self.controls, "--manifest", self.manifest,
        ]

    def invoke(self, *args, ok=True):
        run = subprocess.run([*self.cmd, *args], capture_output=True, text=True, timeout=10)
        self.assertEqual(run.returncode == 0, ok, run.stderr[-300:])
        if not ok:
            self.assertIn("ValueError", run.stderr)
        return run.stdout.strip()

    def test_direction_and_digest(self):
        sha = self.invoke()
        self.invoke(ok=False)
        modes = json.loads(self.manifest.read_bytes())["modes"]
        for name, mode in modes.items():
            other = modes["root" if name == "rollback" else "rollback"]
            args = ["--mode", name, "--sha256", sha, "--landing", mode["landing"]]
            for key in ("gateway", "callback", "bridge"):
                args += ["--active-" + key, self.controls / mode[key]]
            self.assertEqual(self.invoke(*args), "verified " + name)
            for key, wrong in [("sha256", "0" * 64), ("landing", other["landing"])] + [
                ("active-" + k, self.controls / other[k]) for k in ("gateway", "callback", "bridge")
            ]:
                bad = args.copy()
                bad[bad.index("--" + key) + 1] = wrong
                self.invoke(*bad, ok=False)
        write(self.controls / "retire-scope.js", "changed")
        self.invoke(*args, ok=False)

    def test_refuse_unrelated_files_and_collisions(self):
        for name in [".env", "admin/index.html", "static/vditor-3.11.2/extra.sql", "assets/x.js.map"]:
            target = self.root / name
            write(target, "unapproved")
            self.invoke(ok=False)
            target.unlink()
        alias = self.root / "icons"
        alias.symlink_to(self.old, target_is_directory=True)
        self.invoke(ok=False)
        alias.unlink()
        write(self.history / "assets/index-12341234.js", "would-shadow")
        self.invoke(ok=False)

    def test_protect_mount_and_manifest(self):
        self.invoke("--controls", self.root / "private", ok=False)
        self.invoke("--manifest", self.old / "bad.json", ok=False)
        self.assertFalse(self.controls.exists())
        write(self.root / "manifest.webmanifest", json.dumps({"start_url": "/", "scope": "/", "icons": []}))
        self.invoke(ok=False)


if __name__ == "__main__":
    unittest.main()

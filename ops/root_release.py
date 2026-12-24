"""Generate or verify an offline H5 inventory. No network, production discovery or installation."""
import argparse
import hashlib
import json
import re
from html.parser import HTMLParser
from pathlib import Path

OPS = Path(__file__).resolve().parent
LEGACY = "/h5/srvfapp/"
ROUTES = {"root": "/", "rollback": LEGACY}
ASSET = re.compile(r"assets/[a-zA-Z0-9._-]+-[a-zA-Z0-9_-]{8,12}\.(js|css)")
PUBLIC_FILE = re.compile(
    r"(?:index\.html|manifest\.webmanifest|sw\.js|workbox-[a-f0-9]+\.js|"
    r"(?:favicon|logo)\.svg|apple-touch-icon\.png|icons/[\w.-]+\.png|static/vditor-[\d.]+/"
    r"(?:[\w.-]+/)*(?:LICENSE|[\w.-]+\.(?:js|css|svg|ttf|woff2?|png|gif|jpg)))"
)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    require(path.is_file() and not path.is_symlink(), "文件不存在或是符号链接")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(folder, *, history=False):
    require(folder.is_dir() and not folder.is_symlink(), "需要独立的实际静态目录")
    result = {}
    for f in sorted(folder.rglob("*")):
        require(not f.is_symlink(), "静态目录不能包含符号链接")
        if f.is_dir():
            continue
        name = f.relative_to(folder).as_posix()
        require(not any(p.startswith(".") for p in f.relative_to(folder).parts), "意外的隐藏文件")
        require(ASSET.fullmatch(name) or (not history and PUBLIC_FILE.fullmatch(name)),
                "存在未批准的静态路径")
        result[name] = digest(f)
    return result


class Entry(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []
        self.scripts = []

    def handle_starttag(self, tag, attrs):
        require(tag != "base", "入口不能修改 URL 基准")
        for key, value in attrs:
            if key in {"href", "src"}:
                require(value, "入口引用为空")
                self.urls.append(value)
                if key == "src" and tag == "script":
                    self.scripts.append(value)


def verify_worker(sw, base, files):
    # 与锁定的 generateSW 格式配套。升级 Workbox 需重新核对生成规则。
    bundles = re.findall(r'define\(\["\./(workbox-[a-f0-9]+)"\]', sw)
    require(len(bundles) == 1 and bundles[0] + ".js" in files, "Workbox 引用不匹配")
    required = {key for key in files if not key.startswith("static/")} - {"sw.js", bundles[0] + ".js"}
    urls = set(re.findall(r'url:"([^"]+)"', sw))
    require(urls == required and "index.html" in urls, "预缓存与应用外壳不一致")
    require(re.findall(r'createHandlerBoundToURL\("([^"]+)"\)', sw) == [base + "index.html"],
            "SW 导航入口与作用域不符")
    deny = r"denylist:[/^\/api\//]"
    allow = r"allowlist:[/^\/(?:index\.html)?(?:\?.*)?$/],"
    policy = "{" + (allow if base == "/" else "") + deny + "}"
    require(sw.count(".NavigationRoute(") == 1 and
            'createHandlerBoundToURL("' + base + 'index.html"),' + policy in sw,
            "SW 离线导航范围不符")
    if base == "/":
        require("cleanupOutdatedCaches(" not in sw, "根 SW 不得清理其他作用域的缓存")


def application(folder, base):
    files = inventory(folder)
    require({"index.html", "manifest.webmanifest", "sw.js"} <= files.keys(), "缺少入口文件")
    manifest = json.loads((folder / "manifest.webmanifest").read_bytes())
    require(manifest["start_url"] == manifest["scope"] == base, "清单启动地址或作用域不符")
    require(manifest.get("id", base) == LEGACY, "安装身份变化")
    entry = Entry()
    entry.feed((folder / "index.html").read_text(encoding="utf-8"))
    entry.close()
    require(any(p.startswith(base + "assets/") and p.endswith(".js") for p in entry.scripts), "缺少主脚本")
    for url in entry.urls + [icon["src"] for icon in manifest["icons"]]:
        require(url.startswith(base) and url[len(base):] in files, "入口引用越界或缺失")
    sw = (folder / "sw.js").read_text(encoding="utf-8")
    verify_worker(sw, base, files)
    return files


def controls_bundle():
    """回退桥直接回原目录，避免仍在线的根 SW 接管登录回跳。"""
    files = {}
    for name in ("root-entry.nginx.conf", "rollback-entry.nginx.conf", "h5-static.nginx.conf",
                 "wecom-callback.nginx.conf", "wecom-callback.html", "retire-scope.js"):
        source = OPS / name
        require(source.is_file() and not source.is_symlink(), "缺少网关模板")
        files[name] = source.read_bytes()
        if name.startswith("wecom-callback."):
            target = b"/#/wecom-return?"
            require(files[name].count(target) == 1, "回调目标不唯一")
            files["rollback-" + name] = files[name].replace(target, LEGACY.encode() + target[1:])
    return files


def verify_controls(folder):
    expected = controls_bundle()
    require(folder.is_dir() and not folder.is_symlink(), "网关目录无效")
    require({p.name for p in folder.iterdir()} == expected.keys(), "网关配套件不完整")
    checksums = {}
    for name, content in expected.items():
        checksums[name] = digest(folder / name)
        require(checksums[name] == hashlib.sha256(content).hexdigest(), "网关配套件不一致")
    return checksums


def describe(args):
    folders = [args.root, args.old, args.history, args.controls]
    for i, a in enumerate(folders):
        for j, b in enumerate(folders):
            if i != j:
                require(not a.resolve().is_relative_to(b.resolve()), "新、旧、历史目录不得嵌套")
    current = application(args.root, "/")
    previous = application(args.old, LEGACY)
    historical = inventory(args.history, history=True)
    require(historical and not previous.keys() & historical.keys(), "历史资产缺失或覆盖旧版")
    require(not args.manifest.resolve().is_relative_to(args.controls.resolve()), "清单不能写入网关目录")
    if not args.mode:
        args.controls.mkdir()
        for name, content in controls_bundle().items():
            with (args.controls / name).open("xb") as out:
                out.write(content)
    return {
        "static": {"/srv/app-root": current, "/srv/h5/srvfapp": previous,
                   "/srv/previous/h5/srvfapp": historical},
        "controls": verify_controls(args.controls),
        "oldBridge": digest(args.old_bridge),
        "oldCallbackConfig": digest(args.old_callback_config),
        "modes": {name: {
            "entry": base, "landing": args.origin + base + "#/attendance/scan",
            "activeWorker": base + "sw.js", "retireWorker": (LEGACY if base == "/" else "/") + "sw.js",
            "static": "h5-static.nginx.conf",
            "gateway": name + "-entry.nginx.conf",
            "bridge": ("rollback-" if name == "rollback" else "") + "wecom-callback.html",
            "callback": ("rollback-" if name == "rollback" else "") + "wecom-callback.nginx.conf",
        } for name, base in ROUTES.items()},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["root", "old", "history", "old-bridge", "old-callback-config", "manifest", "controls"]:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--mode", choices=ROUTES)
    parser.add_argument("--landing")
    parser.add_argument("--sha256")
    selected = ("static", "gateway", "callback", "bridge")
    for key in selected:
        parser.add_argument("--active-" + key, type=Path)
    args = parser.parse_args()
    require(re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]+)?", args.origin), "必须提供 HTTPS 来源")
    active = {key: getattr(args, "active_" + key) for key in selected}
    if args.mode:
        data = describe(args)
        require(args.sha256 and digest(args.manifest) == args.sha256, "清单摘要不符")
        require(json.loads(args.manifest.read_bytes()) == data, "静态文件或网关配套件变化")
        require(args.landing == data["modes"][args.mode]["landing"], "扫码落地地址与切换方向不符")
        for key, path in active.items():
            expected = data["controls"][data["modes"][args.mode][key]]
            require(path and digest(path) == expected, "入口或回调与切换方向不符")
        print("verified", args.mode)
    else:
        require(not args.sha256 and not args.landing and not any(active.values()), "验收时请指定切换方向")
        for folder in (args.root, args.old, args.history):
            require(not args.manifest.resolve().is_relative_to(folder.resolve()), "清单不能写在站点内")
        require(not args.manifest.exists(), "不得覆盖既有清单")
        data = describe(args)
        with args.manifest.open("x", encoding="utf-8") as out:
            json.dump(data, out, indent=2, sort_keys=True)
            out.write("\n")
        print(digest(args.manifest))


if __name__ == "__main__":
    main()

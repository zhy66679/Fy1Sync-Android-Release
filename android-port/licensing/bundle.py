#!/usr/bin/env python3
"""Stage or verify audited notice bytes offline. Not a release authorization."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import stat
import sys
import tarfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PREFIX = "assets/licenses/android/"
MANIFEST_SHA256 = "aa4e47e0a7310cf0dd16c5d2a9370fcd3e3c839d4e7a50bf05526c4184760cfa"


def check(ok, why):
    if not ok:
        raise ValueError(why)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def tree(folder):
    check(folder.is_dir() and not folder.is_symlink(), f"不是普通目录：{folder}")
    found = {}
    for item in sorted(folder.rglob("*")):
        check(not item.is_symlink(), f"不允许符号链接：{item}")
        if not item.is_dir():
            check(item.is_file(), f"不是普通文件：{item}")
            found[item.relative_to(folder).as_posix()] = item.read_bytes()
    return found


def compare(actual, expected):
    missing = sorted(expected.keys() - actual.keys())
    extra = sorted(actual.keys() - expected.keys())
    check(not missing and not extra, f"缺少 {len(missing)} 项 {missing[:3]}，多出 {len(extra)} 项 {extra[:3]}")
    for name, data in expected.items():
        check(actual[name] == data, f"内容不一致：{name}")


def check_archives(folder, meta, files):
    # No extraction to disk. Read only entries selected by the pinned manifest.
    for key, archive in meta["archives"].items():
        path = folder / archive["name"]
        check(digest(path.read_bytes()) == archive["sha256"], f"来源归档哈希不符：{path}")
        with zipfile.ZipFile(path) as z:
            for name, record in meta["files"].items():
                if record["archive"] != key:
                    continue
                member, _, inner = record["member"].partition("!")
                data = z.read(member)
                if inner:
                    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as t:
                        check(t.getmember(inner).isfile(), f"来源文件类型异常：{inner}")
                        with t.extractfile(inner) as f:
                            data = f.read()
                check(data == files[name], f"原文与归档不符：{member}")


def check_python_sources(folder, meta, files):
    seen = {}
    for name, record in meta["files"].items():
        archive = record.get("sourceArchive")
        if archive is None:
            continue
        path = folder / archive["name"]
        if path not in seen:
            seen[path] = digest(path.read_bytes())
        check(seen[path] == archive["sha256"], f"Python 来源归档哈希不符：{path}")
        if path.suffix == ".zip":
            with zipfile.ZipFile(path) as z:
                data = z.read(record["member"])
        else:
            with tarfile.open(path, "r:*") as t:
                member = t.getmember(record["member"])
                check(member.isfile(), f"许可文件类型异常：{member.name}")
                with t.extractfile(member) as f:
                    data = f.read()
        if "sourceLines" in record:
            first, last = record["sourceLines"]
            check(1 <= first <= last, f"许可原文摘录范围异常：{name}")
            data = b"".join(data.splitlines(keepends=True)[first - 1:last])
        check(data == files[name], f"新版 Python 许可原文与来源不符：{name}")


def load_bundle(archives=None, python_sources=None):
    raw = (HERE / "manifest.json").read_bytes()
    check(digest(raw) == MANIFEST_SHA256, "清单校验失败，请复核归档来源、换行及清单变更")
    meta = json.loads(raw)
    lock = json.loads((ROOT / "package-lock.json").read_bytes())["packages"]
    for name, expected in meta["npm"].items():
        dep = lock.get("node_modules/" + name, {})
        check(all(dep.get(k) == v for k, v in expected.items()), f"需复查 npm 许可：{name}")
    cargo = (ROOT / "Cargo.lock").read_bytes().replace(b"\r\n", b"\n")
    check(digest(cargo) == meta["cargoLockSha256"], "Cargo.lock 已变更，需重新核对候选许可")
    files = tree(HERE / "notices")
    check(files.keys() == meta["files"].keys(), "许可目录文件列表与清单不符")
    for name, record in meta["files"].items():
        data = files[name]
        check(len(data) == record["bytes"] and digest(data) == record["sha256"],
              f"原文校验失败：{name}")
    if archives is not None:
        check_archives(archives, meta, files)
    if python_sources is not None:
        check_python_sources(python_sources, meta, files)
    files["manifest.json"] = raw
    return files


def stage(folder, files):
    # Never overwrite a nonempty directory (including stale or unrelated assets).
    folder.mkdir(parents=True, exist_ok=True)
    check(not folder.is_symlink() and not any(folder.iterdir()), f"输出目录必须为空且不能是符号链接：{folder}")
    for name, data in files.items():
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as f:
            f.write(data)
    compare(tree(folder), files)


def check_apk(path, files):
    expected = {PREFIX + name: data for name, data in files.items()}
    expected["assets/FY1SYNC-LICENSE.txt"] = (ROOT / "LICENSE").read_bytes()
    expected["assets/FY1SYNC-UPSTREAM-NOTICES.md"] = (ROOT / "packaging/THIRD-PARTY-NOTICES.md").read_bytes()
    for family in ("barlow-semi-condensed", "dinish", "inter", "noto-sans-sc", "smiley-sans"):
        expected[f"assets/licenses/fonts/{family}/OFL.txt"] = files[f"fonts/{family}-OFL.txt"]
    actual = {}
    with zipfile.ZipFile(path) as z:
        for item in z.infolist():
            name = item.filename
            if item.is_dir() or not (name.startswith(PREFIX) or name in expected):
                continue
            check(name in expected, f"APK 中有未列出的许可：{name}")
            check(name not in actual, f"APK 中有重复许可路径：{name}")
            check(not stat.S_ISLNK(item.external_attr >> 16) and item.file_size == len(expected[name]),
                  f"APK 许可类型或长度不符：{name}")
            actual[name] = z.read(item)
    compare(actual, expected)


def main():
    parser = argparse.ArgumentParser(description="离线校验 Android 许可文档，不检查签名、二进制对应源码或发布授权。")
    commands = parser.add_subparsers(dest="action", required=True)
    write = commands.add_parser("stage", help="将许可与清单复制到空目录")
    write.add_argument("--output", type=Path, required=True)
    verify = commands.add_parser("verify", help="检查原文，可同时检查来源归档、暂存目录或 APK")
    verify.add_argument("--archives", type=Path, help="保存 manifest.json 的 archives 字段所列原始 ZIP 的目录")
    verify.add_argument("--python-sources", type=Path, help="可选：校验新版 CPython 与依赖的原始下载包")
    verify.add_argument("--staged", type=Path, help="构建时的 assets/licenses/android 目录")
    verify.add_argument("--apk", type=Path, help="最终 APK 或打包后的资源 APK")
    args = parser.parse_args()
    files = load_bundle(getattr(args, "archives", None), getattr(args, "python_sources", None))
    if args.action == "stage":
        stage(args.output, files)
    else:
        if args.staged is not None:
            compare(tree(args.staged), files)
        if args.apk is not None:
            check_apk(args.apk, files)
    checked = [k for k, v in vars(args).items() if v is not None and k != "action"]
    print(f"许可原文完整性检查通过（{len(files)-1} 份及清单，{', '.join(checked) or '本地'}）。不代表满足发布条件。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, tarfile.TarError) as exc:
        sys.exit(f"许可检查失败：{exc}")

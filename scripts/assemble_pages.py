#!/usr/bin/env python3
"""Build the GitHub Pages tree: stable root, /dev/, and one folder per semver tag."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

TAG_RE = re.compile(r"^v(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$")
LABEL_RE = re.compile(r"[0-9A-Za-z.@+-]+")
APP_ID_RE = re.compile(r"[A-Za-z0-9-]+")


def parse_tag(tag):
    match = TAG_RE.fullmatch(tag)
    if not match:
        return None
    major, minor, patch = int(match.group(1)), int(match.group(2)), int(match.group(3))
    return (major, minor, patch, match.group(4) or "")


def is_stable(tag):
    parsed = parse_tag(tag)
    return parsed is not None and parsed[3] == ""


def latest_stable(tags):
    stable = [tag for tag in tags if is_stable(tag)]
    if not stable:
        return None
    return max(stable, key=lambda tag: parse_tag(tag)[:3])


def git(args, repo):
    result = subprocess.run(
        ["git", *args],
        cwd=repo,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout


def ref_exists(repo, ref):
    result = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", ref],
        cwd=repo,
        capture_output=True,
        text=True,
    )
    return result.returncode == 0


def is_ancestor(repo, ref, tip):
    result = subprocess.run(
        ["git", "merge-base", "--is-ancestor", ref, tip],
        cwd=repo,
    )
    if result.returncode in (0, 1):
        return result.returncode == 0
    sys.exit(f"git merge-base failed for {ref}")


def list_version_tags(repo):
    lines = git(["tag", "--list"], repo).splitlines()
    return [line.strip() for line in lines if parse_tag(line.strip())]


def extract_docs(repo, ref, dest):
    dest.mkdir(parents=True, exist_ok=True)
    archive = subprocess.Popen(
        ["git", "archive", ref, "docs"],
        cwd=repo,
        stdout=subprocess.PIPE,
    )
    assert archive.stdout is not None
    try:
        subprocess.run(
            ["tar", "-x", "-C", str(dest), "--strip-components=1"],
            stdin=archive.stdout,
            check=True,
        )
    finally:
        archive.stdout.close()
        code = archive.wait()
    if code != 0:
        sys.exit(f"git archive {ref} docs failed")


def write_text(path, text):
    path.write_text(text, encoding="utf-8", newline="\n")


def stamp(root, label, cache, cache_prefix, app_id):
    if not LABEL_RE.fullmatch(label) or not LABEL_RE.fullmatch(cache) or not LABEL_RE.fullmatch(cache_prefix):
        sys.exit(f"refusing stamp label {label!r}")
    html_path = root / "index.html"
    html, count = re.subn(
        r'(<span class="app-version">)[^<]*(</span>)',
        rf"\g<1>{label}\g<2>",
        html_path.read_text(encoding="utf-8"),
        count=1,
    )
    if count != 1:
        sys.exit(f"version label not found in {html_path}")
    write_text(html_path, html)

    sw_path = root / "sw.js"
    sw = sw_path.read_text(encoding="utf-8")
    sw, count = re.subn(r'const CACHE = "[^"]*"', f'const CACHE = "{cache}"', sw, count=1)
    if count != 1:
        sys.exit(f"cache name not found in {sw_path}")
    sw, count = re.subn(
        r'const CACHE_PREFIX = "[^"]*"',
        f'const CACHE_PREFIX = "{cache_prefix}"',
        sw,
        count=1,
    )
    if count != 1:
        sys.exit(f"cache prefix not found in {sw_path}")
    write_text(sw_path, sw)

    if app_id is None:
        return
    if not APP_ID_RE.fullmatch(app_id):
        sys.exit(f"refusing APP_ID {app_id!r}")
    channel_path = root / "js" / "channel.js"
    channel, count = re.subn(
        r'export const APP_ID = "[^"]*"',
        f'export const APP_ID = "{app_id}"',
        channel_path.read_text(encoding="utf-8"),
        count=1,
    )
    if count != 1:
        sys.exit(f"APP_ID not found in {channel_path}")
    write_text(channel_path, channel)


def ensure_worker(repo, dest):
    # Tags cut before the prefix-scoped worker have no CACHE_PREFIX.
    # Their activate handler deletes every other cache on this origin.
    sw_path = dest / "sw.js"
    if re.search(r'const CACHE_PREFIX = "', sw_path.read_text(encoding="utf-8")):
        return
    shutil.copy2(repo / "docs" / "sw.js", sw_path)
    channel_dir = dest / "js"
    channel_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(repo / "docs" / "js" / "channel.js", channel_dir / "channel.js")


def publish_copy(repo, ref, dest, label, cache, cache_prefix, app_id):
    if dest.exists():
        shutil.rmtree(dest)
    extract_docs(repo, ref, dest)
    ensure_worker(repo, dest)
    stamp(dest, label, cache, cache_prefix, app_id)


def copy_children(src, dest):
    dest.mkdir(parents=True, exist_ok=True)
    for child in src.iterdir():
        target = dest / child.name
        if child.is_dir():
            shutil.copytree(child, target)
        else:
            shutil.copy2(child, target)


def refuse_stable_tag_off_main(repo):
    if os.environ.get("GITHUB_REF_TYPE") != "tag":
        return
    tag = os.environ.get("GITHUB_REF_NAME", "")
    if not is_stable(tag):
        return
    if not ref_exists(repo, "origin/main"):
        sys.exit("origin/main is missing")
    if not is_ancestor(repo, tag, "origin/main"):
        sys.exit(f"{tag} is not contained in main")


def assemble(repo, output):
    repo = repo.resolve()
    if not ref_exists(repo, "origin/main"):
        sys.exit("origin/main is missing")
    refuse_stable_tag_off_main(repo)

    tags = list_version_tags(repo)
    on_main = [tag for tag in tags if is_stable(tag) and is_ancestor(repo, tag, "origin/main")]
    latest = latest_stable(on_main)
    if latest is None:
        sys.exit("no stable tag on main")

    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)

    # ponytail: keep every semver tag. docs/ is tiny. Cap the list if publish time gets annoying.
    published = []
    for tag in sorted(tags, key=parse_tag):
        if is_stable(tag) and tag not in on_main:
            continue
        publish_copy(
            repo,
            tag,
            output / tag,
            tag,
            f"foodlog-{tag}",
            f"foodlog-{tag}-",
            None,
        )
        published.append(tag)

    with tempfile.TemporaryDirectory() as tmp:
        root_src = Path(tmp) / "root"
        publish_copy(
            repo,
            latest,
            root_src,
            latest,
            f"foodlog-root-{latest}",
            "foodlog-root-",
            None,
        )
        copy_children(root_src, output)

    dev_sha = None
    if ref_exists(repo, "origin/dev"):
        dev_sha = git(["rev-parse", "--short=7", "origin/dev"], repo).strip()
        publish_copy(
            repo,
            "origin/dev",
            output / "dev",
            f"dev@{dev_sha}",
            f"foodlog-dev-{dev_sha}",
            "foodlog-dev-",
            "foodlog-dev",
        )

    versions = {"stable": latest, "dev": dev_sha, "versions": published}
    write_text(output / "versions.json", json.dumps(versions, indent=2) + "\n")
    print(json.dumps(versions))


def self_check():
    tags = ["v1.9.0", "v1.10.0", "v1.2.3-rc.1", "v2.0.0-rc.1", "v1.2.3", "nope"]
    assert is_stable("v1.2.3")
    assert not is_stable("v1.2.3-rc.1")
    assert not is_stable("nope")
    assert latest_stable(tags) == "v1.10.0"
    ordered = sorted((tag for tag in tags if is_stable(tag)), key=lambda tag: parse_tag(tag)[:3])
    assert ordered == ["v1.2.3", "v1.9.0", "v1.10.0"], ordered

    docs = Path(__file__).resolve().parents[1] / "docs"
    with tempfile.TemporaryDirectory() as tmp:
        dest = Path(tmp) / "copy"
        shutil.copytree(docs, dest)
        stamp(dest, "v1.2.3", "foodlog-root-v1.2.3", "foodlog-root-", None)
        assert ">v1.2.3</span>" in (dest / "index.html").read_text(encoding="utf-8")
        sw = (dest / "sw.js").read_text(encoding="utf-8")
        assert 'const CACHE = "foodlog-root-v1.2.3"' in sw
        assert 'const CACHE_PREFIX = "foodlog-root-"' in sw
        assert 'export const APP_ID = "foodlog"' in (dest / "js" / "channel.js").read_text(encoding="utf-8")
        stamp(dest, "dev@abc1234", "foodlog-dev-abc1234", "foodlog-dev-", "foodlog-dev")
        assert ">dev@abc1234</span>" in (dest / "index.html").read_text(encoding="utf-8")
        assert 'export const APP_ID = "foodlog-dev"' in (dest / "js" / "channel.js").read_text(encoding="utf-8")

    repo = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory() as tmp:
        dest = Path(tmp) / "old"
        shutil.copytree(docs, dest)
        sw_path = dest / "sw.js"
        stripped = re.sub(
            r'const CACHE_PREFIX = "[^"]*";\r?\n',
            "",
            sw_path.read_text(encoding="utf-8"),
            count=1,
        )
        sw_path.write_text(stripped, encoding="utf-8", newline="\n")
        assert "const CACHE_PREFIX" not in sw_path.read_text(encoding="utf-8")
        ensure_worker(repo, dest)
        assert "const CACHE_PREFIX" in (dest / "sw.js").read_text(encoding="utf-8")
        assert (dest / "js" / "channel.js").exists()
    print("self-check ok")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-check", action="store_true")
    parser.add_argument("--repo", default=".", type=Path)
    parser.add_argument("--output", default="site", type=Path)
    args = parser.parse_args()
    if args.self_check:
        self_check()
        return
    assemble(args.repo, args.output)


if __name__ == "__main__":
    main()

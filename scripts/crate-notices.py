"""Write the locked target-specific runtime dependency notices to standard output."""
from collections import defaultdict
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
import subprocess
import argparse
from urllib.request import urlopen

MANIFEST = Path(__file__).resolve().parents[1] / "src-tauri/Cargo.toml"
FLAGS = ["--locked", "--manifest-path", str(MANIFEST)]
REPOSITORY_FILES = {
    "alloc-stdlib": ["LICENSE"],
    "dlopen2": ["LICENSE"],
    "dlopen2_derive": ["LICENSE"],
    "lofty": ["LICENSE-APACHE", "LICENSE-MIT"],
    "lofty_attr": ["LICENSE-APACHE", "LICENSE-MIT"],
    "ogg_pager": ["LICENSE-APACHE", "LICENSE-MIT"],
}


@lru_cache
def upstream(url):
    with urlopen(url, timeout=45) as response:
        return response.read()


def notices(package, packages):
    name = package["name"]
    root = Path(package["manifest_path"]).parent
    for file in sorted(root.rglob("*")):
        relative = file.relative_to(root)
        if file.is_file() and (re.match(r"^(licen[cs]e|copying|copyright|notice|unlicense)([.-]|$)", file.name, re.I)
                               or any(part.lower() in {"licenses", "licences"} for part in relative.parts[:-1])):
            yield relative.as_posix(), file.read_bytes()
    filenames = REPOSITORY_FILES.get(name, [])
    if package["repository"] == "https://github.com/madsmtm/objc2":
        filenames = ["LICENSE.md"]
    elif package["repository"] == "https://github.com/wravery/webview2-rs":
        filenames = ["LICENSE"]
    if filenames:
        revision = json.loads((root / ".cargo_vcs_info.json").read_text())["git"]["sha1"]
        repo = package["repository"].removesuffix(".git").removeprefix("https://github.com/")
        for filename in filenames:
            url = f"https://raw.githubusercontent.com/{repo}/{revision}/{filename}"
            yield url, upstream(url)
    if name == "selectors":
        header = (root / "lib.rs").read_bytes().split(b"*/", 1)[0] + b"*/"
        assert b"mozilla.org/MPL/2.0/" in header
        yield "lib.rs source notice", header
        css = next(p for p in packages if p["name"] == "cssparser")
        mpl = Path(css["manifest_path"]).with_name("LICENSE").read_bytes()
        assert b"Mozilla Public License" in mpl and b"2.0" in mpl
        yield "MPL 2.0 (cssparser/LICENSE)", mpl


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", help="Cargo target triple")
    target = parser.parse_args().target
    packages = json.loads(subprocess.check_output(
        ["cargo", "metadata", *FLAGS, "--format-version", "1", "--filter-platform", target]
    ))["packages"]
    tree = subprocess.check_output(
        ["cargo", "tree", *FLAGS, "--target", target, "-e", "normal", "--prefix", "none", "--format", "{p}"], text=True)
    selected = {tuple(row.split()[:2]) for row in tree.splitlines()}
    texts = {}
    entries = defaultdict(list)
    for p in sorted(packages, key=lambda p: (p["name"], p["version"])):
        if not p["source"] or (p["name"], "v" + p["version"]) not in selected:
            continue
        label = f"{p['name']} {p['version']} ({p['license'] or p['license_file']})"
        for source, data in notices(p, packages):
            key = hashlib.sha256(data).hexdigest()
            texts[key] = data.decode("utf-8-sig")
            entries[label].append(f"{source} [{key}]")
        if not entries[label]:
            raise ValueError(f"Missing notice for {label}")
    print("Cargo runtime dependency graph for " + target)
    for package, sources in entries.items():
        print(package, *sources, sep="\n  ")
    for key, text in sorted(texts.items()):
        print(f"\n[{key}]\n{text}")


if __name__ == "__main__":
    main()

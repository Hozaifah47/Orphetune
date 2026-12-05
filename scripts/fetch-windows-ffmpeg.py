"""Install the checksum-pinned x64 helper and its source and distributor records."""
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1] / "src-tauri" / "binaries"
BUILD = "ffmpeg-9.1-essentials_build"
ARCHIVE = f"https://github.com/GyanD/codexffmpeg/releases/download/9.1/{BUILD}.zip"
FILES = {
    "bin/ffmpeg.exe": ("ffmpeg-x86_64-pc-windows-msvc.exe", "ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07"),
    "LICENSE": ("ffmpeg-distributor-LICENSE.txt", "8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903"),
    "README.txt": ("ffmpeg-distributor-README.txt", "693a04eb542211fceb84169b073578311c0fed751d716ff90806e0818c71e780"),
}


def matches(path, expected):
    if not path.is_file():
        return False
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest() == expected


def download(url, path, expected):
    subprocess.run(["curl", "--fail", "--location", "--retry", "2", "--max-time", "300",
                    url, "--output", str(path)], check=True)
    if not matches(path, expected):
        raise ValueError(f"Checksum mismatch for {url}")


def main():
    ROOT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        stage = Path(tmp)
        if not all(matches(ROOT / name, digest) for name, digest in FILES.values()):
            archive = stage / "release.zip"
            download(ARCHIVE, archive, "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd")
            with zipfile.ZipFile(archive) as release:
                for member, (name, digest) in FILES.items():
                    with release.open(f"{BUILD}/{member}") as source, (stage / name).open("wb") as output:
                        shutil.copyfileobj(source, output)
                    if not matches(stage / name, digest):
                        raise ValueError(f"Checksum mismatch for {member}")
            for name, _ in FILES.values():
                (stage / name).replace(ROOT / name)

        source = ROOT / "ffmpeg-source/ffmpeg-9.1.tar.xz"
        digest = "1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433"
        if not matches(source, digest):
            download("https://ffmpeg.org/releases/" + source.name, stage / source.name, digest)
            source.parent.mkdir(exist_ok=True)
            (stage / source.name).replace(source)


if __name__ == "__main__":
    main()

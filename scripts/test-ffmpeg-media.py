"""Check intro trimming, tag preservation and attached artwork with an installed FFmpeg."""
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    executable = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory() as folder:
        def run(*args):
            return subprocess.check_output([str(executable), "-v", "error", "-nostdin", *args], cwd=folder)

        run("-f", "lavfi", "-i", "sine=sample_rate=16000:duration=2", "song.wav")
        pcm = run("-i", "song.wav", "-f", "s16le", "-")
        run("-ss", "1", "-i", "song.wav", "trim.wav")
        trimmed = run("-i", "trim.wav", "-f", "s16le", "-")
        assert len(pcm) == 64000 and trimmed == pcm[32000:], "Unexpected trimmed audio"
        run("-f", "lavfi", "-i", "color=red:size=32x32", "-frames:v", "1", "cover.png")
        run("-i", "trim.wav", "-i", "cover.png", "-map", "0:a", "-map", "1:v",
            "-c:a", "libmp3lame", "-c:v", "copy", "-disposition:v:0", "attached_pic",
            "-metadata", "title=Orphetune fixture", "tagged.mp3")
        tags = run("-i", "tagged.mp3", "-f", "ffmetadata", "-")
        assert b"title=Orphetune fixture" in tags
        for file in ("cover.png", "tagged.mp3"):
            pixels = run("-i", file, "-map", "0:v:0", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
            if file == "cover.png":
                expected = pixels
            else:
                assert len(pixels) == 32 * 32 * 3 and pixels == expected
        for extension in ("mp3", "m4a", "flac"):
            audio = "opening." + extension
            run("-f", "lavfi", "-i", "sine=duration=9", audio)
            opening = run("-protocol_whitelist", "file", "-format_whitelist",
                          "mp3,mov,mp4,m4a,3gp,3g2,mj2,ogg,flac,matroska,webm,wav,aac",
                          "-i", audio, "-map", "0:a:0", "-t", "8", "-ac", "1", "-ar", "8000",
                          "-f", "s16le", "pipe:1")
            assert len(opening) == 128000 and any(opening), extension
        assert run("-i", "tagged.mp3", "-map", "0:a", "-f", "s16le", "-")


if __name__ == "__main__":
    main()

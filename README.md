# Orphetune

Orphetune is a local-first desktop music player built with Tauri, React and Rust. It keeps your library and playlists in SQLite and offers online discovery, downloads, an equalizer and interactive lyrics.

## Run on Ubuntu

If Orphetune is already installed, open **Orphetune** from the applications menu. On first launch, select **Home → Choose music folder**, choose your music directory and select a track to play it.

To build an installable package from this checkout on Ubuntu 24.04 amd64, use Node.js 22 with npm, a current stable Rust toolchain and the native build dependencies below. Run these commands from the repository root.

```bash
sudo apt update
sudo apt install build-essential pkg-config curl libssl-dev libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev libasound2-dev ffmpeg
npm ci
bash scripts/fetch-sidecars
npm run tauri build -- --bundles deb
sudo apt install ./src-tauri/target/release/bundle/deb/Orphetune_0.1.0_amd64.deb
```

The Debian package installs an applications-menu entry. You can also launch it from a terminal with `/usr/bin/orphetune`. For a development window with live frontend updates, run `npm run tauri dev` after fetching the helpers.

## Search, downloads and lyrics

Press **Ctrl+F** to focus the header search. Typing searches your local library offline. Press **Enter** for the full results view, then choose **Search online** to discover tracks through yt-dlp.

Choose **Download** on a result you have permission to save. Select a music folder if prompted. The result shows transfer progress when the provider reports it, followed by processing and the saved path. Choose **Open Downloads** to see the track in the persistent Downloads playlist.

For downloads with a video ID in the filename, Orphetune checks saved intro markers first. On files at least eight seconds long, it can recognize two recurring spoken promos offline. FFmpeg reads the opening eight seconds and compares the loudness pattern and quiet ending. A match changes the playback start without editing the file. If there is no match and online access is enabled, Orphetune sends the video ID to SponsorBlock. The player waits up to two seconds for reported leading segments and checks them against the track duration. A missing report or unavailable service can leave an ad in the audio. Use **Skip intro to here** at the end of an unreported intro to save a start point for that file.

During playback, open **Lyrics** and select a timed line to play from that point. When a recording includes an intro, Orphetune prefers timestamps for the complete file. If the matching edition starts after the intro, the player shifts its line and word timestamps by the skipped duration. Local lyric files and edits keep their own timing. **Estimated timing** identifies approximate alignment. For supported scripts, **Romanized** displays the original words in Latin letters.

## Listening history

Open **Recently played → Listening statistics** for local listening time, play counts, daily totals and top songs, artists, albums and genres. Choose a period or enter custom dates, then use **Save recap** to export a text report. **Refresh** reads the latest saved totals. The report uses the local date a session began and tracks in the active library. First recorded plays count songs with no earlier qualifying session.

A play counts after 30 seconds or half the song after its intro, whichever comes first. Pauses and seeks add no time. Recently played still lists short starts. Earlier versions saved only the order of songs, so those entries stay in the list without adding to statistics. Streaming directly from a server is excluded.

Turn off **Settings → Record plays on this device** to stop collecting history. **Clear history** in Listening statistics removes recent tracks and session records after confirmation. Existing backup files and exported reports are separate copies.

## Manage your library

In **Home → Songs**, select one or more tracks and choose **Edit metadata**. You can change the title, artist, album, genre, disc and track numbers, or artwork. Batch edits apply only the fields you fill in. **Use original tags** restores the scanned values. Edits live in Orphetune’s catalog and can be included in a library backup.

Open **Settings → Music library → Add folder** to include another music folder. **Rescan library** checks every selected folder. The first folder is the download destination until you choose **Use for downloads** beside another folder. Removing a folder asks for confirmation and restarts the player. Its files and saved playlist entries are kept.

## Updating the Pinned yt-dlp & ffmpeg Sidecars

Orphetune uses `yt-dlp` and `ffmpeg` for online discovery and download processing. On macOS and Windows the prepared helpers use these filenames:
```
src-tauri/binaries/yt-dlp-<target-triple>[.exe]
src-tauri/binaries/ffmpeg-<target-triple>[.exe]
```

### Install or update

Run `bash scripts/fetch-sidecars` in the repository root. The script verifies yt-dlp against the platform-specific SHA-256 digest from its pinned release and atomically replaces stale copies. Maintainers updating the pin must update the release tag, the four executable digests and the source archive digest together. On Linux the package installs its pinned provider as `orphetune-yt-dlp` and uses `/usr/bin/ffmpeg` from the distribution. On macOS the script fetches checksum-pinned FFmpeg and LAME source archives and builds the helper with static codec libraries. It checks the linked libraries and tests MP3 and M4A encoding and decoding before caching the executable. The macOS bundle includes both source archives and the build script under `Contents/Resources/notices/ffmpeg`. Build with Xcode Command Line Tools installed. Windows builds use an MSYS2 UCRT64 shell with GCC, NASM, pkgconf, make, Perl and the archive tools listed in the [desktop package workflow](.github/workflows/desktop-packages.yml). The Windows package includes the pinned FFmpeg, LAME and zlib source archives and the build script under `notices/ffmpeg`. A distributable FFmpeg build and its licensing notices require separate verification on each target.

Each desktop package includes the checksum-verified upstream source archive at `notices/yt-dlp/yt-dlp.tar.gz`. The bundled yt-dlp executables also include third-party components. When changing the pin, copy the new tag’s `LICENSE` and `THIRD_PARTY_LICENSES.txt` into `docs/notices/yt-dlp/` and verify the notices against the selected binaries. Refresh `PYTHON-SOURCES.txt` in the same directory using the new release revision’s Python requirement files and `uv.lock`. Verify each listed source archive against both the requirement hash and the lockfile size and digest. Upstream describes the combined executable as GPLv3+. [yt-dlp 2026.11.23 licensing](https://github.com/yt-dlp/yt-dlp/blob/2026.11.23/README.md#licensing)

## Development checks

After installing dependencies and fetching the media helpers, run:

```bash
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

The frontend build includes TypeScript checking. The native suite skips the live lyrics lookup by default. To include it, add `-- --include-ignored` to the Cargo command.

## License

Orphetune’s own code is available under the [MIT License](LICENSE). The application packages include this license and separate notices for third-party components. The project license does not grant rights to music, artwork or lyrics in your library.

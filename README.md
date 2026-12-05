# Orphetune

A local-first desktop music player built with Tauri v2, React 18, Vite, and Rust. Features a Cyberpunk Terminal HUD design system, Web Audio API engine with a 3-band geometric equalizer, SQLite metadata caching, in-app music discovery, and synced terminal lyrics.

---

## Updating the Pinned yt-dlp & ffmpeg Sidecars

Orphetune uses `yt-dlp` and `ffmpeg` as external sidecars for in-app web music discovery and direct local MP3 downloading. Sidecar binaries are named according to Tauri's target-triple convention:
```
src-tauri/binaries/yt-dlp-<target-triple>[.exe]
src-tauri/binaries/ffmpeg-<target-triple>[.exe]
```

### Install or update

Run `bash scripts/fetch-sidecars` in the repository root. The script verifies yt-dlp against the platform-specific SHA-256 digest from its pinned release and atomically replaces stale copies. Maintainers updating the pin must update the release tag and all four asset digests together. On Linux the package installs its pinned provider as `orphetune-yt-dlp` and uses `/usr/bin/ffmpeg` from the distribution. On macOS the script fetches checksum-pinned FFmpeg and LAME source archives and builds the helper with static codec libraries. It checks the linked libraries and tests MP3 and M4A encoding and decoding before caching the executable. The macOS bundle includes both source archives and the build script under `Contents/Resources/notices/ffmpeg`. Build with Xcode Command Line Tools installed. On Windows, the build requires Python 3 and fetches the checksum-pinned Gyan FFmpeg 9.1 essentials executable. Its distributor license, build configuration and FFmpeg core source archive ship under `notices/ffmpeg`. The distributor identifies core revision `74e4393595cf2b5857f0da925c4e0dd74ea306e5`. A distributable FFmpeg build and its licensing notices require separate verification on each target.

The bundled yt-dlp executables include third-party components. When changing the pin, copy the new tag’s `LICENSE` and `THIRD_PARTY_LICENSES.txt` into `docs/notices/yt-dlp/` and verify the notices against the selected binaries. Upstream describes the combined executable as GPLv3+. [yt-dlp 2026.11.23 licensing](https://github.com/yt-dlp/yt-dlp/blob/2026.11.23/README.md#licensing)

### Manual Update

You can also manually place binaries in `src-tauri/binaries/`:
- **Linux (x86_64)**: `orphetune-yt-dlp-x86_64-unknown-linux-gnu`
- **Linux (aarch64)**: `orphetune-yt-dlp-aarch64-unknown-linux-gnu`
- **macOS (Apple Silicon)**: `yt-dlp-aarch64-apple-darwin`, `ffmpeg-aarch64-apple-darwin`
- **macOS (Intel)**: `yt-dlp-x86_64-apple-darwin`, `ffmpeg-x86_64-apple-darwin`
- **Windows (x64)**: `yt-dlp-x86_64-pc-windows-msvc.exe`, `ffmpeg-x86_64-pc-windows-msvc.exe`

Ensure the binary has executable permissions (`chmod +x`).

Sidecar binaries are ignored in version control (`.gitignore` covers `src-tauri/binaries/*`).

---

## Development

```bash
# Install frontend dependencies
npm ci

# Fetch sidecar binaries for host architecture
bash scripts/fetch-sidecars

# Run in development mode
npm run tauri dev

# Type check and build
npx tsc --noEmit
npm run build
cd src-tauri && cargo check
```


## Downloading music

In **Home → Songs**, select one or more tracks and choose **Edit metadata**. You can change the title, artist, album, genre, disc and track numbers, or artwork. Batch edits apply only the fields you fill in. **Use original tags** restores the scanned values. Edits live in Orphetune’s catalog and can be included in a library backup.

Open **Settings → Music library → Add folder** to include another music folder. **Rescan library** checks every selected folder. The first folder is the download destination until you choose **Use for downloads** beside another folder. Removing a folder asks for confirmation and restarts the player. Its files and saved playlist entries are kept.

In Search, enter a title, choose Search Web, and select Download on a result you have permission to save. Choose a music library folder when prompted. The row reports transfer progress and MP3 processing, then shows the file path and an Open Downloads button. The Downloads playlist is also available from Playlists after restarting. A failed transfer shows its error on the result and can be retried.

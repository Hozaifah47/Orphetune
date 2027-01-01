# Development roadmap

| Phase | Scope and dependency | Status |
|---|---|---|
| 0 | Audit, build and dependency baseline | Current Ubuntu audit in STATUS.md |
| 1 | Desktop foundation, navigation, HUD and diagnostics | Ubuntu foundation checkpoint verified |
| 2 | Library, metadata, artwork, basic playlists and persistence | Ubuntu local library checkpoint verified. Measurements in PERFORMANCE.md |
| 3 | Playback, queue, EQ and media controls over the library | Ubuntu core playback and queue checkpoint verified. See AUDIO_ENGINE.md |
| 4 | Discovery, download, cancellation and import | Ubuntu checkpoint verified, including conversion cancellation, retry and persistence |
| 5 | Interactive lyrics and cache | Ubuntu baseline verified with live retrieval, seek from pause and offline restart. Estimated vocal alignment remains approximate |
| 6 | Home, artists, favorites and richer library navigation | Ubuntu library interface implemented. Migration and per-track results verified in the local build |
| 7 | Format selection, acquisition quality and recovery | Ubuntu checkpoint verified with original M4A and FLAC, MP3 cancellation, live playlist acquisition and batch retry after forced exit |
| 8 | Enhanced lyric timestamps and karaoke | Ubuntu checkpoint verified for word-timed playback, offline editing, import/export and display modes |
| 9 | Advanced audio controls | Ubuntu EQ, normalization, headroom and transition measurements in AUDIO_ENGINE.md |
| 10 | Local discovery and personalization | Ubuntu offline mixes, radio and smart-playlist checkpoint. Detailed listening signals follow in phase 11 |
| 11 | Statistics and listening insights | Local session timing, rankings, date ranges, recap export and privacy controls implemented. Ubuntu restart, clearing and disabled-history checks passed. |
| 12 | Customization and portability | In progress. Settings, lyrics cache controls, M3U interchange, selective backup restore, multiple library folders, optional startup rescans, duplicate file review, catalog metadata editing, cache storage management, appearance/startup preferences, offline mode, automatic lyrics, download encoding, filename preferences and keyboard seeking verified on Ubuntu. Settings includes offline runtime diagnostics. Output routing is capability-dependent. Ubuntu system routing verified, physical-device and cross-platform acceptance pending |
| 13 | Optional connected experience | Complete on packaged Ubuntu with Navidrome 0.65.0. Verified playlist sharing, server search, downloads, direct streaming, two-way playback handoff, server jukebox control and a second account appending to a public playlist with server-granted permissions. |
| 14 | Production hardening and cross-platform packaging | Code and CI complete on `09f3cae`. MIT license packaged as `notices/Orphetune-MIT.txt`. Debian helper filename conflicts fixed and package contents verified. Clean Ubuntu 24.04 amd64 installation, FFmpeg media processing, notice checks, and keyboard/history regression passed in CI (run `53045536886`). Hosted Windows NSIS installation, local MP3 playback/pause, and relocated sandboxed macOS 15 bundle checks with Homebrew paths blocked passed in CI (run `53045536907`). Windows and macOS ship FFmpeg built from pinned sources. Signing, notarization, physical-device listening checks, and prebuilt downloader provenance sign-off remain external release steps. |

## Release scope

The local player, library, acquisition and lyrics are the baseline. Statistics and connected features use optional local history and a compatible server respectively. Previously recorded recent songs have no dates or durations and are excluded from statistics.

Stable distribution still needs platform signing, macOS notarization, physical output switching and listening checks, and completion of the bundled third-party source review. A passing package job covers only its automated checks. Experimental processing and additional synchronization targets remain optional.

Baseline phases 0–5 precede expansion. Clean installations, migration safety, dependency checks and accessibility are release requirements. Synchronization and experimental audio processing require separate decisions.

Push each completed and verified phase to main. Intermediate checkpoints use stabilize.

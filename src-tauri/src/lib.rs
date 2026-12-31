mod artwork_cache;
mod backup;
pub mod commands;
mod duplicates;
mod library_access;
#[cfg(target_os = "linux")]
mod linux_audio;
pub mod lyrics;
pub mod metadata;
mod playlist_files;
mod remote_library;
mod remote_stream;
pub mod scanner;
pub mod sidecar;

use tauri_plugin_sql::{Migration, MigrationKind};

async fn catalog_pool(app: &tauri::AppHandle) -> Result<sqlx::SqlitePool, String> {
    use tauri::Manager;
    use tauri_plugin_sql::{DbInstances, DbPool};
    let databases = app.state::<DbInstances>();
    let pools = databases.0.read().await;
    let Some(DbPool::Sqlite(pool)) = pools.get("sqlite:orphetune.db") else {
        return Err("Library database unavailable.".into());
    };
    Ok(pool.clone())
}

async fn require_online(app: &tauri::AppHandle) -> Result<(), String> {
    let pool = catalog_pool(app).await?;
    let offline: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key='offline_mode'")
            .fetch_optional(&pool)
            .await
            .map_err(|e| e.to_string())?;
    if offline.as_deref() == Some("true") {
        return Err("Offline mode is enabled. Turn it off in Settings to connect.".into());
    }
    Ok(())
}

fn get_migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "create initial tables",
            sql: r#"
            CREATE TABLE IF NOT EXISTS tracks (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                path        TEXT    NOT NULL UNIQUE,
                mtime       INTEGER NOT NULL,
                size        INTEGER NOT NULL,
                title       TEXT    NOT NULL DEFAULT 'Unknown',
                artist      TEXT    NOT NULL DEFAULT 'Unknown Artist',
                album       TEXT    NOT NULL DEFAULT 'Unknown Album',
                track_no    INTEGER,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                format      TEXT    NOT NULL DEFAULT 'mp3',
                cover_path  TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
            CREATE INDEX IF NOT EXISTS idx_tracks_album  ON tracks(album);
            CREATE INDEX IF NOT EXISTS idx_tracks_title  ON tracks(title);

            CREATE TABLE IF NOT EXISTS playlists (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                name       TEXT    NOT NULL,
                created_at INTEGER NOT NULL DEFAULT (unixepoch()),
                updated_at INTEGER NOT NULL DEFAULT (unixepoch())
            );

            CREATE TABLE IF NOT EXISTS playlist_tracks (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
                track_id    INTEGER NOT NULL REFERENCES tracks(id)    ON DELETE CASCADE,
                position    INTEGER NOT NULL,
                added_at    INTEGER NOT NULL DEFAULT (unixepoch()),
                UNIQUE(playlist_id, track_id)
            );

            CREATE TABLE IF NOT EXISTS lyrics_cache (
                track_id     INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
                synced       TEXT,
                plain        TEXT,
                instrumental INTEGER NOT NULL DEFAULT 0,
                fetched_at   INTEGER NOT NULL DEFAULT (unixepoch())
            );

            CREATE TABLE IF NOT EXISTS settings (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
        "#,
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "identify the Downloads playlist",
            sql: "ALTER TABLE playlists ADD COLUMN system_key TEXT;
              CREATE UNIQUE INDEX idx_playlists_system_key ON playlists(system_key);",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "local favorites and recent playback",
            sql: "CREATE TABLE liked_tracks(track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE);
                  CREATE TABLE recent_tracks(sequence INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER NOT NULL UNIQUE REFERENCES tracks(id) ON DELETE CASCADE);",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "store dynamic playlist conditions",
            sql: "ALTER TABLE playlists ADD COLUMN smart_rule TEXT;",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            description: "catalog metadata overrides",
            sql: r#"ALTER TABLE tracks ADD COLUMN genre TEXT;
                ALTER TABLE tracks ADD COLUMN disc_no INTEGER;
                ALTER TABLE tracks ADD COLUMN edits TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(edits) AND json_type(edits)='object');
                UPDATE tracks SET mtime=-1;
                CREATE VIEW catalog_tracks AS SELECT id,path,mtime,size,
                    coalesce(edits->>'title',title) AS title,
                    coalesce(edits->>'artist',artist) AS artist,
                    coalesce(edits->>'album',album) AS album,
                    coalesce(edits->>'genre',genre) AS genre,
                    coalesce(edits->>'track_no',track_no) AS track_no,
                    coalesce(edits->>'disc_no',disc_no) AS disc_no,
                    coalesce(edits->>'artwork',cover_path) AS cover_path,
                    duration_ms,format FROM tracks;"#,
            kind: MigrationKind::Up,
        },
        Migration {
            version: 6,
            description: "local listening sessions",
            sql: "CREATE TABLE listening_sessions(
                id TEXT PRIMARY KEY NOT NULL,
                track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
                started_ms INTEGER NOT NULL CHECK(started_ms > 0),
                listened_ms INTEGER NOT NULL CHECK(listened_ms > 0),
                completed INTEGER NOT NULL CHECK(completed IN (0,1))
            );
            CREATE INDEX idx_listening_track_time ON listening_sessions(track_id, started_ms);",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 7,
            description: "retain provider timing and recording duration for cached lyrics",
            sql: "ALTER TABLE lyrics_cache ADD COLUMN duration_ms INTEGER;
                  ALTER TABLE lyrics_cache ADD COLUMN intro_ms INTEGER NOT NULL DEFAULT 0;
                  ALTER TABLE lyrics_cache ADD COLUMN timing_offset_ms INTEGER NOT NULL DEFAULT 0;",
            kind: MigrationKind::Up,
        },
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().manage(remote_stream::StreamSession::default());
    #[cfg(target_os = "linux")]
    let builder = builder.manage(linux_audio::LinuxAudio::default());
    builder
        .manage(library_access::LibraryAccess::default())
        .manage(sidecar::DownloadManager::default())
        .setup(|app| {
            if let Err(error) = library_access::restore(app.handle()) {
                eprintln!("Library authorization could not be restored: {error}");
            }
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:orphetune.db", get_migrations())
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            library_access::choose_library,
            library_access::library_folders,
            library_access::change_library_folder,
            commands::playback_url,
            commands::scan_library,
            commands::scan_file,
            commands::fetch_cover_art,
            commands::get_ytdlp_version,
            commands::get_ffmpeg_version,
            commands::search_web_tracks,
            sidecar::source_formats,
            commands::download_track,
            commands::cancel_download,
            commands::fetch_lyrics,
            metadata::replay_gain,
            commands::export_eq_preset,
            duplicates::find_duplicate_files,
            artwork_cache::artwork_cache_usage,
            artwork_cache::clear_artwork_cache,
            backup::export_backup,
            backup::restore_backup,
            remote_library::list_remote_playlists,
            remote_library::open_remote_playlist,
            remote_stream::open_remote_stream,
            remote_stream::close_remote_stream,
            remote_library::jukebox,
            remote_library::remote_handoff,
            remote_library::send_remote_position,
            remote_library::append_remote_song,
            remote_library::search_remote_library,
            remote_library::save_remote_song,
            playlist_files::import_playlist,
            playlist_files::export_playlist,
            lyrics::export_lyrics,
            lyrics::local_lyrics,
            sidecar::intro::local_intro,
            commands::lookup_intro,
            commands::export_recap,
            commands::clear_listening_history,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Orphetune");
}

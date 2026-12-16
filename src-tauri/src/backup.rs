use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Write},
};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const LIMIT: usize = 64 * 1024 * 1024;
const SETTINGS: &[&str] = &[
    "player_volume",
    "player_shuffle",
    "player_repeat",
    "player_eq",
    "eq_presets",
    "listening_history",
    "online_art",
    "scan_on_startup",
    "automatic_lyrics",
    "media_defaults",
    "appearance",
];

#[derive(Serialize, Deserialize)]
struct Playlist {
    name: String,
    rule: Option<String>,
    tracks: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Preferences {
    concurrency: u8,
    latin: bool,
}

#[derive(Serialize, Deserialize)]
struct Backup {
    version: u32,
    playlists: Vec<Playlist>,
    favorites: Vec<String>,
    history: Vec<String>,
    #[serde(default)]
    sessions: Vec<(String, String, i64, i64, bool)>,
    lyrics: Vec<(String, String)>,
    #[serde(default)]
    metadata: Vec<(String, String)>,
    settings: Vec<(String, String)>,
    preferences: Preferences,
}

#[derive(Deserialize)]
pub struct Selection {
    playlists: bool,
    favorites: bool,
    history: bool,
    lyrics: bool,
    #[serde(default)]
    metadata: bool,
    settings: bool,
}

#[derive(Serialize)]
pub struct Restored {
    missing: usize,
    preferences: Option<Preferences>,
}

async fn snapshot(pool: &SqlitePool, preferences: Preferences) -> Result<Backup, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let mut playlists = Vec::new();
    let mut membership: HashMap<i64, Vec<String>> = HashMap::new();
    for (id,path) in sqlx::query_as::<_,(i64,String)>("SELECT playlist_id,path FROM playlist_tracks JOIN tracks ON tracks.id=track_id ORDER BY playlist_id,position,playlist_tracks.id").fetch_all(&mut *tx).await? {
        membership.entry(id).or_default().push(path);
    }
    for (id, name, rule) in sqlx::query_as::<_, (i64, String, Option<String>)>(
        "SELECT id,name,smart_rule FROM playlists ORDER BY id",
    )
    .fetch_all(&mut *tx)
    .await?
    {
        playlists.push(Playlist {
            name,
            rule,
            tracks: membership.remove(&id).unwrap_or_default(),
        });
    }
    let metadata = sqlx::query_as("SELECT path,edits FROM tracks WHERE edits <> '{}'")
        .fetch_all(&mut *tx)
        .await?;
    let favorites = sqlx::query_scalar(
        "SELECT path FROM liked_tracks JOIN tracks ON tracks.id=track_id ORDER BY track_id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let history = sqlx::query_scalar(
        "SELECT path FROM recent_tracks JOIN tracks ON tracks.id=track_id ORDER BY sequence",
    )
    .fetch_all(&mut *tx)
    .await?;
    let sessions = sqlx::query_as("SELECT s.id,path,started_ms,listened_ms,completed FROM listening_sessions s JOIN tracks ON tracks.id=s.track_id ORDER BY started_ms")
        .fetch_all(&mut *tx)
        .await?;
    let lyrics = sqlx::query_as("SELECT path,value FROM tracks JOIN settings ON key='lyrics-edit-' || tracks.id WHERE value<>''").fetch_all(&mut *tx).await?;
    let settings = sqlx::query_as(
        "SELECT key,value FROM settings WHERE key IN (SELECT value FROM json_each(?))",
    )
    .bind(serde_json::json!(SETTINGS).to_string())
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Backup {
        version: 1,
        metadata,
        playlists,
        favorites,
        history,
        sessions,
        lyrics,
        settings,
        preferences,
    })
}

async fn merge(pool: &SqlitePool, data: Backup, selection: Selection) -> Result<Restored, String> {
    if data.version != 1 || !(1..=3).contains(&data.preferences.concurrency) {
        return Err("Unsupported backup version or invalid preferences.".into());
    }
    let mut tx = pool.begin().await.map_err(err)?;
    let catalog: HashMap<String, i64> = sqlx::query_as("SELECT path,id FROM tracks")
        .fetch_all(&mut *tx)
        .await
        .map_err(err)?
        .into_iter()
        .collect();
    let mut missing = HashSet::new();
    let mut resolve = |path: String| {
        let id = catalog.get(&path).copied();
        if id.is_none() {
            missing.insert(path);
        }
        id
    };
    if selection.playlists {
        for list in data.playlists {
            let id = sqlx::query("INSERT INTO playlists(name,smart_rule) VALUES (?,?)")
                .bind(format!("{} (restored)", list.name))
                .bind(list.rule)
                .execute(&mut *tx)
                .await
                .map_err(err)?
                .last_insert_rowid();
            let ids: Vec<_> = list.tracks.into_iter().filter_map(&mut resolve).collect();
            sqlx::query("INSERT OR IGNORE INTO playlist_tracks(playlist_id,track_id,position) SELECT ?,value,key FROM json_each(?)").bind(id).bind(serde_json::json!(ids).to_string()).execute(&mut *tx).await.map_err(err)?;
        }
    }
    if selection.favorites {
        let ids: Vec<_> = data
            .favorites
            .into_iter()
            .filter_map(&mut resolve)
            .collect();
        sqlx::query("INSERT OR IGNORE INTO liked_tracks(track_id) SELECT value FROM json_each(?)")
            .bind(serde_json::json!(ids).to_string())
            .execute(&mut *tx)
            .await
            .map_err(err)?;
    }
    if selection.history {
        // Use negative sequence numbers so restored history precedes newer local plays.
        let ids: Vec<_> = data.history.into_iter().filter_map(&mut resolve).collect();
        sqlx::query("WITH imported AS (SELECT value AS id,key AS pos FROM json_each(?)), base AS MATERIALIZED (SELECT MIN(COALESCE(MIN(sequence),0),0)-(SELECT COUNT(*) FROM imported) AS start FROM recent_tracks) INSERT OR IGNORE INTO recent_tracks(sequence,track_id) SELECT start+pos,id FROM imported,base ORDER BY pos").bind(serde_json::json!(ids).to_string()).execute(&mut *tx).await.map_err(err)?;
        for (id, path, started, listened, completed) in data.sessions {
            if id.is_empty()
                || id.len() > 64
                || !(1..=253402300799999).contains(&started)
                || listened <= 0
                || listened > 864000000
            {
                return Err("Invalid listening session.".into());
            }
            if let Some(track) = resolve(path) {
                sqlx::query("INSERT INTO listening_sessions(id,track_id,started_ms,listened_ms,completed) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
                    .bind(id).bind(track).bind(started).bind(listened).bind(completed)
                    .execute(&mut *tx).await.map_err(err)?;
            }
        }
    }
    if selection.metadata {
        for (path, edits) in data.metadata {
            if let Some(id) = resolve(path) {
                validate_edits(&edits)?;
                sqlx::query("UPDATE tracks SET edits=? WHERE id=?")
                    .bind(edits)
                    .bind(id)
                    .execute(&mut *tx)
                    .await
                    .map_err(err)?;
            }
        }
    }
    if selection.lyrics {
        for (path, value) in data.lyrics {
            if let Some(id) = resolve(path) {
                sqlx::query("INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)")
                    .bind(format!("lyrics-edit-{id}"))
                    .bind(value)
                    .execute(&mut *tx)
                    .await
                    .map_err(err)?;
            }
        }
    }
    if selection.settings {
        for (key, value) in data.settings {
            if SETTINGS.contains(&key.as_str()) {
                sqlx::query("INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)")
                    .bind(key)
                    .bind(value)
                    .execute(&mut *tx)
                    .await
                    .map_err(err)?;
            }
        }
    }
    tx.commit().await.map_err(err)?;
    Ok(Restored {
        missing: missing.len(),
        preferences: selection.settings.then_some(data.preferences),
    })
}

fn validate_edits(text: &str) -> Result<(), String> {
    let fields: HashMap<String, serde_json::Value> = serde_json::from_str(text).map_err(err)?;
    for (key, value) in fields {
        let valid = match key.as_str() {
            "title" | "artist" | "album" | "genre" => value
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 512),
            "disc_no" | "track_no" => value.as_u64().is_some_and(|n| (1..=65535).contains(&n)),
            "artwork" => value
                .as_str()
                .is_some_and(|s| s.starts_with("data:image/jpeg;base64,") && s.len() <= 256_000),
            _ => false,
        };
        if !valid {
            return Err("Invalid metadata in backup.".into());
        }
    }
    Ok(())
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
pub async fn export_backup(app: AppHandle, preferences: Preferences) -> Result<bool, String> {
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name("library.orpbackup")
        .add_filter("Orphetune backup", &["orpbackup"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(err)?;
    if path.extension().and_then(|e| e.to_str()) != Some("orpbackup") {
        return Err("Use the .orpbackup extension.".into());
    }
    let data = snapshot(&crate::catalog_pool(&app).await?, preferences)
        .await
        .map_err(err)?;
    let bytes = serde_json::to_vec(&data).map_err(err)?;
    if bytes.len() > LIMIT {
        return Err("Backup exceeds 64 MiB.".into());
    }
    let mut temp =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Choose a backup location.")?)
            .map_err(err)?;
    temp.write_all(&bytes).map_err(err)?;
    temp.as_file().sync_all().map_err(err)?;
    temp.persist(path).map_err(err)?;
    Ok(true)
}

#[tauri::command]
pub async fn restore_backup(
    app: AppHandle,
    selection: Selection,
) -> Result<Option<Restored>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("Orphetune backup", &["orpbackup"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(err)?;
    let mut bytes = Vec::new();
    File::open(&path)
        .map_err(err)?
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > LIMIT {
        return Err("Backup exceeds 64 MiB.".into());
    }
    let data: Backup =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid Orphetune backup.".to_string())?;
    if data.version != 1 {
        return Err("Unsupported backup version.".into());
    }
    if !app.dialog().message("Restore the selected categories? Playlists become new copies. Favorites and history are merged. Selected settings, presets, metadata edits and lyric edits replace matching values.").buttons(MessageDialogButtons::OkCancelCustom("Restore".into(),"Cancel".into())).blocking_show() {return Ok(None);}
    merge(&crate::catalog_pool(&app).await?, data, selection)
        .await
        .map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn db() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        for migration in crate::get_migrations() {
            sqlx::raw_sql(migration.sql).execute(&pool).await.unwrap();
        }
        pool
    }
    #[tokio::test]
    async fn selective_restore_matches_paths_and_keeps_newer_local_history() {
        let src = db().await;
        sqlx::raw_sql("INSERT INTO tracks(id,path,mtime,size) VALUES(1,'/a',0,0),(2,'/b',0,0),(3,'/missing',0,0);
        UPDATE tracks SET edits=json_object('title','Corrected') WHERE id=1;
        INSERT INTO playlists(name) VALUES ('Ordered');
        INSERT INTO playlist_tracks(playlist_id,track_id,position) VALUES(1,2,0),(1,1,1);
        INSERT INTO recent_tracks(track_id) VALUES(2),(1);
        INSERT INTO listening_sessions VALUES('play',2,100000,35000,1);
        INSERT INTO liked_tracks VALUES(3);
        INSERT INTO settings VALUES('lyrics-edit-1','edited'),('player_volume','0.3'),('library_path','/old');").execute(&src).await.unwrap();
        let dst = db().await;
        sqlx::raw_sql("INSERT INTO tracks(id,path,mtime,size) VALUES(10,'/a',0,0),(20,'/b',0,0),(30,'/local',0,0);
        INSERT INTO recent_tracks(track_id) VALUES(30);
        INSERT INTO settings VALUES('player_volume','0.8');").execute(&dst).await.unwrap();
        let data = snapshot(
            &src,
            Preferences {
                latin: true,
                concurrency: 2,
            },
        )
        .await
        .unwrap();
        assert!(!data.settings.iter().any(|(k, _)| k == "library_path"));
        let result = merge(
            &dst,
            data,
            Selection {
                playlists: true,
                history: true,
                lyrics: true,
                metadata: true,
                settings: false,
                favorites: true,
            },
        )
        .await
        .unwrap();
        let title: String = sqlx::query_scalar("SELECT title FROM catalog_tracks WHERE id=10")
            .fetch_one(&dst)
            .await
            .unwrap();
        assert_eq!(title, "Corrected");
        assert_eq!(result.missing, 1);
        assert!(result.preferences.is_none());
        let order: Vec<i64> =
            sqlx::query_scalar("SELECT track_id FROM playlist_tracks ORDER BY position")
                .fetch_all(&dst)
                .await
                .unwrap();
        assert_eq!(order, [20, 10]);
        let history: Vec<i64> =
            sqlx::query_scalar("SELECT track_id FROM recent_tracks ORDER BY sequence DESC")
                .fetch_all(&dst)
                .await
                .unwrap();
        assert_eq!(history, [30, 10, 20]);
        let session: (i64, i64, i64, bool) = sqlx::query_as(
            "SELECT track_id,started_ms,listened_ms,completed FROM listening_sessions",
        )
        .fetch_one(&dst)
        .await
        .unwrap();
        assert_eq!(session, (20, 100000, 35000, true));
        let values: Vec<String> = sqlx::query_scalar("SELECT value FROM settings ORDER BY key")
            .fetch_all(&dst)
            .await
            .unwrap();
        assert_eq!(values, ["edited", "0.8"]);
    }
}

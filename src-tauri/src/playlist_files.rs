use serde::Serialize;
use sqlx::SqlitePool;
use std::{
    collections::HashSet,
    fs::File,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Serialize)]
pub struct ImportResult {
    id: Option<i64>,
    imported: usize,
    missing: Vec<String>,
}

fn encode(paths: &[String]) -> Result<String, String> {
    let mut text = String::from("#EXTM3U\n");
    for path in paths {
        if path.contains(['\r', '\n']) {
            return Err("M3U cannot represent a filename containing a line break.".into());
        }
        text.push_str(path);
        text.push('\n');
        if text.len() > MAX_BYTES {
            return Err("Playlist exceeds 8 MiB.".into());
        }
    }
    Ok(text)
}

fn portable_paths(paths: &[String], roots: &[PathBuf]) -> Result<Vec<String>, String> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let root = roots
        .iter()
        .filter(|root| paths.iter().all(|path| Path::new(path).starts_with(root)))
        .max_by_key(|root| root.components().count())
        .ok_or("Portable export needs all tracks under one authorized music folder.")?;
    paths
        .iter()
        .map(|path| {
            let relative = Path::new(path)
                .strip_prefix(root)
                .map_err(|e| e.to_string())?;
            let parts: Vec<_> = relative
                .components()
                .map(|part| match part {
                    Component::Normal(name) => name.to_str().ok_or("Filename must be UTF-8."),
                    _ => Err("Invalid relative track path."),
                })
                .collect::<Result<_, _>>()?;
            Ok(format!("./{}", parts.join("/")))
        })
        .collect()
}

#[tauri::command]
pub async fn export_playlist(
    app: AppHandle,
    paths: Vec<String>,
    portable: Option<bool>,
) -> Result<bool, String> {
    let paths = if portable.unwrap_or(false) {
        portable_paths(
            &paths,
            &crate::library_access::library_folders(app.clone()).await,
        )?
    } else {
        paths
    };
    let text = encode(&paths)?;
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name("playlist.m3u8")
        .add_filter("M3U8 playlist", &["m3u8"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    if !playlist_extension(&path) {
        return Err("Choose an .m3u or .m3u8 filename.".into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Choose a file location.")?)
        .map_err(|e| e.to_string())?;
    temp.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.to_string())?;
    Ok(true)
}

fn playlist_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("m3u") || ext.eq_ignore_ascii_case("m3u8"))
}

async fn import_text(
    pool: &SqlitePool,
    file: &Path,
    text: &str,
) -> Result<ImportResult, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let mut missing = Vec::new();
    let mut paths = Vec::new();
    let mut seen = HashSet::new();
    for entry in text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|s| !s.trim().is_empty() && !s.starts_with('#'))
    {
        let full = file.parent().unwrap_or(Path::new("")).join(entry);
        let mut normalized = PathBuf::new();
        for component in full.components() {
            match component {
                Component::ParentDir => {
                    normalized.pop();
                }
                Component::CurDir => {}
                other => normalized.push(other.as_os_str()),
            }
        }
        if !seen.insert(normalized.clone()) {
            continue;
        }
        paths.push((normalized.to_string_lossy().into_owned(), entry));
    }
    let names: Vec<_> = paths.iter().map(|(path, _)| path).collect();
    let tracks: std::collections::HashMap<String, i64> =
        sqlx::query_as("SELECT path,id FROM tracks WHERE path IN (SELECT value FROM json_each(?))")
            .bind(serde_json::json!(names).to_string())
            .fetch_all(&mut *tx)
            .await?
            .into_iter()
            .collect();
    let mut ids = Vec::new();
    for (path, entry) in paths {
        if let Some(id) = tracks.get(&path) {
            ids.push(*id);
        } else {
            missing.push(entry.to_owned());
        }
    }
    let id = if ids.is_empty() && !missing.is_empty() {
        None
    } else {
        let name = file.file_stem().unwrap_or_default().to_string_lossy();
        let id = sqlx::query("INSERT INTO playlists(name) VALUES (?)")
            .bind(name.as_ref())
            .execute(&mut *tx)
            .await?
            .last_insert_rowid();
        sqlx::query("INSERT INTO playlist_tracks(playlist_id,track_id,position) SELECT ?,value,key FROM json_each(?)")
            .bind(id).bind(serde_json::json!(ids).to_string()).execute(&mut *tx).await?;
        Some(id)
    };
    tx.commit().await?;
    Ok(ImportResult {
        id,
        imported: ids.len(),
        missing,
    })
}

#[tauri::command]
pub async fn import_playlist(app: AppHandle) -> Result<Option<ImportResult>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("M3U playlist", &["m3u", "m3u8"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    if !playlist_extension(&path) {
        return Err("Choose an .m3u or .m3u8 file.".into());
    }
    let mut bytes = Vec::new();
    File::open(&path)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("Playlist exceeds 8 MiB.".into());
    }
    let text =
        std::str::from_utf8(&bytes).map_err(|_| "Save the playlist as UTF-8 and try again.")?;
    let pool = crate::catalog_pool(&app).await?;
    import_text(&pool, &path, text)
        .await
        .map(Some)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn round_trip_preserves_order_and_reports_unmatched_entries() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql("CREATE TABLE tracks(id INTEGER PRIMARY KEY,path TEXT); CREATE TABLE playlists(id INTEGER PRIMARY KEY,name TEXT); CREATE TABLE playlist_tracks(playlist_id INTEGER,track_id INTEGER,position INTEGER);").execute(&pool).await.unwrap();
        let dir = std::env::temp_dir().join("playlist-fixture");
        let file = dir.join("mix.m3u8");
        let paths: Vec<_> = ["second.flac", "first.mp3"]
            .map(|p| dir.join(p).to_str().unwrap().to_owned())
            .into();
        for (i, path) in paths.iter().rev().enumerate() {
            sqlx::query("INSERT INTO tracks VALUES (?,?)")
                .bind(i as i64 + 1)
                .bind(path)
                .execute(&pool)
                .await
                .unwrap();
        }
        let text = format!(
            "\u{feff}{}./first.mp3\r\nmissing.mp3\r\n",
            encode(&paths).unwrap()
        );
        let result = import_text(&pool, &file, &text).await.unwrap();
        assert_eq!(result.imported, 2);
        assert_eq!(result.missing, ["missing.mp3"]);
        let ids: Vec<i64> = sqlx::query_scalar(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position",
        )
        .bind(result.id.unwrap())
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(ids, [2, 1]);
        let missing = import_text(&pool, &file, "absent.flac").await.unwrap();
        assert!(missing.id.is_none());
        let relative = import_text(&pool, &file, "first.mp3\r\nsecond.flac")
            .await
            .unwrap();
        assert_eq!(relative.imported, 2);
        let portable = portable_paths(&paths, std::slice::from_ref(&dir)).unwrap();
        assert_eq!(portable, ["./second.flac", "./first.mp3"]);
        assert!(portable_paths(&paths, &[dir.join("other")]).is_err());
        let destination = std::env::temp_dir().join("second-device").join("Music");
        for (id, name) in [(3, "first.mp3"), (4, "second.flac")] {
            sqlx::query("INSERT INTO tracks VALUES (?,?)")
                .bind(id)
                .bind(destination.join(name).to_str().unwrap())
                .execute(&pool)
                .await
                .unwrap();
        }
        let relocated = import_text(
            &pool,
            &destination.join("shared.m3u8"),
            &encode(&portable).unwrap(),
        )
        .await
        .unwrap();
        let relocated_ids: Vec<i64> = sqlx::query_scalar(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position",
        )
        .bind(relocated.id.unwrap())
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(relocated_ids, [4, 3]);
        assert!(encode(&["bad\nname".into()]).is_err());
    }
}

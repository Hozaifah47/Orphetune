use serde::Serialize;
use sqlx::SqlitePool;
use std::{
    fs, io,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

fn generated_cover(path: &Path) -> bool {
    path.file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|stem| stem.len() == 16 && stem.bytes().all(|b| b.is_ascii_hexdigit()))
        && matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("jpg" | "png" | "bmp" | "gif" | "tiff")
        )
}

fn files(dir: &Path) -> io::Result<Vec<(PathBuf, u64)>> {
    // A user-configured symlink to another directory is not a cache to purge.
    for folder in [dir.parent().unwrap_or(dir), dir] {
        match fs::symlink_metadata(folder) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => {
                return Err(io::Error::other(
                    "Artwork cache is not a regular directory.",
                ))
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e),
        }
    }
    let mut result = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if generated_cover(&path) && entry.file_type()?.is_file() {
            result.push((path, entry.metadata()?.len()));
        }
    }
    Ok(result)
}

#[derive(Serialize)]
pub struct Usage {
    count: usize,
    bytes: u64,
}

#[tauri::command]
pub async fn artwork_cache_usage(app: AppHandle) -> Result<Usage, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("covers");
    let entries = files(&dir).map_err(|e| e.to_string())?;
    Ok(Usage {
        count: entries.len(),
        bytes: entries.iter().map(|(_, size)| size).sum(),
    })
}

async fn clear(dir: &Path, pool: &SqlitePool) -> Result<(), String> {
    let entries = files(dir).map_err(|e| e.to_string())?;
    let references: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT cover_path FROM tracks WHERE cover_path IS NOT NULL")
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;
    let references: Vec<_> = references
        .into_iter()
        .filter(|raw| {
            let path = Path::new(raw);
            path.parent() == Some(dir) && generated_cover(path)
        })
        .collect();
    // Invalidate the scan stamp so a manual rescan can recover embedded and folder art.
    sqlx::query("UPDATE tracks SET cover_path=NULL,mtime=-1 WHERE cover_path IN (SELECT value FROM json_each(?))")
        .bind(serde_json::json!(references).to_string()).execute(pool).await.map_err(|e| e.to_string())?;
    for (path, _) in entries {
        match fs::remove_file(path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn clear_artwork_cache(app: AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("covers");
    clear(&dir, &crate::catalog_pool(&app).await?).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn clearing_only_removes_generated_cache_files_and_refreshes_scan_stamps() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("covers");
        fs::create_dir(&dir).unwrap();
        let cached = dir.join("0123456789abcdef.png");
        let original = root.path().join("cover.jpg");
        let other = dir.join("notes.txt");
        for path in [&cached, &original, &other] {
            fs::write(path, b"fixture").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&original, dir.join("0000000000000001.jpg")).unwrap();
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        for migration in crate::get_migrations() {
            sqlx::raw_sql(migration.sql).execute(&pool).await.unwrap();
        }
        sqlx::query("INSERT INTO tracks(path,mtime,size,cover_path,edits) VALUES ('music',42,0,?,json_object('title','Edited'))").bind(cached.to_str().unwrap()).execute(&pool).await.unwrap();
        assert_eq!(files(&dir).unwrap(), vec![(cached.clone(), 7)]);
        clear(&dir, &pool).await.unwrap();
        clear(&dir, &pool).await.unwrap();
        assert!(!cached.exists() && original.is_file() && other.is_file());
        let row: (Option<String>, i64, String) =
            sqlx::query_as("SELECT cover_path,mtime,title FROM catalog_tracks")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row, (None, -1, "Edited".to_owned()));
        #[cfg(unix)]
        {
            let link = root.path().join("alias");
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            assert!(files(&link).is_err());
        }
    }
}

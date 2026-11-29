use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Default)]
pub struct LibraryAccess(Mutex<Vec<PathBuf>>);

fn grant_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("library-grant.json"))
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum SavedFolders {
    Single(PathBuf),
    Multiple(Vec<PathBuf>),
}

fn read_folders(bytes: &[u8]) -> Result<Vec<PathBuf>, String> {
    let saved: SavedFolders = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let paths = match saved {
        SavedFolders::Single(path) => vec![path],
        SavedFolders::Multiple(paths) => paths,
    };
    if paths
        .iter()
        .any(|p| !p.is_absolute() || p.parent().is_none())
    {
        return Err("Invalid saved library folder.".into());
    }
    Ok(paths)
}

fn save_folders(app: &AppHandle, paths: &[PathBuf]) -> Result<(), String> {
    let file = grant_file(app)?;
    let parent = file.parent().ok_or("Invalid application config folder.")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    serde_json::to_writer(temp.as_file_mut(), paths).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(file).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn restore(app: &AppHandle) -> Result<(), String> {
    let file = grant_file(app)?;
    if !file.exists() {
        return Ok(());
    }
    let paths = read_folders(&fs::read(file).map_err(|e| e.to_string())?)?;
    for path in &paths {
        if path.is_dir() && path.canonicalize().ok().as_ref() == Some(path) {
            app.asset_protocol_scope()
                .allow_directory(path, true)
                .map_err(|e| e.to_string())?;
        }
    }
    *app.state::<LibraryAccess>().0.lock().unwrap() = paths;
    Ok(())
}

#[tauri::command]
pub async fn library_folders(app: AppHandle) -> Vec<PathBuf> {
    app.state::<LibraryAccess>().0.lock().unwrap().clone()
}

#[tauri::command]
pub async fn choose_library(app: AppHandle) -> Result<Option<PathBuf>, String> {
    let Some(selected) = app
        .dialog()
        .file()
        .set_title("Add music folder")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|e| e.to_string())?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !path.is_dir() || path.parent().is_none() {
        return Err("Choose a music folder inside the drive.".into());
    }
    let access = app.state::<LibraryAccess>();
    let mut paths = access.0.lock().unwrap();
    if paths.contains(&path) {
        return Ok(Some(path));
    }
    if paths
        .iter()
        .any(|p| p.starts_with(&path) || path.starts_with(p))
    {
        return Err("This folder overlaps an existing library folder.".into());
    }
    let mut next = paths.clone();
    next.push(path.clone());
    save_folders(&app, &next)?;
    if let Err(error) = app.asset_protocol_scope().allow_directory(&path, true) {
        save_folders(&app, &paths)?;
        return Err(error.to_string());
    }
    *paths = next;
    Ok(Some(path))
}

#[tauri::command]
pub async fn change_library_folder(
    app: AppHandle,
    path: PathBuf,
    remove: bool,
) -> Result<Vec<PathBuf>, String> {
    let access = app.state::<LibraryAccess>();
    if remove && !app.dialog().message("Remove this folder from Orphetune and restart? Playback and active downloads will stop. Your files and playlist entries are kept.").buttons(MessageDialogButtons::OkCancelCustom("Remove and restart".into(),"Cancel".into())).blocking_show() {
        return Ok(access.0.lock().unwrap().clone());
    }
    let mut paths = access.0.lock().unwrap();
    let index = paths
        .iter()
        .position(|p| p == &path)
        .ok_or("Folder is no longer in the library.")?;
    let mut next = paths.clone();
    next.remove(index);
    if !remove {
        next.insert(0, path);
    }
    save_folders(&app, &next)?;
    *paths = next.clone();
    drop(paths);
    if remove {
        app.request_restart();
    }
    Ok(next)
}

pub fn authorize(app: &AppHandle, requested: &Path, directory: bool) -> Result<PathBuf, String> {
    let access = app.state::<LibraryAccess>();
    let paths = access.0.lock().unwrap();
    let requested = requested.canonicalize().map_err(|e| e.to_string())?;
    if paths
        .iter()
        .any(|root| allowed(root, &requested, directory))
    {
        Ok(requested)
    } else {
        Err("Path outside the authorized music folders or unsupported file.".into())
    }
}

fn allowed(root: &Path, canonical: &Path, directory: bool) -> bool {
    if directory {
        canonical == root && canonical.is_dir()
    } else {
        canonical.starts_with(root) && canonical.is_file() && crate::scanner::is_audio(canonical)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn authorize_path(root: &Path, path: &Path, directory: bool) -> Result<(), ()> {
        let path = path.canonicalize().map_err(|_| ())?;
        allowed(root, &path, directory).then_some(()).ok_or(())
    }

    #[test]
    fn reads_legacy_and_multiple_folder_grants() {
        let first = std::env::temp_dir().join("first");
        let second = std::env::temp_dir().join("second");
        assert_eq!(
            read_folders(&serde_json::to_vec(&first).unwrap()).unwrap(),
            std::slice::from_ref(&first)
        );
        let paths = vec![first, second];
        assert_eq!(
            read_folders(&serde_json::to_vec(&paths).unwrap()).unwrap(),
            paths
        );
    }

    #[test]
    fn restricts_scans_and_audio_to_the_selected_root() {
        let fixture = std::env::temp_dir().join(format!(
            "orphetune-scope-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let library = fixture.join("music");
        fs::create_dir_all(&library).unwrap();
        let library = library.canonicalize().unwrap();
        let audio = library.join("café.WAV");
        let outside = fixture.join("other.mp3");
        let text = library.join("notes.txt");
        for path in [&audio, &outside, &text] {
            fs::write(path, []).unwrap();
        }
        assert!(authorize_path(&library, &library, true).is_ok());
        assert!(authorize_path(&library, &audio, false).is_ok());
        assert!(authorize_path(&library, &fixture, true).is_err());
        assert!(authorize_path(&library, &outside, false).is_err());
        assert!(authorize_path(&library, &text, false).is_err());
        #[cfg(unix)]
        {
            let link = library.join("linked.mp3");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(authorize_path(&library, &link, false).is_err());
            let (files, _, _) = crate::scanner::walk_library(&library, &Default::default());
            assert_eq!(files.len(), 1);
            assert_eq!(files[0].path, audio);
        }
        fs::remove_dir_all(fixture).unwrap();
    }
}

use reqwest::{redirect::Policy, Client, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Deserialize, Serialize)]
pub struct RemoteSong {
    id: String,
    suffix: Option<String>,
    title: String,
    duration: Option<u32>,
    artist: Option<String>,
    album: Option<String>,
}

#[derive(Deserialize)]
struct Envelope {
    #[serde(rename = "subsonic-response")]
    response: Response,
}

#[derive(Deserialize)]
struct Response {
    status: String,
    #[serde(rename = "searchResult3")]
    results: Option<Songs>,
    #[serde(rename = "playQueue")]
    play_queue: Option<PlayQueue>,
    #[serde(rename = "jukeboxStatus")]
    jukebox: Option<JukeboxStatus>,
    playlists: Option<PlaylistList>,
    playlist: Option<PlaylistEntries>,
    error: Option<ServerError>,
}

#[derive(Deserialize)]
struct ServerError {
    code: u32,
}

#[derive(Deserialize)]
struct Songs {
    #[serde(default)]
    song: Vec<RemoteSong>,
}

#[derive(Deserialize, Serialize)]
pub struct PlaylistSummary {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct PlaylistList {
    #[serde(default)]
    playlist: Vec<PlaylistSummary>,
}

#[derive(Deserialize, Serialize)]
pub struct PlaylistEntries {
    name: String,
    owner: Option<String>,
    #[serde(default)]
    entry: Vec<RemoteSong>,
}

#[derive(Deserialize)]
struct PlayQueue {
    current: Option<String>,
    #[serde(default)]
    position: u64,
    #[serde(default)]
    entry: Vec<RemoteSong>,
}

#[derive(Serialize)]
pub struct Handoff {
    song: RemoteSong,
    position_ms: u64,
}

#[tauri::command]
pub async fn remote_handoff(
    app: tauri::AppHandle,
    server: String,
    key: String,
) -> Result<Option<Handoff>, String> {
    crate::require_online(&app).await?;
    let response = catalog_request(&server, &key, "getPlayQueue.view", &[]).await?;
    let Some(queue) = response.play_queue else {
        return Ok(None);
    };
    let Some(id) = queue.current else {
        return Ok(None);
    };
    Ok(queue
        .entry
        .into_iter()
        .find(|song| song.id == id)
        .map(|song| Handoff {
            song,
            position_ms: queue.position,
        }))
}

#[tauri::command]
pub async fn send_remote_position(
    app: tauri::AppHandle,
    server: String,
    key: String,
    song_id: String,
    position_ms: u64,
) -> Result<(), String> {
    crate::require_online(&app).await?;
    if song_id.is_empty() || song_id.len() > 1024 {
        return Err("Invalid server song ID.".into());
    }
    let current = catalog_request(&server, &key, "getPlayQueue.view", &[]).await?;
    let entries = current.play_queue.map(|q| q.entry).unwrap_or_default();
    let position = position_ms.to_string();
    let mut params: Vec<_> = entries
        .iter()
        .map(|song| ("id", song.id.as_str()))
        .collect();
    if !params.iter().any(|(_, id)| *id == song_id) {
        params.push(("id", &song_id));
    }
    params.extend([
        ("current", song_id.as_str()),
        ("position", position.as_str()),
    ]);
    crate::require_online(&app).await?;
    catalog_request(&server, &key, "savePlayQueue.view", &params).await?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub struct JukeboxStatus {
    playing: bool,
    position: Option<u64>,
}

#[tauri::command]
pub async fn jukebox(
    app: tauri::AppHandle,
    server: String,
    key: String,
    action: String,
    id: Option<String>,
) -> Result<JukeboxStatus, String> {
    crate::require_online(&app).await?;
    let mut params = vec![("action", action.as_str())];
    match (action.as_str(), id.as_deref()) {
        ("add", Some(song)) if !song.is_empty() && song.len() <= 1024 => params.push(("id", song)),
        ("status" | "start" | "stop", None) => (),
        _ => return Err("Invalid jukebox command.".into()),
    }
    catalog_request(&server, &key, "jukeboxControl.view", &params)
        .await?
        .jukebox
        .ok_or_else(|| "Server jukebox status unavailable.".into())
}

pub(crate) fn endpoint(server: &str, method: &str) -> Result<Url, String> {
    let mut url = Url::parse(server.trim()).map_err(|_| "Enter a complete server URL.")?;
    let loopback = url
        .host_str()
        .and_then(|host| {
            host.trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .ok()
        })
        .is_some_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Use an HTTPS server address without credentials, a query, or a fragment. Local loopback IPs also support HTTP.".into());
    }
    url.path_segments_mut()
        .map_err(|_| "Invalid server address.")?
        .pop_if_empty()
        .extend(["rest", method]);
    Ok(url)
}

async fn catalog_request(
    server: &str,
    key: &str,
    method: &str,
    params: &[(&str, &str)],
) -> Result<Response, String> {
    let url = endpoint(server, method)?;
    if key.trim().is_empty() || key.len() > 2048 {
        return Err("Enter a valid server API key.".into());
    }
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "Could not initialize the server connection.")?;
    let mut response = client
        .get(url)
        .query(&[
            ("apiKey", key),
            ("f", "json"),
            ("c", "orphetune"),
            ("v", "1.16.1"),
        ])
        .query(params)
        .send()
        .await
        .map_err(|_| "Could not reach the music server. Check the address and TLS certificate.")?;
    if !response.status().is_success() {
        return Err(format!(
            "Music server returned HTTP {}.",
            response.status().as_u16()
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Incomplete music server response.")?
    {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("Music server response was too large.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let envelope: Envelope =
        serde_json::from_slice(&bytes).map_err(|_| "Unexpected music server response.")?;
    let result = envelope.response;
    if result.status != "ok" {
        return Err(match result.error.map(|e| e.code) {
            Some(40..=44) => {
                "Authentication failed. Check your key and the server’s API key support.".into()
            }
            Some(50) => "This account does not have permission for that action.".into(),
            Some(code) => format!("Music server error {code}."),
            None => "Music server rejected the request.".into(),
        });
    }
    Ok(result)
}

#[tauri::command]
pub async fn search_remote_library(
    app: tauri::AppHandle,
    server: String,
    key: String,
    query: String,
) -> Result<Vec<RemoteSong>, String> {
    crate::require_online(&app).await?;
    if query.trim().is_empty() || query.len() > 512 {
        return Err("Enter a search of up to 512 bytes.".into());
    }
    let result = catalog_request(
        &server,
        &key,
        "search3.view",
        &[
            ("query", query.trim()),
            ("artistCount", "0"),
            ("albumCount", "0"),
            ("songCount", "50"),
        ],
    )
    .await?;
    let mut songs = result
        .results
        .ok_or("Music server omitted the search results.")?
        .song;
    songs.truncate(50);
    Ok(songs)
}

#[tauri::command]
pub async fn list_remote_playlists(
    app: tauri::AppHandle,
    server: String,
    key: String,
) -> Result<Vec<PlaylistSummary>, String> {
    crate::require_online(&app).await?;
    let result = catalog_request(&server, &key, "getPlaylists.view", &[]).await?;
    Ok(result
        .playlists
        .ok_or("Music server omitted its playlist list.")?
        .playlist)
}

#[tauri::command]
pub async fn open_remote_playlist(
    app: tauri::AppHandle,
    server: String,
    key: String,
    id: String,
) -> Result<PlaylistEntries, String> {
    crate::require_online(&app).await?;
    if id.is_empty() || id.len() > 1024 {
        return Err("Invalid playlist ID.".into());
    }
    let result = catalog_request(&server, &key, "getPlaylist.view", &[("id", &id)]).await?;
    result
        .playlist
        .ok_or_else(|| "Music server omitted the playlist.".into())
}

#[tauri::command]
pub async fn append_remote_song(
    app: tauri::AppHandle,
    server: String,
    key: String,
    playlist_id: String,
    song_id: String,
) -> Result<(), String> {
    crate::require_online(&app).await?;
    if [&playlist_id, &song_id]
        .iter()
        .any(|id| id.is_empty() || id.len() > 1024)
    {
        return Err("Invalid playlist or song ID.".into());
    }
    catalog_request(
        &server,
        &key,
        "updatePlaylist.view",
        &[("playlistId", &playlist_id), ("songIdToAdd", &song_id)],
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_server_subpath_and_restricts_credential_transport() {
        assert_eq!(
            endpoint("https://music.example/base/", "search3.view")
                .unwrap()
                .as_str(),
            "https://music.example/base/rest/search3.view"
        );
        assert!(endpoint("http://[::1]:4040", "search3.view").is_ok());
        for invalid in [
            "http://music.example",
            "https://user:pass@music.example",
            "https://music.example?apiKey=old",
            "https://music.example/#fragment",
        ] {
            assert!(endpoint(invalid, "search3.view").is_err());
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "stage")]
pub enum RemoteProgress {
    Downloading { percent: Option<u64> },
    Saving,
}

#[tauri::command]
pub async fn save_remote_song(
    app: tauri::AppHandle,
    server: String,
    key: String,
    song: RemoteSong,
    directory: String,
    progress: tauri::ipc::Channel<RemoteProgress>,
) -> Result<crate::metadata::ScannedTrack, String> {
    use sha2::{Digest, Sha256};
    use std::path::Path;
    use tokio::io::AsyncWriteExt;

    crate::require_online(&app).await?;
    let root = crate::library_access::authorize(&app, Path::new(&directory), true)?;
    let ext = song.suffix.as_deref().unwrap_or("").to_ascii_lowercase();
    if !ext.bytes().all(|b| b.is_ascii_alphanumeric())
        || !crate::scanner::is_audio(Path::new(&format!("song.{ext}")))
    {
        return Err("The original file format is unsupported.".into());
    }
    if key.trim().is_empty() || key.len() > 2048 || song.id.is_empty() || song.id.len() > 1024 {
        return Err("Invalid server credentials or song ID.".into());
    }
    let url = endpoint(&server, "download.view")?;
    use tauri::Manager;
    let manager = app.state::<crate::sidecar::DownloadManager>();
    let transfer_id = format!("server:{}", progress.id());
    let registration = manager.register(&transfer_id)?;
    let _ = progress.send(RemoteProgress::Downloading { percent: None });
    let cancelled = async {
        while !registration.flag.load(std::sync::atomic::Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let receive = async {
        let mut response = Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(12))
            .read_timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| "Could not initialize download.")?
            .get(url)
            .query(&[
                ("apiKey", key.as_str()),
                ("id", &song.id),
                ("c", "orphetune"),
                ("v", "1.16.1"),
            ])
            .send()
            .await
            .map_err(|_| "Could not reach the music server.")?;
        if !response.status().is_success() {
            return Err(format!(
                "Download failed (HTTP {}).",
                response.status().as_u16()
            ));
        }
        const LIMIT: u64 = 1024 * 1024 * 1024;
        let total = response.content_length();
        if total.is_some_and(|size| size > LIMIT) {
            return Err("File exceeds 1 GiB.".into());
        }
        let stage = tempfile::Builder::new()
            .prefix(".orphetune-transfer-")
            .tempdir_in(&root)
            .map_err(|e| e.to_string())?;
        let temp = tempfile::Builder::new()
            .suffix(&format!(".{ext}"))
            .tempfile_in(stage.path())
            .map_err(|e| e.to_string())?;
        let mut output = tokio::fs::File::from_std(temp.reopen().map_err(|e| e.to_string())?);
        let mut digest = Sha256::new();
        let mut written = 0;
        let mut last = None;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "Server download interrupted.")?
        {
            written += chunk.len() as u64;
            if written > LIMIT {
                return Err("File exceeds 1 GiB.".into());
            }
            output.write_all(&chunk).await.map_err(|e| e.to_string())?;
            digest.update(&chunk);
            let percent = total
                .filter(|&n| n > 0)
                .map(|n| (100 * written / n).min(100));
            if percent != last {
                let _ = progress.send(RemoteProgress::Downloading { percent });
                last = percent;
            }
        }
        output.flush().await.map_err(|e| e.to_string())?;
        drop(output);
        Ok::<_, String>((stage, temp, digest))
    };
    let (_stage, temp, digest) = tokio::select! {
        biased;
        () = cancelled => return Err("Download cancelled.".into()),
        result = receive => result?,
    };
    drop(registration);
    let _ = progress.send(RemoteProgress::Saving);
    let title: String = song
        .title
        .chars()
        .take(48)
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let hash = format!("{:x}", digest.finalize());
    let dest = root.join(format!(
        "Server - {} [{}].{}",
        title.trim(),
        &hash[..20],
        ext
    ));
    let verify_app = app.clone();
    let dest = tokio::task::spawn_blocking(move || -> Result<_, String> {
        // Validate the temporary audio before publishing it to the library.
        lofty::probe::Probe::open(temp.path())
            .and_then(|probe| probe.read())
            .map_err(|_| "Server returned invalid audio or denied the download.")?;
        if let Err(error) = temp.persist_noclobber(&dest) {
            if error.error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(error.error.to_string());
            }
            let authorized = crate::library_access::authorize(&verify_app, &dest, false)?;
            let mut existing = std::fs::File::open(authorized).map_err(|e| e.to_string())?;
            let mut check = Sha256::new();
            std::io::copy(&mut existing, &mut check).map_err(|e| e.to_string())?;
            if format!("{:x}", check.finalize()) != hash {
                return Err("A different file already uses this name.".into());
            }
        }
        Ok(dest)
    })
    .await
    .map_err(|e| e.to_string())??;
    let mut track = crate::commands::scan_file(app, dest.to_string_lossy().into_owned()).await?;
    if track.title == dest.file_stem().unwrap_or_default().to_string_lossy() {
        track.title = song.title;
    }
    if track.artist == "Unknown Artist" {
        if let Some(artist) = song.artist {
            track.artist = artist;
        }
    }
    if track.album == "Unknown Album" {
        if let Some(album) = song.album {
            track.album = album;
        }
    }
    Ok(track)
}

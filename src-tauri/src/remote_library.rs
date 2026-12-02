use reqwest::{redirect::Policy, Client, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Deserialize, Serialize)]
pub struct RemoteSong {
    title: String,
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

fn endpoint(server: &str) -> Result<Url, String> {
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
        .extend(["rest", "search3.view"]);
    Ok(url)
}

async fn search(server: &str, key: &str, query: &str) -> Result<Vec<RemoteSong>, String> {
    let url = endpoint(server)?;
    if key.trim().is_empty() || key.len() > 2048 || query.trim().is_empty() || query.len() > 512 {
        return Err("Enter an API key and a search of up to 512 bytes.".into());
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
            ("query", query.trim()),
            ("f", "json"),
            ("c", "orphetune"),
            ("v", "1.16.1"),
            ("artistCount", "0"),
            ("albumCount", "0"),
            ("songCount", "50"),
        ])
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
            Some(code) => format!("Music server error {code}."),
            None => "Music server rejected the search.".into(),
        });
    }
    let mut songs = result
        .results
        .ok_or("Music server omitted the search results.")?
        .song;
    songs.truncate(50);
    Ok(songs)
}

#[tauri::command]
pub async fn search_remote_library(
    app: tauri::AppHandle,
    server: String,
    key: String,
    query: String,
) -> Result<Vec<RemoteSong>, String> {
    crate::require_online(&app).await?;
    search(&server, &key, &query).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_server_subpath_and_restricts_credential_transport() {
        assert_eq!(
            endpoint("https://music.example/base/").unwrap().as_str(),
            "https://music.example/base/rest/search3.view"
        );
        assert!(endpoint("http://[::1]:4040").is_ok());
        for invalid in [
            "http://music.example",
            "https://user:pass@music.example",
            "https://music.example?apiKey=old",
            "https://music.example/#fragment",
        ] {
            assert!(endpoint(invalid).is_err());
        }
    }
}

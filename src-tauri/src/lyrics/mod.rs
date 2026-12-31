use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResult {
    pub synced: Option<String>,
    pub plain: Option<String>,
    pub instrumental: bool,
    pub timing_offset_ms: u64,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct LrclibResponse {
    pub instrumental: Option<bool>,
    pub plain_lyrics: Option<String>,
    pub synced_lyrics: Option<String>,
    pub duration: Option<f64>,
    artist_name: String,
    track_name: String,
}

const USER_AGENT: &str = "Orphetune/0.1 (https://github.com/Hozaifah47/Orphetune)";

fn select_match(items: Vec<LrclibResponse>, duration: f64, intro: f64) -> LyricsResult {
    let candidates = items.into_iter().filter_map(|item| {
        let length = item.duration?;
        let difference = (length - duration).abs();
        let after_intro = (length - (duration - intro)).abs();
        let timed = item
            .synced_lyrics
            .as_ref()
            .is_some_and(|text| !text.trim().is_empty());
        let instrumental = item.instrumental.unwrap_or(false);
        // Prefer timestamps for the complete recording, even when a shorter edition exists.
        let (rank, distance, offset) = if difference <= 2.0 && (timed || instrumental) {
            (0, difference, 0.0)
        } else if timed && intro > 0.0 && intro < duration && after_intro <= 2.0 {
            (1, after_intro, intro)
        } else if item.plain_lyrics.is_some() && difference <= (duration * 0.1).max(2.0) {
            (2, difference, 0.0)
        } else {
            return None;
        };
        Some((
            rank,
            distance,
            LyricsResult {
                synced: item.synced_lyrics.filter(|_| rank < 2 && timed),
                plain: item.plain_lyrics,
                instrumental,
                timing_offset_ms: (offset * 1000.0).round() as u64,
            },
        ))
    });
    candidates
        .min_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)))
        .map(|(_, _, result)| result)
        .unwrap_or_default()
}

pub async fn fetch_lyrics(
    artist: &str,
    title: &str,
    album: &str,
    duration_s: f64,
    intro_s: f64,
) -> Result<LyricsResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let get_url = "https://lrclib.net/api/get";
    let mut req = client
        .get(get_url)
        .query(&[("artist_name", artist), ("track_name", title)]);

    if !album.is_empty() && album != "Unknown Album" {
        req = req.query(&[("album_name", album)]);
    }

    if duration_s > 0.0 {
        req = req.query(&[("duration", &format!("{:.0}", duration_s))]);
    }

    let response = req.send().await.map_err(|e| e.to_string())?;
    if response.status() != reqwest::StatusCode::NOT_FOUND {
        let data = response
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json::<LrclibResponse>()
            .await
            .map_err(|e| e.to_string())?;
        return Ok(LyricsResult {
            synced: data.synced_lyrics,
            plain: data.plain_lyrics,
            instrumental: data.instrumental.unwrap_or(false),
            timing_offset_ms: 0,
        });
    }

    let search_url = "https://lrclib.net/api/search";
    let mut segments = title.split(['|', '｜']).map(str::trim);
    let first = segments.next().unwrap_or(title);
    let song = first.strip_suffix(" with lyrics").unwrap_or(first);
    let identities: Vec<_> = std::iter::once(artist)
        .chain(segments)
        .map(normalize)
        .collect();
    let search_res = client
        .get(search_url)
        .query(&[(
            "track_name",
            song.split_once(" (").map_or(song, |(base, _)| base),
        )])
        .send()
        .await
        .map_err(|e| format!("LRCLIB search request failed: {}", e))?;

    let items = search_res
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json::<Vec<LrclibResponse>>()
        .await
        .map_err(|e| e.to_string())?;
    let expected = normalize(song);
    let matches = items
        .into_iter()
        .filter(|item| {
            let performer = normalize(
                item.artist_name
                    .strip_suffix(" - Topic")
                    .unwrap_or(&item.artist_name),
            );
            !performer.is_empty()
                && identities.contains(&performer)
                && normalize(&item.track_name) == expected
        })
        .collect();
    Ok(select_match(matches, duration_s, intro_s))
}

fn normalize(name: &str) -> String {
    name.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[tauri::command]
pub async fn export_lyrics(app: tauri::AppHandle, text: String) -> Result<bool, String> {
    if text.len() > 2 * 1024 * 1024 {
        return Err("Lyrics exceed the 2 MiB export limit.".into());
    }
    crate::commands::save_text_file(app, "lyrics.lrc", "lrc", &text)
}

#[tauri::command]
pub async fn local_lyrics(app: tauri::AppHandle, path: String) -> Result<Option<String>, String> {
    let audio = crate::library_access::authorize(&app, std::path::Path::new(&path), false)?;
    tauri::async_runtime::spawn_blocking(move || read_local_lyrics(&audio))
        .await
        .map_err(|e| e.to_string())?
}

fn read_local_lyrics(audio: &std::path::Path) -> Result<Option<String>, String> {
    use lofty::file::TaggedFileExt;
    use std::io::Read;
    const LIMIT: u64 = 524288;
    let sibling = audio.with_extension("lrc");
    if std::fs::symlink_metadata(&sibling).is_ok_and(|m| m.is_file() && m.len() <= LIMIT) {
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        if let Ok(file) = options.open(&sibling) {
            let mut text = String::new();
            if file.metadata().is_ok_and(|m| m.is_file())
                && file.take(LIMIT + 1).read_to_string(&mut text).is_ok()
                && text.len() <= LIMIT as usize
                && !text.trim().is_empty()
            {
                return Ok(Some(text));
            }
        }
    }
    let tagged = lofty::read_from_path(audio).map_err(|e| e.to_string())?;
    Ok(tagged
        .tags()
        .iter()
        .find_map(|tag| tag.get_string(&lofty::tag::ItemKey::Lyrics))
        .filter(|s| !s.trim().is_empty() && s.len() <= LIMIT as usize)
        .map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(seconds: f64, timed: bool) -> LrclibResponse {
        LrclibResponse {
            artist_name: "Artist".into(),
            track_name: "Song".into(),
            duration: Some(seconds),
            plain_lyrics: Some("line".into()),
            synced_lyrics: timed.then(|| "[00:03]line".into()),
            instrumental: None,
        }
    }

    #[test]
    fn aligns_only_the_matching_edition() {
        let full = select_match(
            vec![candidate(115.0, true), candidate(121.0, true)],
            120.0,
            5.0,
        );
        assert_eq!(full.timing_offset_ms, 0);
        assert!(full.synced.is_some());
        let short = select_match(
            vec![candidate(120.0, false), candidate(115.0, true)],
            120.0,
            5.25,
        );
        assert_eq!(short.timing_offset_ms, 5250);
        assert!(short.synced.is_some());
        let unrelated = select_match(vec![candidate(110.0, true)], 120.0, 5.0);
        assert!(unrelated.synced.is_none());
        assert!(unrelated.plain.is_some());
        assert!(select_match(vec![candidate(115.0, true)], 120.0, 0.0)
            .synced
            .is_none());
    }

    #[tokio::test]
    #[ignore = "requires live LRCLIB access"]
    async fn matches_downloads_with_uploader_metadata() {
        let timed = fetch_lyrics("Saregama Ghazal", "Yeh Dil Ye Pagal Dil Mera (Awargi) | Shaam-E-Ghazal | Ghulam Ali | Mohsin Naqvi | Romantic Ghazal", "", 418.536, 6.86).await.unwrap();
        assert!(timed.synced.is_some());
        let jagjit = fetch_lyrics("Saregama Music", "Kal Chaudhvin Ki Raat Thi with lyrics | कल चौदहवीं की रात थी | Jagjit Singh | Duniya Jise Kahte Hain", "", 391.128, 5.0).await.unwrap();
        assert_eq!(timed.timing_offset_ms, 0);
        assert!(jagjit.synced.is_some());
        assert_eq!(jagjit.timing_offset_ms, 5000);
    }
}

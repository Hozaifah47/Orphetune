use std::{path::Path, process::Stdio, time::Duration};
use tokio::process::Command;

// Relative loudness in 50 ms frames for two verified spoken promos.
// The signatures contain no samples, filenames, or track identifiers.
const GIFT: &[u8] = &[
    36, 36, 36, 17, 2, 0, 1, 5, 11, 27, 16, 6, 17, 10, 5, 6, 24, 18, 2, 9, 15, 7, 9, 22, 31, 25, 8,
    24, 23, 4, 5, 8, 14, 30, 31, 23, 14, 18, 29, 35, 36, 28, 31, 36, 36, 36, 36, 36, 36, 36, 36,
    36, 28, 4, 2, 7, 5, 9, 12, 8, 8, 7, 7, 12, 22, 8, 6, 13, 19, 29, 21, 20, 21, 30, 36, 36, 36,
    36, 36, 36, 36, 36,
];
const PHONE: &[u8] = &[
    16, 6, 9, 8, 9, 7, 8, 12, 19, 11, 8, 10, 23, 33, 20, 12, 7, 11, 6, 8, 8, 10, 12, 10, 8, 9, 8,
    20, 7, 8, 9, 11, 6, 7, 11, 10, 8, 8, 10, 9, 10, 18, 21, 22, 9, 6, 9, 18, 13, 9, 8, 6, 15, 19,
    12, 4, 8, 10, 17, 15, 23, 23, 28, 13, 7, 8, 6, 6, 10, 12, 6, 0, 4, 13, 19, 2, 6, 9, 5, 6, 7,
    12, 18, 14, 13, 6, 7, 6, 6, 9, 16, 5, 8, 22, 8, 6, 11, 14, 17, 21, 18, 15, 16, 17, 15, 11, 6,
    6, 8, 14, 13, 7, 8, 14, 18, 13, 4, 4, 6, 8, 21, 6, 6, 6, 10, 13, 16, 17, 25, 36, 36, 36, 36,
    36,
];

fn match_intro(pcm: &[u8]) -> Option<f64> {
    let power: Vec<f64> = pcm
        .as_chunks::<160>()
        .0
        .iter()
        .map(|frame| {
            frame
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| {
                    let sample = i16::from_le_bytes(*pair) as f64;
                    sample * sample
                })
                .sum()
        })
        .collect();
    let mut best_error = 9.0;
    let mut end = None;
    for signature in [GIFT, PHONE] {
        // Allow up to half a second of encoder padding. Require a quiet tail.
        for shift in 0..=50 {
            let stop = shift + signature.len() * 5;
            let Some(candidate) = power.get(shift..stop) else {
                break;
            };
            let frames = || {
                candidate
                    .as_chunks::<5>()
                    .0
                    .iter()
                    .map(|f| f.iter().sum::<f64>())
            };
            let peak = frames().fold(0.0, f64::max);
            if peak == 0.0 || candidate.iter().rev().take(20).sum::<f64>() > peak * 0.004 {
                continue;
            }
            let error = frames()
                .zip(signature)
                .map(|(energy, &expected)| {
                    let db = (-10.0 * (energy / peak).log10()).min(36.0);
                    (db - f64::from(expected)).powi(2)
                })
                .sum::<f64>()
                / signature.len() as f64;
            if error < best_error {
                best_error = error;
                let gap = power[stop..]
                    .iter()
                    .take(90)
                    .take_while(|&&p| p < peak * 0.00002)
                    .count();
                end = Some((stop + gap) as f64 / 100.0);
            }
        }
    }
    end
}

#[tauri::command]
pub async fn local_intro(app: tauri::AppHandle, path: String) -> Result<f64, String> {
    let path = crate::library_access::authorize(&app, Path::new(&path), false)?;
    let mut command = Command::new(super::resolve_sidecar_path("ffmpeg")?);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mp3,mov,mp4,m4a,3gp,3g2,mj2,ogg,flac,matroska,webm,wav,aac",
            "-i",
        ])
        .arg(path)
        .args([
            "-map", "0:a:0", "-t", "8", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1",
        ]);
    let output = tokio::time::timeout(Duration::from_secs(2), command.output())
        .await
        .map_err(|_| "Intro analysis timed out")?
        .map_err(|e| e.to_string())?;
    if !output.status.success() || output.stdout.len() < 64000 {
        return Err("Could not read the opening audio.".into());
    }
    Ok(match_intro(&output.stdout).unwrap_or(0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn envelope(levels: &[u8]) -> Vec<u8> {
        levels
            .iter()
            .flat_map(|&db| {
                let sample = (5000.0 * 10_f64.powf(-f64::from(db) / 20.0)) as i16;
                sample.to_le_bytes().repeat(400)
            })
            .collect()
    }

    #[test]
    fn matches_at_reduced_gain_with_encoder_padding() {
        for signature in [GIFT, PHONE] {
            let mut pcm = vec![0; 19 * 160];
            pcm.extend(envelope(signature));
            pcm.extend(envelope(&[3; 10]));
            assert_eq!(
                match_intro(&pcm),
                Some((signature.len() * 5 + 19) as f64 / 100.0)
            );
        }
    }

    #[test]
    fn rejects_silence_partial_matches_and_unrelated_openings() {
        assert_eq!(match_intro(&[0; 128000]), None);
        assert_eq!(match_intro(&envelope(&GIFT[..70])), None);
        let mut levels = PHONE.to_vec();
        levels[..100].reverse();
        assert_eq!(match_intro(&envelope(&levels)), None);
        let mut levels = GIFT.to_vec();
        levels.extend([0; 10]);
        levels[78..82].fill(0);
        assert_eq!(match_intro(&envelope(&levels)), None);
    }
}

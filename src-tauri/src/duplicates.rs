use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs::File, io, path::PathBuf};

#[derive(Default, Serialize)]
pub struct DuplicateFiles {
    groups: Vec<Vec<PathBuf>>,
    skipped: usize,
}

fn fingerprint(path: &PathBuf) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(hash.finalize().into())
}

fn compare(paths: impl Iterator<Item = Result<PathBuf, String>>) -> DuplicateFiles {
    let mut result = DuplicateFiles::default();
    let mut sizes = HashMap::<u64, Vec<PathBuf>>::new();
    for path in paths {
        match path
            .ok()
            .and_then(|p| p.metadata().ok().map(|m| (m.len(), p)))
        {
            Some((size, path)) => sizes.entry(size).or_default().push(path),
            None => result.skipped += 1,
        }
    }
    for mut candidates in sizes.into_values() {
        candidates.sort_unstable();
        candidates.dedup();
        if candidates.len() < 2 {
            continue;
        }
        let mut matches = HashMap::<_, Vec<PathBuf>>::new();
        for path in candidates {
            match fingerprint(&path) {
                Ok(hash) => matches.entry(hash).or_default().push(path),
                Err(_) => result.skipped += 1,
            }
        }
        result
            .groups
            .extend(matches.into_values().filter(|g| g.len() > 1));
    }
    result.groups.sort_unstable();
    result
}

#[tauri::command]
pub async fn find_duplicate_files(
    app: tauri::AppHandle,
    paths: Vec<PathBuf>,
) -> Result<DuplicateFiles, String> {
    tokio::task::spawn_blocking(move || {
        compare(
            paths
                .iter()
                .map(|p| crate::library_access::authorize(&app, p, false)),
        )
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_only_matching_bytes_at_distinct_paths() {
        let dir = tempfile::tempdir().unwrap();
        let paths = ["a", "b", "c", "d"].map(|name| dir.path().join(name));
        for (path, bytes) in paths.iter().zip([&b"abc"[..], b"abc", b"abd", b"longer"]) {
            std::fs::write(path, bytes).unwrap();
        }
        let inputs = paths
            .iter()
            .cloned()
            .map(Ok)
            .chain([Ok(paths[0].clone()), Err("Unavailable".into())]);
        let result = compare(inputs);
        assert_eq!(result.groups, vec![paths[..2].to_vec()]);
        assert_eq!(result.skipped, 1);
    }
}

import { invoke } from "@tauri-apps/api/core";
import Database from "@tauri-apps/plugin-sql";

import type { ScannedTrack } from "./tauriCommands";

let db: Promise<Database> | null = null;

export function getDb(): Promise<Database> {
  db ??= Database.load("sqlite:orphetune.db").catch((error: unknown) => {
    db = null;
    throw error;
  });
  return db;
}

// ─── Tracks ──────────────────────────────────────────────────────────

export interface TrackRow {
  id: number;
  path: string;
  mtime: number;
  size: number;
  title: string;
  artist: string;
  album: string;
  genre?: string | null;
  disc_no?: number | null;
  track_no: number | null;
  duration_ms: number;
  format: string;
  cover_path: string | null;
}

export function upsertTrack(track: ScannedTrack): Promise<void> {
  return upsertTracks([track]);
}

export async function upsertTracks(tracks: ScannedTrack[]): Promise<void> {
  if (tracks.length === 0) return;
  const values = tracks.flatMap(t => [
    t.path, t.mtime, t.size, t.title, t.artist, t.album,
    t.genre ?? null, t.discNo ?? null, t.trackNo, t.durationMs, t.format, t.coverPath,
  ]);
  const placeholders = tracks.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
  const d = await getDb();
  await d.execute(
    `INSERT INTO tracks (path, mtime, size, title, artist, album, genre, disc_no, track_no, duration_ms, format, cover_path)
     VALUES ${placeholders}
     ON CONFLICT(path) DO UPDATE SET
       mtime = excluded.mtime,
       size = excluded.size,
       title = excluded.title,
       artist = excluded.artist,
       album = excluded.album,
       genre = excluded.genre, disc_no = excluded.disc_no,
       track_no = excluded.track_no,
       duration_ms = excluded.duration_ms,
       format = excluded.format,
       cover_path = COALESCE(excluded.cover_path, tracks.cover_path)`,
    values,
  );
}

export async function saveDownload(track: ScannedTrack): Promise<void> {
  await upsertTrack(track);
  const database = await getDb();
  await database.execute(
    `INSERT INTO playlists(name, system_key) VALUES ('Downloads', 'downloads')
     ON CONFLICT(system_key) DO UPDATE SET updated_at = unixepoch()`,
  );
  await database.execute(
    `INSERT INTO playlist_tracks(playlist_id, track_id, position)
     SELECT p.id, t.id,
       (SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_tracks WHERE playlist_id = p.id)
     FROM playlists p JOIN tracks t ON t.path = $1
     WHERE p.system_key = 'downloads'
     ON CONFLICT(playlist_id, track_id) DO NOTHING`,
    [track.path],
  );
}

async function folderPrefixes(): Promise<string> {
  const folders = await invoke<string[]>("library_folders");
  return JSON.stringify(folders.map(path => path + (path.startsWith("/") ? "/" : "\\")));
}

const inLibrary = "EXISTS (SELECT 1 FROM json_each(?) AS folder WHERE instr(tracks.path, folder.value) = 1)";

export async function getAllTracks(): Promise<TrackRow[]> {
  const d = await getDb();
  return d.select<TrackRow[]>(
    `SELECT * FROM catalog_tracks AS tracks WHERE ${inLibrary} ORDER BY artist, album, disc_no, track_no, title`, [await folderPrefixes()],
  );
}

export async function getKnownFiles(): Promise<
  { path: string; mtime: number; size: number }[]
> {
  const d = await getDb();
  return d.select("SELECT path, mtime, size FROM tracks");
}

export async function searchTracks(query: string): Promise<TrackRow[]> {
  const d = await getDb();
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 12);
  if (!words.length) return [];
  const conditions = words.map(() => "instr(lower(title || ' ' || artist || ' ' || album || ' ' || coalesce(genre,'')), lower(?)) > 0");
  return d.select<TrackRow[]>(
    `SELECT * FROM catalog_tracks AS tracks WHERE ${inLibrary} AND ${conditions.join(" AND ")}
     ORDER BY title = ? COLLATE NOCASE DESC, artist, album, track_no, title LIMIT 100`,
    [await folderPrefixes(), ...words, query.trim()],
  );
}

export async function updateAlbumCover(artist: string, album: string, path: string): Promise<void> {
  const database = await getDb();
  await database.execute(
    "UPDATE tracks SET cover_path = $1 WHERE artist = $2 AND album = $3 AND cover_path IS NULL",
    [path, artist, album],
  );
}

// ─── Playlists ───────────────────────────────────────────────────────

export interface PlaylistRow {
  system_key: string | null;
  smart_rule: string | null;
  id: number;
  name: string;
  created_at: number;
  updated_at: number;
}

export async function radioNeighbors(seed: number | string): Promise<Map<number, number>> {
  const db = await getDb();
  const predicate = typeof seed === "number" ? "t.id = $1" : "t.artist = $1";
  const rows = await db.select<{track_id:number; lists:number}[]>(
    `WITH seed_lists AS (
       SELECT DISTINCT pt.playlist_id FROM playlist_tracks pt
       JOIN catalog_tracks t ON t.id=pt.track_id JOIN playlists p ON p.id=pt.playlist_id
       WHERE p.system_key IS NULL AND p.smart_rule IS NULL AND ${predicate}
     )
     SELECT pt.track_id, COUNT(*) AS lists FROM playlist_tracks pt
     JOIN seed_lists s ON s.playlist_id=pt.playlist_id GROUP BY pt.track_id`, [seed]);
  return new Map(rows.map(row => [row.track_id,row.lists]));
}

export async function getAllPlaylists(): Promise<PlaylistRow[]> {
  const d = await getDb();
  return d.select<PlaylistRow[]>(
    "SELECT * FROM playlists ORDER BY updated_at DESC",
  );
}

export async function createPlaylist(name: string, rule: string | null = null): Promise<number> {
  const d = await getDb();
  const result = await d.execute(
    "INSERT INTO playlists (name, smart_rule) VALUES ($1, $2)",
    [name, rule],
  );
  return result.lastInsertId ?? 0;
}

export async function renamePlaylist(
  id: number,
  name: string,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    "UPDATE playlists SET name = $1, updated_at = unixepoch() WHERE id = $2",
    [name, id],
  );
}

export async function deletePlaylist(id: number): Promise<void> {
  const d = await getDb();
  await d.execute("DELETE FROM playlists WHERE id = $1", [id]);
}

export async function getPlaylistTracks(
  playlistId: number,
): Promise<TrackRow[]> {
  const d = await getDb();
  return d.select<TrackRow[]>(
    `SELECT t.* FROM catalog_tracks t
     JOIN playlist_tracks pt ON pt.track_id = t.id
     WHERE pt.playlist_id = $1
     ORDER BY pt.position, pt.id`,
    [playlistId],
  );
}

export async function addTrackToPlaylist(
  playlistId: number,
  trackId: number,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    `INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position)
     SELECT $1, $2, COALESCE(MAX(position), -1) + 1 FROM playlist_tracks WHERE playlist_id = $1`,
    [playlistId, trackId],
  );
  await d.execute(
    "UPDATE playlists SET updated_at = unixepoch() WHERE id = $1",
    [playlistId],
  );
}

export async function removeTrackFromPlaylist(
  playlistId: number,
  trackId: number,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    "DELETE FROM playlist_tracks WHERE playlist_id = $1 AND track_id = $2",
    [playlistId, trackId],
  );
}

export async function reorderPlaylistTracks(
  playlistId: number,
  trackIds: number[],
): Promise<void> {
  const d = await getDb();
  await d.execute(
    `UPDATE playlist_tracks AS pt SET position = ordered.key
     FROM json_each($1) AS ordered
     WHERE pt.playlist_id = $2 AND pt.track_id = ordered.value`,
    [JSON.stringify(trackIds), playlistId],
  );
}

// ─── Settings ────────────────────────────────────────────────────────

export async function getSetting(key: string): Promise<string | null> {
  const d = await getDb();
  const rows = await d.select<{ value: string }[]>(
    "SELECT value FROM settings WHERE key = $1",
    [key],
  );
  return rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const d = await getDb();
  await d.execute(
    `INSERT INTO settings (key, value) VALUES ($1, $2)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}

// ─── Lyrics Cache ────────────────────────────────────────────────────

export interface LyricsRow {
  track_id: number;
  synced: string | null;
  plain: string | null;
  instrumental: number;
  fetched_at: number;
}

export async function getCachedLyrics(
  trackId: number,
): Promise<LyricsRow | null> {
  const d = await getDb();
  const rows = await d.select<LyricsRow[]>(
    "SELECT * FROM lyrics_cache WHERE track_id = $1",
    [trackId],
  );
  return rows[0] ?? null;
}

export async function saveLyrics(
  trackId: number,
  data: {
    synced: string | null;
    plain: string | null;
    instrumental: boolean;
  },
): Promise<void> {
  const d = await getDb();
  await d.execute(
    `INSERT INTO lyrics_cache (track_id, synced, plain, instrumental, fetched_at)
     VALUES ($1, $2, $3, $4, unixepoch())
     ON CONFLICT(track_id) DO UPDATE SET
       synced = excluded.synced,
       plain = excluded.plain,
       instrumental = excluded.instrumental,
       fetched_at = unixepoch()`,
    [trackId, data.synced, data.plain, data.instrumental ? 1 : 0],
  );
}

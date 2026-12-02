import { useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";

import { saveDownload } from "@/services/db";
import type { ScannedTrack } from "@/services/tauriCommands";
import { useLibraryStore, usePlayerStore, usePlaylistStore } from "@/stores";

interface Song { id: string; suffix: string | null; title: string; artist: string | null; album: string | null }

export function RemoteLibrarySettings() {
  const [server, setServer] = useState("");
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("");
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = "block w-full border border-non-text/50 bg-bg-light p-2 font-mono text-white focus-visible:outline-bright-red";

  const [transfer, setTransfer] = useState("");
  async function saveAndPlay(song: Song) {
    if (busy) return;
    setBusy(true);
    setError("");
    const previousPlayer = usePlayerStore.getState();
    setTransfer("Preparing download…");
    try {
      if (!useLibraryStore.getState().libraryPath) await useLibraryStore.getState().pickFolder(true);
      const directory = useLibraryStore.getState().libraryPath;
      if (!directory) {setTransfer(""); return;}
      setTransfer("Downloading " + song.title);
      const progress = new Channel<number | null>();
      progress.onmessage = percent => setTransfer("Downloading " + song.title + (percent === null ? "" : " · " + percent + "%"));
      const track = await invoke<ScannedTrack>("save_remote_song", {server,key,song,directory,progress});
      await saveDownload(track);
      await Promise.all([useLibraryStore.getState().loadTracks(), usePlaylistStore.getState().loadPlaylists()]);
      const saved = useLibraryStore.getState().tracks.find(t => t.path === track.path);
      if (!saved) throw new Error("Track saved. Rescan the library to play it.");
      setTransfer("Saved to Downloads");
      const player = usePlayerStore.getState();
      if (player.currentTrack?.id === previousPlayer.currentTrack?.id && player.isPlaying === previousPlayer.isPlaying) {
        await player.playTrack(saved, [saved]);
      }
    } catch (reason) { setError(String(reason)); setTransfer(""); }
    finally { setBusy(false); }
  }

  async function search(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setSongs(null);
    setTransfer("");
    try { setSongs(await invoke<Song[]>("search_remote_library", {server, key, query})); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <details>
    <summary className="cursor-pointer font-semibold">Self-hosted music library</summary>
    <p className="my-2 text-xs text-muted">Search songs on an OpenSubsonic server with API key authentication. Your key is kept only while these settings are open.</p>
    <form onSubmit={search} onChange={() => {setSongs(null); setError("");}}>
      <fieldset disabled={busy} className="space-y-2">
        <label className="block">Server URL<input type="url" required value={server} onChange={e => setServer(e.target.value)} className={input}/></label>
        <label className="block">Server API key<input type="password" autoComplete="off" required value={key} onChange={e => setKey(e.target.value)} className={input}/></label>
        <label className="block">Song search<input required maxLength={512} value={query} onChange={e => setQuery(e.target.value)} className={input}/></label>
        <button className="text-bright-red" type="submit">{busy && !transfer ? "Searching server…" : "Search music server"}</button>
      </fieldset>
    </form>
    <p role="status" className="text-xs text-muted">{transfer}</p>
    {error && <p role="alert" className="text-bright-red">{error}</p>}
    {songs && <><p role="status" className="py-1 text-xs text-muted">{songs.length === 50 ? "Showing the first 50 songs" : songs.length ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : "No matching songs"}</p>
      <ul className="max-h-64 overflow-y-auto">{songs.map(song => <li key={song.id} className="py-1">{song.title}
        {song.suffix && /^(mp3|m4a|flac|ogg|opus|aiff?|wav)$/i.test(song.suffix) && <button type="button" disabled={busy} className="ml-3 text-xs text-bright-red" aria-label={`Save and play ${song.title}`} onClick={() => void saveAndPlay(song)}>Save and play</button>}
        <span className="block text-xs text-muted">{[song.artist,song.album].filter(Boolean).join(" · ")}</span></li>)}</ul></>}
  </details>;
}

import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useRemoteTransfer, saveAndPlay, type Song } from "@/stores/remoteTransfer";
import { useAppStore } from "@/stores/appStore";
import { RemoteTransferStatus } from "../search/RemoteTransferStatus";

export function RemoteLibrarySettings() {
  const [server, setServer] = useState("");
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("");
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = "block w-full border border-non-text/50 bg-bg-light p-2 font-mono text-white focus-visible:outline-bright-red";

  const transferring = useRemoteTransfer(s => s.active);
  async function search(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setSongs(null);
    try { setSongs(await invoke<Song[]>("search_remote_library", {server, key, query})); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <details>
    <summary className="cursor-pointer font-semibold">Self-hosted music library</summary>
    <p className="my-2 text-xs text-muted">Search songs on an OpenSubsonic server with API key authentication. Your key is kept only while these settings are open.</p>
    <form onSubmit={search} onChange={() => {setSongs(null); setError("");}}>
      <fieldset disabled={busy || transferring} className="space-y-2">
        <label className="block">Server URL<input type="url" required value={server} onChange={e => setServer(e.target.value)} className={input}/></label>
        <label className="block">Server API key<input type="password" autoComplete="off" required value={key} onChange={e => setKey(e.target.value)} className={input}/></label>
        <label className="block">Song search<input required maxLength={512} value={query} onChange={e => setQuery(e.target.value)} className={input}/></label>
        <button className="text-bright-red" type="submit">{busy ? "Searching server…" : "Search music server"}</button>
      </fieldset>
    </form>
    <RemoteTransferStatus />
    {transferring && <button type="button" className="text-xs text-bright-red" onClick={() => useAppStore.getState().setView("downloads")}>Open download activity</button>}
    {error && <p role="alert" className="text-bright-red">{error}</p>}
    {songs && <><p role="status" className="py-1 text-xs text-muted">{songs.length === 50 ? "Showing the first 50 songs" : songs.length ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : "No matching songs"}</p>
      <ul className="max-h-64 overflow-y-auto">{songs.map(song => <li key={song.id} className="py-1">{song.title}
        {song.suffix && /^(mp3|m4a|flac|ogg|opus|aiff?|wav)$/i.test(song.suffix) && <button type="button" disabled={busy || transferring} className="ml-3 text-xs text-bright-red" aria-label={`Save and play ${song.title}`} onClick={() => void saveAndPlay(server, key, song)}>Save and play</button>}
        <span className="block text-xs text-muted">{[song.artist,song.album].filter(Boolean).join(" · ")}</span></li>)}</ul></>}
  </details>;
}

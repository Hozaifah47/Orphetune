import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Song { title: string; artist: string | null; album: string | null }

export function RemoteLibrarySettings() {
  const [server, setServer] = useState("");
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("");
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = "block w-full border border-non-text/50 bg-bg-light p-2 font-mono text-white focus-visible:outline-bright-red";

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
      <fieldset disabled={busy} className="space-y-2">
        <label className="block">Server URL<input type="url" required value={server} onChange={e => setServer(e.target.value)} className={input}/></label>
        <label className="block">Server API key<input type="password" autoComplete="off" required value={key} onChange={e => setKey(e.target.value)} className={input}/></label>
        <label className="block">Song search<input required maxLength={512} value={query} onChange={e => setQuery(e.target.value)} className={input}/></label>
        <button className="text-bright-red" type="submit">{busy ? "Searching server…" : "Search music server"}</button>
      </fieldset>
    </form>
    {error && <p role="alert" className="text-bright-red">{error}</p>}
    {songs && <><p role="status" className="py-1 text-xs text-muted">{songs.length === 50 ? "Showing the first 50 songs" : songs.length ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : "No matching songs"}</p>
      <ul className="max-h-64 overflow-y-auto">{songs.map((song, i) => <li key={i} className="py-1">{song.title}
        <span className="block text-xs text-muted">{[song.artist,song.album].filter(Boolean).join(" · ")}</span></li>)}</ul></>}
  </details>;
}

import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useRemoteTransfer, saveAndPlay, type Song } from "@/stores/remoteTransfer";
import { useAppStore } from "@/stores/appStore";
import { RemoteTransferStatus } from "../search/RemoteTransferStatus";

interface Playlist { id: string; name: string }

export function RemoteLibrarySettings() {
  const [server, setServer] = useState("");
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("");
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);
  const [selected, setSelected] = useState<Playlist | null>(null);
  const [limit, setLimit] = useState(50);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = "block w-full border border-non-text/50 bg-bg-light p-2 font-mono text-white focus-visible:outline-bright-red";

  const transferring = useRemoteTransfer(s => s.active);
  async function browse(action: "search" | "list" | Playlist) {
    if (busy || transferring) return;
    setBusy(true);
    setError("");
    setSongs(null);
    setSelected(null);
    setLimit(50);
    try {
      const auth = { server, key };
      if (action === "list") {
        setPlaylists(await invoke<Playlist[]>("list_remote_playlists", auth));
      } else if (action === "search") {
        setPlaylists(null);
        setSongs(await invoke<Song[]>("search_remote_library", {...auth, query}));
      } else {
        const entries = await invoke<Song[]>("open_remote_playlist", {...auth, id:action.id});
        setSelected(action);
        setSongs(entries);
      }
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <details>
    <summary className="cursor-pointer font-semibold">Self-hosted music library</summary>
    <p className="my-2 text-xs text-muted">Search songs on an OpenSubsonic server with API key authentication. Your key is kept only while these settings are open.</p>
    <form onSubmit={event => {event.preventDefault(); void browse("search");}} onChange={() => {setSongs(null); setSelected(null); setPlaylists(null); setError("");}}>
      <fieldset disabled={busy || transferring} className="space-y-2">
        <label className="block">Server URL<input type="url" required value={server} onChange={e => setServer(e.target.value)} className={input}/></label>
        <label className="block">Server API key<input type="password" autoComplete="off" required value={key} onChange={e => setKey(e.target.value)} className={input}/></label>
        <label className="block">Song search<input required maxLength={512} value={query} onChange={e => setQuery(e.target.value)} className={input}/></label>
        <button className="text-bright-red" type="submit">Search music server</button>
        <button type="button" disabled={!server.trim() || !key.trim()} onClick={() => void browse("list")} className="ml-4 text-bright-red">Browse server playlists</button>
      </fieldset>
    </form>
    <RemoteTransferStatus />
    {transferring && <button type="button" className="text-xs text-bright-red" onClick={() => useAppStore.getState().setView("downloads")}>Open download activity</button>}
    {error && <p role="alert" className="text-bright-red">{error}</p>}
    {busy && <p role="status" className="text-xs text-muted">Loading from server…</p>}
    {playlists && !selected && <div className="max-h-64 overflow-y-auto">
      {playlists.length === 0 && <p role="status">No server playlists</p>}
      {playlists.map(list => <button key={list.id} disabled={busy || transferring} onClick={() => void browse(list)} className="block w-full break-words py-1 text-left text-bright-red">{list.name}</button>)}
    </div>}
    {selected && <div className="mt-2"><button type="button" onClick={() => {setSongs(null); setSelected(null);}} className="text-xs text-bright-red">Back to server playlists</button><h3>{selected.name}</h3></div>}
    {songs && <><p role="status" className="py-1 text-xs text-muted">{!selected && songs.length === 50 ? "Showing the first 50 songs" : songs.length ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : selected ? "Empty playlist" : "No matching songs"}</p>
      <ul className="max-h-64 overflow-y-auto">{songs.slice(0,limit).map((song, index) => <li key={index + ":" + song.id} className="py-1">{song.title}
        {song.suffix && /^(mp3|m4a|flac|ogg|opus|aiff?|wav)$/i.test(song.suffix) && <button type="button" disabled={busy || transferring} className="ml-3 text-xs text-bright-red" aria-label={`Save and play ${song.title}`} onClick={() => void saveAndPlay(server, key, song)}>Save and play</button>}
        <span className="block text-xs text-muted">{[song.artist,song.album].filter(Boolean).join(" · ")}</span></li>)}</ul>
      {songs.length > limit && <button className="text-bright-red" onClick={() => setLimit(n => n + 50)}>Show more tracks</button>}</>}
  </details>;
}

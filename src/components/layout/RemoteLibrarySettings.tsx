import { formatDuration } from "../player/Scrubber";
import { playServerStream, usePlayerStore } from "@/stores/playerStore";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useRemoteTransfer, saveAndPlay, type Song } from "@/stores/remoteTransfer";
import { useAppStore } from "@/stores/appStore";
import { RemoteTransferStatus } from "../search/RemoteTransferStatus";

interface Playlist { id: string; name: string; owner?: string | null }
interface PlaylistContents { name: string; owner: string | null; entry: Song[] }

export function RemoteLibrarySettings() {
  const [server, setServer] = useState("");
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("");
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);
  const [resumeMs, setResumeMs] = useState<number | null>(null);
  const [selected, setSelected] = useState<Playlist | null>(null);
  const [adding, setAdding] = useState<{song: Song; targets: Playlist[]} | null>(null);
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(50);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = "block w-full border border-non-text/50 bg-bg-light p-2 font-mono text-white focus-visible:outline-bright-red";

  const transferring = useRemoteTransfer(s => s.active);
  const source = useRemoteTransfer(s => s.source);
  const playingPath = usePlayerStore(s => s.currentTrack?.path);
  async function sendPosition() {
    const player = usePlayerStore.getState();
    if (busy || !source || source.server !== server.trim() || source.path !== player.currentTrack?.path) return;
    const positionMs = Math.round(player.currentTime * 1000);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await invoke("send_remote_position", {server, key, songId:source.songId, positionMs});
      setNotice("Sent playback position " + formatDuration(positionMs / 1000) + " to the server.");
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  async function stream(song: Song) {
    if (busy || transferring) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const url = await invoke<string>("open_remote_stream", {server, key, id:song.id});
      const path = await playServerStream(url, song, resumeMs === null ? undefined : resumeMs / 1000);
      useRemoteTransfer.setState({source:{server:server.trim(), songId:song.id, path}});
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function controlJukebox(action: "status" | "start" | "stop" | "add", song?:Song) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const status = await invoke<{playing:boolean; position:number | null}>("jukebox", {server, key, action, id:song?.id});
      setNotice((song ? "Queued " + song.title + ". " : "") + (status.playing ? "Server jukebox playing" : "Server jukebox stopped") +
        (status.position == null ? "." : " · " + formatDuration(status.position)));
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function loadPlaylist(list: Playlist) {
    const {name, owner, entry} = await invoke<PlaylistContents>("open_remote_playlist", {server, key, id:list.id});
    const updated = {id:list.id, name, owner};
    setSelected(updated);
    setPlaylists(previous => previous?.map(item => item.id === list.id ? updated : item) ?? null);
    setSongs(entry);
  }

  async function refreshPlaylist() {
    if (!selected || busy || transferring) return;
    setBusy(true);
    setAdding(null);
    setNotice("");
    setError("");
    try {
      await loadPlaylist(selected);
      setNotice("Playlist refreshed.");
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function browse(action: "search" | "list" | "handoff" | Playlist) {
    if (busy || transferring) return;
    setBusy(true);
    setError("");
    setSongs(null);
    setSelected(null);
    setLimit(50);
    setResumeMs(null);
    setAdding(null);
    setNotice("");
    try {
      const auth = { server, key };
      if (action === "handoff") {
        setPlaylists(null);
        const handoff = await invoke<{song: Song; position_ms: number} | null>("remote_handoff", auth);
        if (handoff) {
          setSongs([handoff.song]);
          setResumeMs(handoff.position_ms);
          setNotice("Server playback position: " + formatDuration(handoff.position_ms / 1000));
        } else { setNotice("No current song in the server queue."); }
      } else if (action === "list") {
        setPlaylists(await invoke<Playlist[]>("list_remote_playlists", auth));
      } else if (action === "search") {
        setPlaylists(null);
        setSongs(await invoke<Song[]>("search_remote_library", {...auth, query}));
      } else {
        await loadPlaylist(action);
      }
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function chooseDestination(song: Song) {
    setBusy(true);
    setError("");
    setNotice("");
    setAdding(null);
    try {
      const targets = await invoke<Playlist[]>("list_remote_playlists", {server, key});
      setAdding({song, targets});
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function append(target: Playlist) {
    if (!adding || busy) return;
    setBusy(true);
    setError("");
    try {
      await invoke("append_remote_song", {server, key, playlistId:target.id, songId:adding.song.id});
      setNotice(`Added ${adding.song.title} to ${target.name}.`);
      if (target.id === selected?.id) {
        try { await loadPlaylist(target); }
        catch { setError("Playlist saved. Refresh to see the updated track list."); }
      }
    } catch (reason) { setError(String(reason) + " Check the server playlist before retrying."); }
    finally { setAdding(null); setBusy(false); }
  }

  return <details>
    <summary className="cursor-pointer font-semibold">Self-hosted music library</summary>
    <p className="my-2 text-xs text-muted">Search songs on an OpenSubsonic server with API key authentication. Your key is kept only while these settings are open.</p>
    <form onSubmit={event => {event.preventDefault(); void browse("search");}} onChange={() => {setSongs(null); setSelected(null); setPlaylists(null); setAdding(null); setNotice(""); setError("");}}>
      <fieldset disabled={busy || transferring} className="space-y-2">
        <label className="block">Server URL<input type="url" required value={server} onChange={e => setServer(e.target.value)} className={input}/></label>
        <label className="block">Server API key<input type="password" autoComplete="off" required value={key} onChange={e => setKey(e.target.value)} className={input}/></label>
        <label className="block">Song search<input required maxLength={512} value={query} onChange={e => setQuery(e.target.value)} className={input}/></label>
        <button className="text-bright-red" type="submit">Search music server</button>
        <button type="button" disabled={!server.trim() || !key.trim()} onClick={() => void browse("list")} className="ml-4 text-bright-red">Browse server playlists</button>
        <button type="button" disabled={!server.trim() || !key.trim()} onClick={() => void browse("handoff")} className="ml-4 text-bright-red">Check server playback position</button>
        {source && source.server === server.trim() && source.path === playingPath && key.trim() &&
          <button type="button" onClick={() => void sendPosition()} className="ml-4 text-bright-red">Set server queue to this song and position</button>}
      </fieldset>
    </form>
    {server.trim() && key.trim() && <fieldset disabled={busy || transferring} className="my-2 flex gap-4 text-xs text-bright-red">
      <legend className="text-muted">Server jukebox</legend>
      <button onClick={() => void controlJukebox("status")}>Check jukebox</button>
      <button onClick={() => void controlJukebox("start")}>Start jukebox</button>
      <button onClick={() => void controlJukebox("stop")}>Stop jukebox</button>
    </fieldset>}
    <RemoteTransferStatus />
    {transferring && <button type="button" className="text-xs text-bright-red" onClick={() => useAppStore.getState().setView("downloads")}>Open download activity</button>}
    {error && <p role="alert" className="text-bright-red">{error}</p>}
    {notice && <p role="status" className="text-xs text-muted">{notice}</p>}
    {adding && <fieldset disabled={busy} className="my-2 space-y-1">
      <legend>Choose a server playlist for {adding.song.title}</legend>
      {adding.targets.length === 0 && <p className="text-xs text-muted">No server playlists available.</p>}
      <div className="max-h-48 overflow-auto">{adding.targets.map(target =>
        <button key={target.id} type="button" onClick={() => void append(target)} className="block py-1 text-left text-bright-red">Add to {target.name}</button>)}</div>
      <button type="button" onClick={() => setAdding(null)} className="text-muted">Cancel</button>
    </fieldset>}
    {busy && <p role="status" className="text-xs text-muted">Loading from server…</p>}
    {playlists && !selected && <div className="max-h-64 overflow-y-auto">
      {playlists.length === 0 && <p role="status">No server playlists</p>}
      {playlists.map(list => <button key={list.id} disabled={busy || transferring} onClick={() => void browse(list)} className="block w-full break-words py-1 text-left text-bright-red">{list.name}</button>)}
    </div>}
    {selected && <div className="mt-2"><button type="button" disabled={busy} onClick={() => {setSongs(null); setSelected(null); setAdding(null); setNotice("");}} className="text-xs text-bright-red">Back to server playlists</button>
      <button type="button" disabled={busy || transferring} onClick={() => void refreshPlaylist()} className="ml-4 text-xs text-bright-red">Refresh playlist</button>
      <h3>{selected.name}</h3>
      {selected.owner && <p className="text-xs text-muted">Owner: {selected.owner}</p>}
    </div>}
    {songs && <><p role="status" className="py-1 text-xs text-muted">{!selected && songs.length === 50 ? "Showing the first 50 songs" : songs.length ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : selected ? "Empty playlist" : "No matching songs"}</p>
      <ul className="max-h-64 overflow-y-auto">{songs.slice(0,limit).map((song, index) => <li key={index + ":" + song.id} className="py-1">{song.title}
        <button type="button" disabled={busy || transferring} className="ml-3 text-xs text-bright-red" onClick={() => void stream(song)} aria-label={`Stream ${song.title}`}>Stream</button>
        <button type="button" disabled={busy || transferring} className="ml-3 text-xs text-bright-red" onClick={() => void controlJukebox("add", song)} aria-label={`Queue ${song.title} on server jukebox`}>Queue on jukebox</button>
        {song.suffix && /^(mp3|m4a|flac|ogg|opus|aiff?|wav)$/i.test(song.suffix) && <button type="button" disabled={busy || transferring} className="ml-3 text-xs text-bright-red" aria-label={`${resumeMs === null ? "Save and play" : "Save and resume"} ${song.title}`} onClick={() => void saveAndPlay(server, key, song, resumeMs === null ? undefined : resumeMs / 1000)}>{resumeMs === null ? "Save and play" : "Save and resume"}</button>}
        <button type="button" disabled={busy || transferring} className="ml-3 text-xs text-bright-red" aria-label={`Add ${song.title} to server playlist`} onClick={() => void chooseDestination(song)}>Add to server playlist</button>
        <span className="block text-xs text-muted">{[song.artist,song.album].filter(Boolean).join(" · ")}</span></li>)}</ul>
      {songs.length > limit && <button className="text-bright-red" onClick={() => setLimit(n => n + 50)}>Show more tracks</button>}</>}
  </details>;
}

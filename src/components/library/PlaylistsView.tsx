import { useCollections } from "@/stores/collectionStore";
import { readRule, smartTracks } from "@/services/discovery";
import { useCallback, useMemo, useState } from "react";
import { ListMusic, ArrowLeft, Play } from "lucide-react";
import { useLibraryStore, usePlaylistStore, usePlayerStore } from "@/stores";
import { invoke } from "@tauri-apps/api/core";
import { getPlaylistTracks } from "@/services/db";
import { TrackList } from "./TrackList";


export function PlaylistsView() {
  const playTrack = usePlayerStore((s) => s.playTrack);
  const {
    playlists,
    selectedPlaylistId,
    selectedPlaylistTracks: membership,
    selectPlaylist,
    removeTrack,
    reorderTracks,
  } = usePlaylistStore();

  const definition = playlists.find(p=>p.id===selectedPlaylistId)?.smart_rule;
  const tracks = useLibraryStore(s=>s.tracks);
  const {liked,recent} = useCollections();
  const selectedPlaylistTracks = useMemo(() => {
    if (!definition) return membership;
    const rule = readRule(definition);
    return rule ? smartTracks(tracks,rule,liked,recent) : [];
  },[definition,membership,tracks,liked,recent]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [missing, setMissing] = useState<string[]>([]);

  async function transfer(action: "import" | "export" | "portable") {
    setBusy(true);
    setNotice("");
    setMissing([]);
    try {
      if (action === "import") {
        const result = await invoke<{id: number | null; imported: number; missing: string[]} | null>("import_playlist");
        if (!result) return;
        if (result.id !== null) {
          await usePlaylistStore.getState().loadPlaylists();
          await selectPlaylist(result.id);
        }
        setNotice(`Imported ${result.imported} tracks.`);
        setMissing(result.missing);
      } else if (selectedPlaylistId !== null) {
        const list = definition ? selectedPlaylistTracks : await getPlaylistTracks(selectedPlaylistId);
        const saved = await invoke<boolean>("export_playlist", { paths: list.map(track => track.path), portable: action === "portable" });
        if (saved) setNotice(action === "portable"
          ? "Portable playlist exported. Put the M3U8 in the matching music folder on the other device before importing."
          : "Playlist exported.");
      }
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(false);
    }
  }

  const feedback = <div className="text-sm text-muted">
    <p role="status">{notice}</p>
    {missing.length > 0 && <details className="max-h-32 overflow-auto">
      <summary>{missing.length} unmatched entries</summary>
      <ul className="break-all font-mono text-xs">{missing.slice(0, 100).map((entry, i) => <li key={i}>{entry}</li>)}</ul>
      {missing.length > 100 && <p>Showing the first 100 entries.</p>}
    </details>}
  </div>;
  const handleRemoveTrack = useCallback(
    async (trackId: number) => {
      if (selectedPlaylistId !== null) {
        await removeTrack(selectedPlaylistId, trackId);
      }
    },
    [selectedPlaylistId, removeTrack],
  );

  // Playlist detail view.
  if (selectedPlaylistId !== null) {

    return (
      <div className="flex flex-1 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <div className="flex items-center gap-3">
            <button
              onClick={() => void selectPlaylist(null)}
              className="text-muted transition-fast hover:text-white"
              aria-label="Back to playlists"
            >
              <ArrowLeft size={18} />
            </button>
            <span className="font-mono text-xs text-muted">
              {String(selectedPlaylistTracks.length)} tracks{definition ? " · Smart playlist" : ""}
            </span>
          </div>

          <button disabled={busy} className="text-sm text-muted hover:text-bright-red" onClick={() => void transfer("export")}>Export M3U8</button>
          <button disabled={busy} className="text-sm text-muted hover:text-bright-red" onClick={() => void transfer("portable")}>Export portable M3U8</button>
          {selectedPlaylistTracks.length > 0 && (
            <button
              onClick={() => {
                const first = selectedPlaylistTracks[0];
                if (first) void playTrack(first, selectedPlaylistTracks);
              }}
              className="flex items-center gap-2 bg-crimson px-3 py-1.5 font-sans text-xs text-white transition-fast hover:bg-bright-red hover:text-bg-dark"
            >
              <Play size={14} fill="currentColor" />
              <span>Play playlist</span>
            </button>
          )}
        </div>
        <div className="px-6">{feedback}</div>
        <TrackList
          tracks={selectedPlaylistTracks}
          showRemove={!definition}
          onMove={definition ? undefined : (index, offset) => {
            const ids = selectedPlaylistTracks.map(track => track.id);
            const id = ids[index];
            if (id === undefined) return;
            ids.splice(index, 1);
            ids.splice(index + offset, 0, id);
            void reorderTracks(selectedPlaylistId, ids);
          }}
          onRemove={(track) => void handleRemoveTrack(track.id)}
          onTrackClick={(track) => {
            void playTrack(track, selectedPlaylistTracks);
          }}
        />
      </div>
    );
  }

  // Playlists list.
  return (
    <div className="flex flex-1 flex-col overflow-hidden p-6">
      <button disabled={busy} onClick={() => void transfer("import")} className="mb-2 self-start py-1 text-sm text-bright-red">Import M3U playlist</button>
      {feedback}
      {playlists.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-2">
            <ListMusic size={48} className="text-muted" />
            <p className="font-sans text-sm text-muted">No playlists yet</p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1 overflow-y-auto">
          {playlists.map((playlist) => (
            <div
              key={playlist.id}
              className="flex items-center gap-3 px-3 py-2 hover:bg-white/5 transition-fast"
            >
              <button className="w-full truncate py-1 text-left text-sm hover:text-bright-red" onClick={() => void selectPlaylist(playlist.id)}>{playlist.name}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

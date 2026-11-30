import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getDb } from "@/services/db";
import { useLibraryStore } from "@/stores";
import { useTransfers } from "@/stores/transferStore";

interface Usage { count: number; bytes: number }
type Cache = "artwork" | "lyrics";

async function lyricsUsage(): Promise<Usage> {
  const db = await getDb();
  const [usage] = await db.select<Usage[]>(`SELECT COUNT(*) AS count,
    COALESCE(SUM(length(CAST(coalesce(plain,'') AS BLOB)) + length(CAST(coalesce(synced,'') AS BLOB))),0) AS bytes FROM lyrics_cache`);
  return usage!;
}

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MiB";
}

export function CacheSettings() {
  const updating = useLibraryStore(s => s.isScanning || s.loadingCovers);
  const downloading = useTransfers(s => s.jobs.some(job => job.state === "active"));
  const [usage, setUsage] = useState<Record<Cache, Usage> | null>(null);
  const [revision, setRevision] = useState(0);
  const [confirm, setConfirm] = useState<Cache | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    Promise.all([invoke<Usage>("artwork_cache_usage"), lyricsUsage()])
      .then(([artwork, lyrics]) => { if (current) setUsage({ artwork, lyrics }); })
      .catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [revision, updating, downloading]);

  async function clear(kind: Cache) {
    setBusy(true);
    setError("");
    try {
      if (kind === "artwork") {
        try { await invoke("clear_artwork_cache"); }
        finally { await useLibraryStore.getState().loadTracks(); }
      } else {
        await (await getDb()).execute("DELETE FROM lyrics_cache");
      }
      setConfirm(null);
    } catch (reason) { setError(String(reason)); }
    finally {
      setRevision(n => n + 1);
      setBusy(false);
    }
  }

  return <fieldset disabled={busy} className="space-y-2">
    <legend className="mb-2 font-semibold">Cache storage</legend>
    {(["artwork", "lyrics"] as const).map(kind => {
      const art = kind === "artwork";
      const label = art ? "Artwork" : "Lyrics";
      const blocked = art && (updating || downloading);
      const item = usage?.[kind];
      return <div key={kind} className="border-b border-non-text/20 pb-2">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span>{label}</span>
          <span aria-live="polite" className="font-mono text-xs text-muted">{item
            ? `${item.count} ${art ? (item.count === 1 ? "file" : "files") : (item.count === 1 ? "track" : "tracks")} · ${size(item.bytes)}`
            : "Loading…"}</span>
          {confirm !== kind && <button className="text-bright-red" disabled={blocked || !item?.count}
            onClick={() => setConfirm(kind)}>Clear cached {kind}</button>}
        </div>
        {blocked && <p className="text-xs text-muted">Artwork cleanup is available after library updates and downloads finish.</p>}
        {confirm === kind && <div className="mt-2 space-y-2">
          <p>{art ? "Clear cached artwork? Rescan your library to recover local covers. Your custom artwork is kept."
            : "Clear downloaded lyrics? You’ll need another lookup to use those lyrics offline again. Your lyric edits are kept."}</p>
          <button className="mr-4 text-bright-red" disabled={blocked} onClick={() => void clear(kind)}>Confirm clear</button>
          <button onClick={() => setConfirm(null)}>Cancel</button>
        </div>}
      </div>;
    })}
    <button className="text-muted hover:text-white" onClick={() => {setError(""); setRevision(n => n + 1);}}>Refresh usage</button>
    {error && <p role="alert" className="text-bright-red">{error}</p>}
  </fieldset>;
}

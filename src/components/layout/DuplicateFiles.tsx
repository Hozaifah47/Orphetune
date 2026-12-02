import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useLibraryStore } from "@/stores/libraryStore";

interface Result { groups: string[][]; skipped: number }

export function DuplicateFiles() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(20);
  const available = useLibraryStore(s => s.initialized && !s.isScanning && s.tracks.length > 0);

  async function check() {
    setBusy(true);
    setResult(null);
    setError("");
    setLimit(20);
    try {
      const paths = useLibraryStore.getState().tracks.map(track => track.path);
      setResult(await invoke<Result>("find_duplicate_files", { paths }));
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <div className="mt-2 space-y-1">
    <button className="text-bright-red" disabled={busy || !available} onClick={() => void check()}>
      Find duplicate files
    </button>
    <p role="status" className="text-xs text-muted">{busy ? "Comparing library files…" : result &&
      (result.groups.length ? `${result.groups.length} matching file ${result.groups.length === 1 ? "group" : "groups"}.` : "No identical files found.")}</p>
    {result && result.skipped > 0 && <p className="text-xs text-muted">Could not check {result.skipped} library {result.skipped === 1 ? "file" : "files"}.</p>}
    {result?.groups.slice(0, limit).map(group => <ul key={group[0]} className="border-l border-crimson pl-3 text-xs">
      {group.map(path => <li key={path} className="break-all py-0.5 font-mono">{path}</li>)}
    </ul>)}
    {result && result.groups.length > limit && <button className="text-bright-red" onClick={() => setLimit(n => n + 20)}>Show more matches</button>}
    {error && <p role="alert" className="text-bright-red">{error}</p>}
  </div>;
}

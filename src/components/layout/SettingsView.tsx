import { BackupSettings } from "./BackupSettings";
import { useEffect, useState } from "react";
import { useLibraryStore } from "@/stores";
import { useCollections } from "@/stores/collectionStore";
import { useTransfers } from "@/stores/transferStore";
import { getDb } from "@/services/db";

async function cachedTrackCount() {
  const db = await getDb();
  const [row] = await db.select<{ count: number }[]>("SELECT COUNT(*) AS count FROM lyrics_cache");
  return row!.count;
}

export function SettingsView() {
  const { libraryPath, folders, changeFolder, pickFolder, rescan, isScanning, onlineArt, setOnlineArt } = useLibraryStore();
  const { historyEnabled, setHistory } = useCollections();
  const { concurrency, setConcurrency } = useTransfers();
  const [cached, setCached] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    cachedTrackCount().then(count => { if (active) setCached(count); })
      .catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, []);

  async function apply(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function clearCache() {
    const db = await getDb();
    await db.execute("DELETE FROM lyrics_cache");
    setCached(await cachedTrackCount());
    setConfirm(false);
  }

  return <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
    <fieldset disabled={busy} className="max-w-2xl space-y-5 text-sm [color-scheme:dark] [&_button:disabled]:text-muted">
      <section>
        <h2 className="mb-2 font-semibold">Music library</h2>
        {folders.length ? <ul className="space-y-2">{folders.map(path =>
          <li key={path} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="break-all font-mono text-xs">{path}</span>
            {path === libraryPath ? <span className="text-xs text-muted">Download folder</span> :
              <button disabled={isScanning} className="text-xs text-bright-red" onClick={() => void apply(() => changeFolder(path, false))}>Use for downloads</button>}
            <button disabled={isScanning} aria-label={`Remove ${path}`} className="text-xs text-muted" onClick={() => void apply(() => changeFolder(path, true))}>Remove</button>
          </li>)}</ul> : <p className="text-muted">No folder selected</p>}
        <div className="my-2 flex gap-4 text-bright-red">
          <button disabled={isScanning} onClick={() => void apply(() => pickFolder(true))}>{libraryPath ? "Add folder" : "Choose folder"}</button>
          <button disabled={!libraryPath || isScanning} onClick={() => void apply(rescan)}>{isScanning ? "Scanning…" : "Rescan library"}</button>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={onlineArt} onChange={e => void apply(() => setOnlineArt(e.target.checked))} />Look up missing artwork online</label>
      </section>
      <section>
        <h2 className="mb-2 font-semibold">Listening history</h2>
        <label className="flex items-center gap-2"><input type="checkbox" checked={historyEnabled} onChange={e => void apply(() => setHistory(e.target.checked))} />Record plays on this device</label>
      </section>
      <section>
        <h2 className="mb-2 font-semibold">Downloads</h2>
        <fieldset className="flex gap-4"><legend className="mb-1 text-muted">Simultaneous downloads</legend>
          {[1, 2, 3].map(count => <label key={count} className="cursor-pointer">
            <input type="radio" name="download-limit" checked={count === concurrency} onChange={() => setConcurrency(count)} className="peer sr-only" />
            <span className="block border-b-2 border-transparent px-2 py-1 font-mono peer-checked:border-crimson peer-checked:text-bright-red peer-focus-visible:outline peer-focus-visible:outline-bright-red">{count}</span>
          </label>)}
        </fieldset>
      </section>
      <section>
        <h2 className="mb-2 font-semibold">Lyrics cache</h2>
        <p aria-live="polite" className="text-muted">{cached === null ? "Loading…" : `${cached} cached ${cached === 1 ? "track" : "tracks"}`}</p>
        {confirm ? <div className="mt-2 space-y-2">
          <p>Clear downloaded lyrics? You’ll need another lookup to use those lyrics offline again. Your lyric edits are kept.</p>
          <button className="mr-4 text-bright-red" onClick={() => void apply(clearCache)}>Confirm clear</button><button onClick={() => setConfirm(false)}>Cancel</button>
        </div> : <button className="mt-1 text-bright-red" disabled={!cached} onClick={() => setConfirm(true)}>Clear cached lyrics</button>}
      </section>
      <BackupSettings />
      {error && <p role="alert" className="text-bright-red">{error}</p>}
    </fieldset>
  </div>;
}

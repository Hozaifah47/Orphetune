import { RemoteLibrarySettings } from "./RemoteLibrarySettings";
import { DuplicateFiles } from "./DuplicateFiles";
import { DiagnosticsSettings } from "./DiagnosticsSettings";
import { AudioOutputSetting } from "./AudioOutputSetting";
import { useMediaDefaults } from "@/stores/mediaDefaults";
import { useNetwork } from "@/stores/networkStore";
import { AppearanceSettings } from "./AppearanceSettings";
import { BackupSettings } from "./BackupSettings";
import { useState } from "react";
import { useLibraryStore } from "@/stores";
import { useCollections } from "@/stores/collectionStore";
import { useTransfers } from "@/stores/transferStore";
import { CacheSettings } from "./CacheSettings";

function Choice<T extends string | number>({label, options, value, display, change}: {
  label: string; options: readonly T[]; value: T; display: (value:T) => string; change: (value:T) => void;
}) {
  return <fieldset className="mb-2 flex flex-wrap gap-x-4"><legend className="mb-1 text-muted">{label}</legend>
    {options.map(option => <label key={option} className="cursor-pointer">
      <input type="radio" name={label} checked={option === value} onChange={() => change(option)} className="peer sr-only"/>
      <span className="block border-b-2 border-transparent py-1 peer-checked:border-crimson peer-checked:text-bright-red peer-focus-visible:outline peer-focus-visible:outline-bright-red">{display(option)}</span>
    </label>)}
  </fieldset>;
}

export function SettingsView() {
  const { libraryPath, folders, changeFolder, pickFolder, rescan, isScanning, onlineArt, setOnlineArt, scanOnStartup, setScanOnStartup } = useLibraryStore();
  const { offline, automaticLyrics, setOffline, setAutomaticLyrics } = useNetwork();
  const { historyEnabled, setHistory } = useCollections();
  const {values, save} = useMediaDefaults();
  const { concurrency, setConcurrency } = useTransfers();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function apply(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
    <fieldset disabled={busy} className="max-w-2xl space-y-5 text-sm [color-scheme:dark] [&_button:disabled]:text-muted">
      <AppearanceSettings />
      <section className="space-y-2">
        <h2 className="font-semibold">Network and lyrics</h2>
        <label className="flex items-center gap-2"><input type="checkbox" checked={offline} onChange={e => void apply(() => setOffline(e.target.checked))}/>Offline mode</label>
        <p className="text-xs text-muted">Offline mode pauses queued downloads and blocks new online lookups on this device. Requests already running can finish.</p>
        <label className="flex items-center gap-2"><input type="checkbox" checked={automaticLyrics} disabled={offline} onChange={e => void apply(() => setAutomaticLyrics(e.target.checked))}/>Automatically look up missing lyrics</label>
      </section>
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
        <label className="flex items-center gap-2"><input type="checkbox" checked={scanOnStartup} onChange={e => void apply(() => setScanOnStartup(e.target.checked))} />Rescan music folders on startup</label>
        <label className="flex items-center gap-2"><input type="checkbox" disabled={offline} checked={onlineArt} onChange={e => void apply(() => setOnlineArt(e.target.checked))} />Look up missing artwork online</label>
        <DuplicateFiles />
      </section>
      <section>
        <h2 className="mb-2 font-semibold">Listening history</h2>
        <label className="flex items-center gap-2"><input type="checkbox" checked={historyEnabled} onChange={e => void apply(() => setHistory(e.target.checked))} />Record plays on this device</label>
      </section>
      <section>
        <h2 className="mb-2 font-semibold">Downloads</h2>
        <Choice label="Download format" options={["mp3","m4a"] as const} value={values.format} display={v => v.toUpperCase()} change={format => void apply(() => save({format}))}/>
        <Choice label="Download filename" options={["title","artist-title"] as const} value={values.filename} display={v => v === "title" ? "Title" : "Artist – Title"} change={filename => void apply(() => save({filename}))}/>
        <Choice label="Encoding quality" options={["0","192K","128K"] as const} value={values.quality} display={v => v === "0" ? "Best available" : v.replace("K"," kbps")} change={quality => void apply(() => save({quality}))}/>
        <fieldset className="flex gap-4"><legend className="mb-1 text-muted">Simultaneous downloads</legend>
          {[1, 2, 3].map(count => <label key={count} className="cursor-pointer">
            <input type="radio" name="download-limit" checked={count === concurrency} onChange={() => setConcurrency(count)} className="peer sr-only" />
            <span className="block border-b-2 border-transparent px-2 py-1 font-mono peer-checked:border-crimson peer-checked:text-bright-red peer-focus-visible:outline peer-focus-visible:outline-bright-red">{count}</span>
          </label>)}
        </fieldset>
      </section>
      <section><h2 className="mb-2 font-semibold">Playback</h2>
        <AudioOutputSetting />
        <Choice label="Seek bar arrow keys" options={[5,10,30] as const} value={values.seekSeconds} display={v => v + " seconds"} change={seekSeconds => void apply(() => save({seekSeconds}))}/>
      </section>
      <CacheSettings />
      <BackupSettings />
      {offline ? <p className="text-sm text-muted">Self-hosted library search is unavailable in offline mode.</p> : <RemoteLibrarySettings />}
      <DiagnosticsSettings />
      {error && <p role="alert" className="text-bright-red">{error}</p>}
    </fieldset>
  </div>;
}

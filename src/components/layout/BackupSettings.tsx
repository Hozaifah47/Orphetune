import { useMediaDefaults } from "@/stores/mediaDefaults";
import { useNetwork } from "@/stores/networkStore";
import { useAppearance } from "@/stores/appearanceStore";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getSetting } from "@/services/db";
import { useLibraryStore, usePlayerStore, usePlaylistStore } from "@/stores";
import { useCollections } from "@/stores/collectionStore";
import { useTransfers } from "@/stores/transferStore";

const categories = {
  playlists: "Playlists and smart rules",
  favorites: "Liked songs",
  history: "Recently played and listening statistics",
  metadata: "Edited track metadata and artwork",
  lyrics: "Edited lyrics and translations",
  settings: "Settings and EQ presets",
};

interface Preferences { concurrency: number; latin: boolean }

export function BackupSettings() {
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState({ playlists: true, favorites: true, metadata: true, history: true, lyrics: true, settings: true });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function transfer(restore: boolean) {
    setBusy(true);
    setNotice("");
    try {
      if (restore) {
        const result = await invoke<{missing: number; preferences: Preferences | null} | null>("restore_backup", {selection});
        if (!result) return;
        if (result.preferences) {
          await Promise.all([useAppearance.getState().load(), useNetwork.getState().load(), useMediaDefaults.getState().load()]);
          useTransfers.getState().setConcurrency(result.preferences.concurrency);
          localStorage.setItem("lyrics-script", result.preferences.latin ? "latin" : "original");
          usePlayerStore.setState({ initialized: false });
          await usePlayerStore.getState().initSettings();
          const [art, scan] = await Promise.all([getSetting("online_art"), getSetting("scan_on_startup")]);
          useLibraryStore.setState({ onlineArt: art === "true", scanOnStartup: scan === "true" });
        }
        if (selection.metadata) await useLibraryStore.getState().loadTracks();
        await Promise.all([useCollections.getState().load(), usePlaylistStore.getState().loadPlaylists()]);
        setSelecting(false);
        setNotice(result.missing ? `Restored. Skipped ${result.missing} unmatched track paths.` : "Restore complete.");
      } else {
        const preferences = { concurrency: useTransfers.getState().concurrency, latin: localStorage.getItem("lyrics-script") === "latin" };
        if (await invoke<boolean>("export_backup", {preferences})) setNotice("Backup saved.");
      }
    } catch (e) { setNotice(String(e)); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="space-y-2">
    <legend className="mb-2 font-semibold">Library backup</legend>
    <p className="text-muted">Save playlists, favorites, history, metadata, lyric edits and preferences. Keep a separate copy of your music files. Restore matches tracks by their indexed file paths.</p>
    <div className="flex flex-wrap gap-4 text-bright-red">
      <button onClick={() => void transfer(false)}>Save backup</button>
      <button aria-expanded={selecting} onClick={() => setSelecting(!selecting)}>Restore from backup</button>
    </div>
    {selecting && <fieldset className="space-y-1"><legend className="mb-1">Include in restore</legend>
      {(Object.keys(categories) as (keyof typeof categories)[]).map(key => <label key={key} className="flex items-center gap-2">
        <input type="checkbox" checked={selection[key]} onChange={e => setSelection({...selection, [key]: e.target.checked})} />{categories[key]}
      </label>)}
      <button disabled={!Object.values(selection).some(Boolean)} className="py-1 text-bright-red" onClick={() => void transfer(true)}>Choose backup file</button>
    </fieldset>}
    <p role="status" className="text-muted">{notice}</p>
  </fieldset>;
}

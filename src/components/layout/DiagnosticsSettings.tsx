import { useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { audioEngine } from "@/services/audioEngine";
import { getDb } from "@/services/db";
import { getYtdlpVersion } from "@/services/tauriCommands";

async function databaseVersion() {
  const db = await getDb();
  const [row] = await db.select<{ version: string }[]>("SELECT sqlite_version() AS version");
  if (!row) throw new Error("SQLite returned no version");
  return row.version;
}

export function DiagnosticsSettings() {
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<[string, string][]>([]);

  async function check() {
    setBusy(true);
    const probes = [
      ["Orphetune", getVersion()],
      ["SQLite", databaseVersion()],
      ["yt-dlp", getYtdlpVersion()],
      ["FFmpeg", invoke<string>("get_ffmpeg_version")],
    ] as const;
    const results = await Promise.all(probes.map(async ([name, probe]): Promise<[string, string]> => {
      try { return [name, await probe]; }
      catch (error) { return [name, String(error)]; }
    }));
    setRows([...results, ["Playback engine", audioEngine.contextStatus()]]);
    setBusy(false);
  }

  return <section className="space-y-2">
    <h2 className="font-semibold">Application diagnostics</h2>
    <button className="text-bright-red" disabled={busy} onClick={() => void check()}>
      {busy ? "Checking…" : "Check system information"}
    </button>
    <div aria-live="polite" aria-busy={busy}>
      {rows.length > 0 && <dl className="space-y-1">{rows.map(([name, value]) =>
        <div key={name} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2">
          <dt className="text-muted">{name}</dt>
          <dd className="break-words font-mono text-xs">{value}</dd>
        </div>)}</dl>}
    </div>
  </section>;
}

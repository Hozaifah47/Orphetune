import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TrackRow } from "@/services/db";
import { dateRange, listeningDays, listeningTime, periods, summarize, type Day, type Period } from "@/services/statistics";
import { useCollections } from "@/stores/collectionStore";

export default function ListeningStats({tracks}: {tracks: Map<number, TrackRow>}) {
  const { historyEnabled, recent, clearHistory } = useCollections();
  const [period, setPeriod] = useState<Period>("30 days");
  const [custom, setCustom] = useState(() => dateRange("30 days"));
  const [days, setDays] = useState<Day[]>();
  const [loadError, setLoadError] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const {from, to} = period === "Custom" ? custom : dateRange(period);
  const valid = !!to && (period === "All time" || !!from && from <= to);
  const summary = useMemo(() => days && valid ? summarize(days, tracks, from, to) : null, [days, tracks, from, to, valid]);

  useEffect(() => {
    let active = true;
    setDays(undefined);
    setLoadError(false);
    listeningDays().then(rows => { if (active) setDays(rows); })
      .catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [recent, refresh]);

  async function save() {
    if (!summary) return;
    try {
      const saved = await invoke<boolean>("export_recap", {text: summary.text});
      setNotice(saved ? "Recap saved." : "");
    } catch (e) { setNotice(String(e)); }
  }

  const peak = summary ? [...summary.daily.values()].reduce((a,b) => Math.max(a,b), 1) : 1;
  return <section aria-label="Listening statistics" className="min-h-0 flex-1 overflow-auto px-6 pb-6 text-sm [color-scheme:dark]">
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {periods.map(value => <button key={value} aria-pressed={period === value}
        className={period === value ? "text-bright-red" : "text-muted hover:text-white"}
        onClick={() => {setPeriod(value);setNotice("");}}>{value}</button>)}
      <button className="ml-auto hover:text-bright-red" onClick={() => {setNotice("");setRefresh(n => n+1);}}>Refresh</button>
    </div>
    {period === "Custom" && <div className="mt-3 flex flex-wrap gap-4">
      {(["from","to"] as const).map(field => <label key={field}>{field === "from" ? "From" : "To"}
        <input type="date" value={custom[field]} className="ml-2 border-b border-crimson bg-bg-dark p-1 font-mono"
          onChange={e => {setCustom({...custom, [field]: e.target.value});setNotice("");}} /></label>)}
    </div>}
    <p className="my-3 text-xs text-muted">{historyEnabled ? "Local plays count after 30 seconds or half the song, whichever comes first." : "Recording is off. Enable listening history in Settings to count new plays."}</p>
    {notice && <p role="status">{notice}</p>}
    {!valid ? <p>Choose a start date on or before the end date.</p> : loadError ? <p role="alert">Could not read listening history.</p> : !days ? <p>Loading history…</p> :
      !summary?.totals.Plays ? <p>No qualifying plays in this period.</p> : <>
        <dl className="grid grid-cols-2 gap-4 border-y border-non-text/30 py-4 sm:grid-cols-3">
          {Object.entries(summary.totals).map(([label,value]) => <div key={label}>
            <dt className="text-xs text-muted">{label}</dt><dd className="font-mono text-lg">{value}</dd>
          </div>)}
        </dl>
        <div className="my-5 grid gap-5 lg:grid-cols-2">
          {Object.entries(summary.rankings).map(([label, rows]) => rows.length > 0 && <section key={label} className="min-w-0">
            <h3 className="mb-2 font-semibold">{label}</h3>
            {rows.map(([name, count],i) => <div key={i} className="flex justify-between gap-3 py-0.5">
              <span className="truncate" title={name}>{name}</span><span className="font-mono text-muted">{count}</span>
            </div>)}
          </section>)}
        </div>
        <h3 className="mb-2 font-semibold">Daily listening time</h3>
        <ol className="max-h-48 overflow-auto font-mono text-xs">
          {[...summary.daily].reverse().map(([day, ms]) => <li key={day} className="flex items-center gap-4 py-1">
            {day}<span className="flex-1"><span className="block h-1 bg-crimson" style={{width: 100*ms/peak+"%"}} /></span>{listeningTime(ms)}
          </li>)}
        </ol>
        <button onClick={() => void save()} className="mt-4 text-bright-red">Save recap</button>
      </>}
    {(recent.length > 0 || !!days?.length) && <div className="mt-5 flex flex-wrap gap-4 text-muted">
      {confirm ? <>
        <button className="text-bright-red" onClick={() => void clearHistory().then(() => {setConfirm(false);setNotice("History cleared.");}).catch(e => setNotice(String(e)))}>Clear all history and statistics</button>
        <button onClick={() => setConfirm(false)}>Cancel</button>
      </> : <button onClick={() => setConfirm(true)}>Clear history</button>}
    </div>}
  </section>;
}

import { useEffect, useId, useMemo, useState } from "react";
import { useAppStore, useLibraryStore, usePlayerStore, usePlaylistStore } from "@/stores";
import { useCollections } from "@/stores/collectionStore";
import { createPlaylist, radioNeighbors } from "@/services/db";
import { conditions, makeMix, readRule, smartTracks, type Condition, type Mix, type SmartRule } from "@/services/discovery";
import { TrackList } from "./TrackList";

const mixes = {
  daily: "Daily mix", rediscover: "Rediscover favorites", unplayed: "Unplayed songs",
  new: "New additions", shuffle: "Smart shuffle", radio: "Radio",
};

function ChoiceGroup<T extends string>({ label, choices, value, onChange }: {
  label: string;
  choices: Partial<Record<T, string>>;
  value: T;
  onChange: (value: T) => void;
}) {
  const group = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {Object.entries(choices).map(([key, caption]) => (
        <label key={key} className="relative cursor-pointer">
          <input type="radio" name={group} value={key} checked={value === key}
            onChange={() => onChange(key as T)} className="peer sr-only" />
          <span className="block border-b-2 border-transparent py-1 text-sm text-muted hover:text-white peer-checked:border-crimson peer-checked:text-bright-red peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-bright-red">
            {String(caption)}
          </span>
        </label>
      ))}
    </div>
  );
}

export function DiscoveryView() {
  const tracks = useLibraryStore(s => s.tracks);
  const { liked, recent, historyEnabled, setHistory, clearHistory } = useCollections();
  const {detail,setView} = useAppStore();
  const song = detail.startsWith("song:") ? tracks.find(t => t.id === Number(detail.slice(5))) : undefined;
  const radio = song ?? (detail.startsWith("artist:") ? detail.slice(7) : undefined);
  const [mode,setMode] = useState<Mix>(radio ? "radio" : "daily");
  const [variation,setVariation] = useState(0);
  const [editor,setEditor] = useState(false);
  const [confirmClear,setConfirmClear] = useState(false);
  const [error,setError] = useState("");
  const seed = typeof radio === "object" ? radio.id : radio;
  const [neighbors,setNeighbors] = useState<Map<number,number>>();
  useEffect(() => {
    let active = true;
    setNeighbors(undefined);
    if (seed !== undefined && mode === "radio") {
      void radioNeighbors(seed).then(rows => {if (active) setNeighbors(rows);})
        .catch(() => {if (active) setError("Could not load related playlists.");});
    }
    return () => {active=false;};
  },[seed,mode]);
  const day = Math.floor(Date.now()/86400000);
  const mix = useMemo(() => makeMix(tracks,liked,recent,mode,day+variation,radio,neighbors),[tracks,liked,recent,mode,day,variation,radio,neighbors]);
  const play = usePlayerStore(s => s.playTrack);
  return <section className="flex min-h-0 flex-1 flex-col [color-scheme:dark] [&_button:disabled]:opacity-50">
    <div className="flex flex-wrap items-center gap-4 px-6 py-2 text-sm">
      <ChoiceGroup<Mix> label="Mix" value={mode} onChange={setMode}
        choices={Object.fromEntries(Object.entries(mixes).filter(([key]) => key !== "radio" || radio))} />
    </div>
    <div className="flex flex-wrap items-center gap-x-4 px-6 pb-2 text-sm">
      <button disabled={!mix.length} className="text-bright-red" onClick={()=>{if(mix[0]) void play(mix[0],mix,true);}}>Play mix</button>
      {(mode==="shuffle" || mode==="daily" || mode==="radio") && <button onClick={()=>setVariation(v=>v+1)}>Remix</button>}
      <button aria-expanded={editor} onClick={()=>setEditor(!editor)}>New smart playlist</button>
    </div>
    {editor && <RuleEditor close={()=>setEditor(false)}/>}
    <div className="px-6 pb-2 text-xs text-muted">
      {mode==="radio" ? "Radio from "+(typeof radio==="string"?radio:song?.title) :
        mode==="daily" ? "Based on liked songs and recent artists and albums." :
        mode==="shuffle" ? "Varies the order and spaces out repeat artists where possible." :
        mode==="rediscover" ? "Liked songs with the least recently played first." :
        mode==="new" ? "Latest library additions first." : "Songs outside your local listening history."}
      {" · "}{mix.length} songs
    </div>
    <details className="mx-6 mb-2 text-xs text-muted"><summary className="cursor-pointer">Listening history</summary>
      <div className="flex items-center gap-4 py-2">
        <label><input type="checkbox" checked={historyEnabled} onChange={e=>void setHistory(e.target.checked).catch(e=>setError(String(e)))}/> Record plays on this device</label>
        {confirmClear ? <><button onClick={()=>void clearHistory().then(()=>setConfirmClear(false)).catch(e=>setError(String(e)))}>Confirm clear history</button><button onClick={()=>setConfirmClear(false)}>Cancel</button></> :
          <button disabled={!recent.length} onClick={()=>setConfirmClear(true)}>Clear history</button>}
      </div>
    </details>
    {error && <p role="alert" className="px-6 text-sm">{error}</p>}
    {mix.length ? <TrackList tracks={mix} onTrackClick={track=>void play(track,mix,true)}/> :
      <p className="p-6 text-sm text-muted">No matching songs. <button className="underline" onClick={()=>setView("songs")}>Browse songs</button></p>}
  </section>;
}

function RuleEditor({close}:{close:()=>void}) {
  const [name,setName] = useState("");
  const [rule,setRule] = useState<SmartRule>({mode:"all",conditions:[{field:"liked",value:""}]});
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const tracks = useLibraryStore(s=>s.tracks);
  const {liked,recent} = useCollections();
  const count = useMemo(()=>smartTracks(tracks,rule,liked,recent).length,[tracks,rule,liked,recent]);
  function change(index:number,condition:Condition) {
    setRule({...rule,conditions:rule.conditions.map((v,i)=>index===i?condition:v)});
  }
  async function save() {
    if(busy || !name.trim() || !readRule(JSON.stringify(rule)))return;
    setBusy(true);
    try {
      const id = await createPlaylist(name.trim(),JSON.stringify(rule));
      const store = usePlaylistStore.getState();
      await store.loadPlaylists();await store.selectPlaylist(id);
      useAppStore.getState().setView("playlists");
    } catch(e) {setError(String(e));setBusy(false);}
  }
  return <form className="mx-6 mb-3 max-h-[38vh] shrink-0 overflow-auto border-y border-non-text/30 py-2 text-sm" onSubmit={e=>{e.preventDefault();void save();}}>
    <label>Name <input aria-label="Smart playlist name" className="appearance-none border-b border-crimson bg-bg-light px-2 py-1 font-mono text-white caret-bright-red" value={name} onChange={e=>setName(e.target.value)} required/></label>
    <div className="my-2">
      <ChoiceGroup<SmartRule["mode"]> label="Match" choices={{all: "All rules", any: "Any rule"}}
        value={rule.mode} onChange={mode => setRule({...rule, mode})} />
    </div>
    {rule.conditions.map((condition,i)=><div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
      <ChoiceGroup<Condition["field"]> label={`Rule ${i+1}`} choices={conditions}
        value={condition.field} onChange={field => change(i, {field, value: ""})} />
      {condition.field!=="liked" && condition.field!=="unplayed" && <input aria-label={`Value for rule ${i+1}`} className="appearance-none border-b border-crimson bg-bg-light px-2 py-1 font-mono text-white caret-bright-red" value={condition.value} onChange={e=>change(i,{...condition,value:e.target.value})} required/>}
      {rule.conditions.length>1 && <button type="button" onClick={()=>setRule({...rule,conditions:rule.conditions.filter((_,j)=>j!==i)})}>Remove</button>}
    </div>)}
    <div className="flex flex-wrap gap-4">
      <button type="button" disabled={rule.conditions.length>=12} onClick={()=>setRule({...rule,conditions:[...rule.conditions,{field:"artist",value:""}]})}>Add rule</button>
      <button disabled={busy || !name.trim() || !readRule(JSON.stringify(rule))}>Save playlist ({count})</button>
      <button type="button" onClick={close}>Cancel</button>
    </div>{error && <p role="alert">{error}</p>}
  </form>;
}

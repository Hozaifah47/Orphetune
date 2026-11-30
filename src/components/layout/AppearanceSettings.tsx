import { startupPages, useAppearance, type Appearance } from "@/stores/appearanceStore";

const switches = {
  compact: "Compact song rows", narrowSidebar: "Narrow sidebar",
  smallAlbums: "Smaller album covers", largeLyrics: "Large lyric text",
  spaciousLyrics: "Wider lyric spacing", reduceMotion: "Reduce motion",
} satisfies Record<Exclude<keyof Appearance, "startup">, string>;

export function AppearanceSettings() {
  const { preferences, change, error } = useAppearance();
  return <section className="space-y-3">
    <h2 className="font-semibold">Appearance and startup</h2>
    <div className="grid gap-2 sm:grid-cols-2">
      {(Object.keys(switches) as (keyof typeof switches)[]).map(key => <label key={key} className="flex items-center gap-2">
        <input type="checkbox" checked={preferences[key]} onChange={e => void change({ [key]: e.target.checked })}/>
        {switches[key]}
      </label>)}
    </div>
    <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
      <legend className="mb-1 text-muted">Open on startup</legend>
      {(Object.keys(startupPages) as (keyof typeof startupPages)[]).map(page => <label key={page} className="cursor-pointer">
        <input type="radio" name="startup-page" className="peer sr-only" checked={preferences.startup === page}
          onChange={() => void change({ startup: page })}/>
        <span className="block border-b-2 border-transparent py-1 text-muted peer-checked:border-crimson peer-checked:text-bright-red peer-focus-visible:outline peer-focus-visible:outline-bright-red">{startupPages[page]}</span>
      </label>)}
    </fieldset>
    {error && <p role="alert" className="text-bright-red">{error}</p>}
  </section>;
}

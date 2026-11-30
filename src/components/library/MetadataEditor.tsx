import { useEffect, useRef, useState } from "react";
import { getDb, type TrackRow } from "@/services/db";
import { useLibraryStore } from "@/stores";

const labels = {
  title: "Title", artist: "Artist", album: "Album", genre: "Genre",
  disc_no: "Disc number", track_no: "Track number",
};
type Field = keyof typeof labels;
const fields = Object.keys(labels) as Field[];

async function thumbnail(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw Error("Choose a JPEG, PNG or WebP image under 12 MiB.");
  }
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 320 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error("Could not prepare the artwork.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally { URL.revokeObjectURL(url); }
}

export function MetadataEditor({ tracks, close }: { tracks: TrackRow[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [changes, setChanges] = useState<Partial<Record<Field,string>>>({});
  const [artwork, setArtwork] = useState("");
  const [busy, setBusy] = useState(false);
  const [reset, setReset] = useState(false);
  const [error, setError] = useState("");
  const single = tracks.length === 1 ? tracks[0] : undefined;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function save(originals: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const db = await getDb();
      const ids = JSON.stringify(tracks.map(track => track.id));
      const patch: Record<string,string | number> = {};
      if (artwork) patch.artwork = artwork;
      for (const field of fields) {
        const value = changes[field]?.trim();
        if (value) patch[field] = field === "track_no" || field === "disc_no" ? Number(value) : value;
      }
      if (originals) await db.execute("UPDATE tracks SET edits='{}' WHERE id IN (SELECT value FROM json_each(?))", [ids]);
      else await db.execute("UPDATE tracks SET edits=json_patch(edits,?) WHERE id IN (SELECT value FROM json_each(?))", [JSON.stringify(patch), ids]);
      await useLibraryStore.getState().loadTracks();
      close();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  return <dialog ref={dialog} aria-labelledby="edit-metadata-title" onCancel={e => {e.preventDefault(); if (!busy) close();}}
    className="m-auto max-h-[85vh] w-96 max-w-full overflow-y-auto border border-non-text/40 bg-bg-dark p-5 text-white backdrop:bg-black/60">
    <h2 id="edit-metadata-title" className="font-semibold">Edit metadata</h2>
    <p className="my-2 text-sm text-muted">{single ? "Changes are saved in your Orphetune catalog." : `Editing ${tracks.length} tracks. Fill only the fields to change.`}</p>
    <form onSubmit={e => {e.preventDefault(); void save(false);}}>
      <fieldset disabled={busy || reset} className="grid grid-cols-2 gap-2">
        {fields.map(field => {
          const numeric = field === "track_no" || field === "disc_no";
          return <label key={field} className={numeric ? "text-sm text-muted" : "col-span-2 text-sm text-muted"}>{labels[field]}
            <input type={numeric ? "number" : "text"} min={1} max={65535} maxLength={512}
              autoFocus={field === "title"} value={changes[field] ?? String(single?.[field] ?? "")}
              onChange={e => setChanges({...changes, [field]: e.target.value})}
              className="block w-full border-b border-crimson bg-bg-light px-2 py-1 font-mono text-white" />
          </label>;
        })}
        <input hidden ref={file} type="file" accept="image/jpeg,image/png,image/webp" onChange={async e => {
          const image = e.target.files?.[0];
          if (!image) return;
          setBusy(true);
          try { setArtwork(await thumbnail(image)); setError(""); }
          catch (reason) { setError(String(reason)); }
          finally { setBusy(false); }
        }}/>
        <button type="button" className="text-left text-sm text-bright-red" onClick={() => file.current?.click()}>Choose artwork</button>
        {artwork && <img src={artwork} alt="Selected artwork" className="h-12 w-12 object-cover"/>}
      </fieldset>
      {error && <p role="alert" className="mt-2 text-sm text-bright-red">{error}</p>}
      <div className="mt-4 flex flex-wrap gap-3 text-sm">
        {reset ? <><p className="w-full">Remove all catalog edits for these tracks and use the scanned tags and artwork?</p>
          <button type="button" disabled={busy} onClick={() => void save(true)}>Restore originals</button>
          <button type="button" disabled={busy} onClick={() => setReset(false)}>Cancel</button></> :
          <><button type="button" disabled={busy} onClick={() => setReset(true)}>Use original tags</button>
          <button type="button" disabled={busy} onClick={close}>Cancel</button>
          <button disabled={busy || (!artwork && !Object.values(changes).some(v => v.trim()))} className="text-bright-red disabled:text-muted">Save edits</button></>}
      </div>
    </form>
  </dialog>;
}

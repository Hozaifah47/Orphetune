import { create } from "zustand";
import { getSetting, setSetting } from "@/services/db";

export interface DownloadEncoding { format: "mp3" | "m4a"; quality: "0" | "192K" | "128K"; filename: "title" | "artist-title" }
export interface MediaDefaults extends DownloadEncoding { seekSeconds: 5 | 10 | 30 }
const defaults: MediaDefaults = { format: "mp3", quality: "0", filename: "title", seekSeconds: 5 };
interface State {
  values: MediaDefaults;
  load: () => Promise<void>;
  save: (patch: Partial<MediaDefaults>) => Promise<void>;
}

export const useMediaDefaults = create<State>((set, get) => ({
  values: defaults,
  load: async () => {
    try {
      const value = JSON.parse(await getSetting("media_defaults") ?? "{}");
      set({values: {
        format: value?.format === "m4a" ? "m4a" : "mp3",
        quality: ["192K","128K"].includes(value?.quality) ? value.quality : "0",
        filename: value?.filename === "artist-title" ? "artist-title" : "title",
        seekSeconds: [10,30].includes(value?.seekSeconds) ? value.seekSeconds : 5,
      }});
    } catch { set({values: defaults}); }
  },
  save: async patch => {
    const values = {...get().values, ...patch};
    await setSetting("media_defaults", JSON.stringify(values));
    set({values});
  },
}));

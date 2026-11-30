import { create } from "zustand";
import { getSetting, setSetting } from "@/services/db";

export const startupPages = {
  home: "Home", songs: "Songs", library: "Albums", artists: "Artists",
  liked: "Liked songs", playlists: "Playlists", recent: "Recently played", lyrics: "Lyrics",
};

export interface Appearance {
  startup: keyof typeof startupPages;
  compact: boolean;
  narrowSidebar: boolean;
  smallAlbums: boolean;
  largeLyrics: boolean;
  spaciousLyrics: boolean;
  reduceMotion: boolean;
}

const defaults: Appearance = {
  startup: "home", compact: false, narrowSidebar: false, smallAlbums: false,
  largeLyrics: false, spaciousLyrics: false, reduceMotion: false,
};

function decode(raw: string | null): Appearance {
  let value;
  try { value = JSON.parse(raw ?? "null"); } catch { return defaults; }
  if (!value || typeof value !== "object") return defaults;
  return {
    startup: typeof value.startup === "string" && Object.prototype.hasOwnProperty.call(startupPages, value.startup) ? value.startup : "home",
    compact: value.compact === true, narrowSidebar: value.narrowSidebar === true,
    smallAlbums: value.smallAlbums === true, largeLyrics: value.largeLyrics === true,
    spaciousLyrics: value.spaciousLyrics === true, reduceMotion: value.reduceMotion === true,
  };
}

interface AppearanceState {
  preferences: Appearance;
  error: string;
  load: () => Promise<void>;
  change: (patch: Partial<Appearance>) => Promise<void>;
}

let pending = Promise.resolve();

export const useAppearance = create<AppearanceState>((set, get) => ({
  preferences: defaults,
  error: "",
  load: async () => {
    await pending;
    try { set({ preferences: decode(await getSetting("appearance")), error: "" }); }
    catch (reason) { set({ error: String(reason) }); }
  },
  change: patch => {
    pending = pending.then(async () => {
      const preferences = { ...get().preferences, ...patch };
      try {
        await setSetting("appearance", JSON.stringify(preferences));
        set({ preferences, error: "" });
      } catch (reason) { set({ error: String(reason) }); }
    });
    return pending;
  },
}));

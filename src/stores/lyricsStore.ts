import { useNetwork } from "@/stores/networkStore";
import { create } from "zustand";
import {
  getCachedLyrics,
  localLyrics,
  saveLyrics,
  fetchLyrics,
  parseLrc,
  type LyricsResult,
  type ParsedLyrics,
  type TrackRow,
} from "@/services";
import { useLogStore } from "./logStore";

interface LyricsState {
  currentTrackId: number | null;
  lyrics: ParsedLyrics | null;
  plainLyrics: string | null;
  isInstrumental: boolean;
  isLoading: boolean;
  fromFile: boolean;
  notFound: boolean;
  error: string | null;

  loadLyricsForTrack: (track: TrackRow, refresh?: boolean, introEnd?: number) => Promise<void>;
  clear: () => void;
}

let requestId = 0;
let requestKey = "";

export const useLyricsStore = create<LyricsState>((set, get) => ({
  fromFile: false,
  currentTrackId: null,
  lyrics: null,
  plainLyrics: null,
  isInstrumental: false,
  isLoading: false,
  notFound: false,

  error: null,

  loadLyricsForTrack: async (track, refresh = false, introEnd = 0) => {
    const { offline, automaticLyrics } = useNetwork.getState();
    const online = !offline && (refresh || automaticLyrics);
    const introMs = introEnd > 0 && introEnd * 1000 < track.duration_ms ? Math.round(introEnd * 1000) : 0;
    const key = [track.id, track.duration_ms, introMs, online].join("/");
    const previous = get();
    const same = previous.currentTrackId === track.id;
    if (same && requestKey === key && !refresh && (previous.isLoading || previous.lyrics || previous.plainLyrics || previous.isInstrumental || previous.notFound)) return;
    if (!same) get().clear();
    requestKey = key;
    const active = ++requestId;
    set({ currentTrackId: track.id, isLoading: true, error: null, notFound: false });
    try {
      const fileText = refresh ? null : await localLyrics(track.path).catch(() => null);
      if (active !== requestId) return;
      if (fileText) {
        const parsed = parseLrc(fileText);
        set({fromFile:true, lyrics:parsed.lines.length ? parsed : null, plainLyrics: parsed.lines.length ? null : fileText,
          isInstrumental:false, isLoading:false, notFound:false});
        return;
      }
      const cached = refresh ? null : await getCachedLyrics(track.id);
      if (active !== requestId) return;
      const valid = cached && (cached.duration_ms == null || cached.duration_ms === track.duration_ms);
      let data: LyricsResult | null = valid && (cached.synced || cached.plain || cached.instrumental)
        ? { synced: cached.synced, plain: cached.plain, instrumental: Boolean(cached.instrumental),
            timingOffsetMs: cached.timing_offset_ms ?? 0 }
        : null;
      if (!data && !online) {
        set({ isLoading: false, error: offline ? "Lyrics unavailable offline for this track." : "Automatic lookup is off. Select Refetch to look up lyrics." });
        return;
      }
      let save = false;
      const upgrade = data?.plain && !data.synced && introMs > 0 && introMs !== cached?.intro_ms;
      if (online && (!data || upgrade)) {
        try {
          const found = await fetchLyrics(track.artist, track.title, track.album, track.duration_ms / 1000, introMs / 1000);
          if (active !== requestId) return;
          if (!data || found.synced) data = found;
          save = true;
        } catch (error) {
          if (active !== requestId) return;
          if (!data) throw error;
        }
      }
      if (!data) return;
      const parsed = data.synced ? parseLrc(data.synced, data.timingOffsetMs) : null;
      const lyrics = parsed?.lines.length ? parsed : null;
      const plainLyrics = lyrics ? null : data.plain;
      const notFound = !lyrics && !plainLyrics && !data.instrumental;
      if (refresh && notFound && same && (previous.lyrics || previous.plainLyrics || previous.isInstrumental)) {
        set({ isLoading: false, error: "No updated lyrics found. Showing the saved version." });
        return;
      }
      if (save && !notFound) {
        try {
          await saveLyrics(track.id, data, track.duration_ms, introMs);
        } catch (error) {
          useLogStore.getState().addEntry("WARN", `Could not cache lyrics: ${String(error)}`);
        }
      }
      if (active === requestId) set({ fromFile:false, lyrics, plainLyrics, isInstrumental: data.instrumental, isLoading: false, notFound });
    } catch (error) {
      if (active !== requestId) return;
      set({ error: "Lyrics could not be loaded. Try again.", isLoading: false });
      useLogStore.getState().addEntry("WARN", String(error));
    }
  },

  clear: () => {
    ++requestId;
    set({
      error: null,
      fromFile: false,
      currentTrackId: null,
      lyrics: null,
      plainLyrics: null,
      isInstrumental: false,
      isLoading: false,
      notFound: false,
    });
  },
}));

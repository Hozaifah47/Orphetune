import { useNetwork } from "@/stores/networkStore";
import { create } from "zustand";
import {
  getCachedLyrics,
  localLyrics,
  saveLyrics,
  fetchLyrics,
  parseLrc,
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

  loadLyricsForTrack: (track: TrackRow, refresh?: boolean) => Promise<void>;
  clear: () => void;
}

let requestId = 0;

export const useLyricsStore = create<LyricsState>((set, get) => ({
  fromFile: false,
  currentTrackId: null,
  lyrics: null,
  plainLyrics: null,
  isInstrumental: false,
  isLoading: false,
  notFound: false,

  error: null,

  loadLyricsForTrack: async (track, refresh = false) => {
    const previous = get();
    const same = previous.currentTrackId === track.id;
    if (same && !refresh && (previous.isLoading || previous.lyrics || previous.plainLyrics || previous.isInstrumental || previous.notFound)) return;
    if (!same) get().clear();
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
      const available = cached && (cached.synced || cached.plain || cached.instrumental);
      const { offline, automaticLyrics } = useNetwork.getState();
      if (!available && (offline || (!refresh && !automaticLyrics))) {
        set({ isLoading: false, error: offline ? "Lyrics unavailable offline for this track." : "Automatic lookup is off. Select Refetch to look up lyrics." });
        return;
      }
      const data = available
        ? { synced: cached.synced, plain: cached.plain, instrumental: Boolean(cached.instrumental) }
        : await fetchLyrics(track.artist, track.title, track.album, Math.max(0, track.duration_ms / 1000));
      if (active !== requestId) return;
      const parsed = data.synced ? parseLrc(data.synced) : null;
      const lyrics = parsed?.lines.length ? parsed : null;
      const plainLyrics = lyrics ? null : data.plain;
      const notFound = !lyrics && !plainLyrics && !data.instrumental;
      if (refresh && notFound && same && (previous.lyrics || previous.plainLyrics || previous.isInstrumental)) {
        set({ isLoading: false, error: "No updated lyrics found. Showing the saved version." });
        return;
      }
      if ((!cached || refresh) && !notFound) {
        try {
          await saveLyrics(track.id, data);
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

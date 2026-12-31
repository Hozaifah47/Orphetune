import { listening } from "@/services/listening";
import { useMediaDefaults } from "@/stores/mediaDefaults";
import { useNetwork } from "@/stores/networkStore";
import { readEq, type GainTags } from "@/services/equalizer";
import { useCollections } from "./collectionStore";
import { create } from "zustand";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { audioEngine, type EqSettings } from "@/services/audioEngine";
import { useAppStore } from "./appStore";
import { getAllTracks, getSetting, setSetting, type TrackRow } from "@/services/db";
import { useLogStore } from "./logStore";

export type RepeatMode = "off" | "all" | "one";

interface PlayerState {
  queue: TrackRow[];
  originalQueue: TrackRow[];
  currentIndex: number;
  currentTrack: TrackRow | null;
  isPlaying: boolean;
  isStarting: boolean;
  playbackNotice: string | null;
  currentTime: number;
  duration: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  eq: EqSettings;
  isEqOpen: boolean;
  initialized: boolean;

  initSettings: () => Promise<void>;
  playTrack: (track: TrackRow, newQueue?: TrackRow[], ordered?: boolean, startSeconds?: number) => Promise<void>;
  refreshMetadata: (tracks: TrackRow[]) => void;
  enqueue: (track: TrackRow) => void;
  enqueueMany: (tracks: TrackRow[]) => void;
  removeQueued: (track: TrackRow) => void;
  setQueue: (newQueue: TrackRow[], startIndex?: number) => Promise<void>;
  togglePlay: () => Promise<void>;
  play: () => Promise<void>;
  pause: () => void;
  next: () => Promise<void>;
  previous: () => Promise<void>;
  introEnd: number;
  markIntro: (seconds: number) => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  applyEq: (value: Partial<EqSettings>) => void;
  resetEq: () => void;
  setIsEqOpen: (open: boolean) => void;
  updateTime: (current: number, duration: number) => void;
  handleTrackEnded: () => void;
  handleTrackError: (errorDetails?: string) => void;
}

function fisherYatesShuffle<T>(array: T[]): T[] {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = result[i]!;
    result[i] = result[j]!;
    result[j] = temp;
  }
  return result;
}

function updateMediaSession(track: TrackRow | null) {
  if (!("mediaSession" in navigator)) return;

  if (!track) {
    navigator.mediaSession.metadata = null;
    return;
  }

  const artwork: MediaImage[] = [];
  if (track.cover_path) {
    artwork.push({
      src: track.cover_path.startsWith("data:image/jpeg;base64,") ? track.cover_path : convertFileSrc(track.cover_path),
      sizes: "512x512",
      type: "image/jpeg",
    });
  }

  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album,
    artwork,
  });
}

const missingIntroTtlMs = 24 * 60 * 60 * 1000;

function saveIntro(track: TrackRow, seconds: number, expiresAt?: number, localChecked?: boolean) {
  return persistSetting("intro_" + track.id, JSON.stringify({
    seconds, size: track.size, mtime: track.mtime, durationMs: track.duration_ms, expiresAt, localChecked,
  }));
}

function readIntro(track: TrackRow, raw: string | null) {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    const legacy = typeof value === "number";
    if (!legacy && (value?.size !== track.size || value?.mtime !== track.mtime ||
        value?.durationMs !== track.duration_ms)) return null;
    if (!legacy && value.expiresAt !== undefined &&
        !Number.isFinite(value.expiresAt)) return null;
    const seconds = legacy ? value : value.seconds;
    if (!Number.isFinite(seconds) || seconds < 0 || seconds >= track.duration_ms / 1000) return null;
    const expiresAt: number | undefined = legacy ? undefined : value.expiresAt;
    return { seconds: seconds as number, legacy, expiresAt, localChecked: value.localChecked === true };
  } catch {
    return null;
  }
}

const pendingSettings = new Map<string, string>();
let savingSettings = false;

async function persistSetting(key: string, value: string): Promise<void> {
  pendingSettings.set(key, value);
  if (savingSettings) return;
  savingSettings = true;
  try {
    for (const [name, latest] of pendingSettings) {
      pendingSettings.delete(name);
      try {
        await setSetting(name, latest);
      } catch (error) {
        useLogStore.getState().addEntry("WARN", `Could not save player settings: ${String(error)}`);
      }
    }
  } finally {
    savingSettings = false;
  }
}

let gainRequest = 0;
async function loadGainTags() {
  const revision = ++gainRequest;
  const { currentTrack, eq } = usePlayerStore.getState();
  audioEngine.setGainTags(null);
  if (!currentTrack || currentTrack.id < 0 || eq.normalization === "off") return;
  const tags = await invoke<GainTags>("replay_gain", {path:currentTrack.path}).catch(() => null);
  if (revision === gainRequest && usePlayerStore.getState().currentTrack === currentTrack) audioEngine.setGainTags(tags);
}

let playbackRequest = 0;
let streamId = 0;
let activeStream: { path: string; url: string } | null = null;

export async function playServerStream(url: string, song: {title:string; artist:string | null; album:string | null; duration?:number; suffix:string | null}, position?:number) {
  const id = --streamId;
  const track: TrackRow = {id, path:"server-stream:" + id, mtime:0, size:0, title:song.title,
    artist:song.artist ?? "", album:song.album ?? "", track_no:null, duration_ms:(song.duration ?? 0) * 1000,
    format:song.suffix ?? "", cover_path:null};
  activeStream = {path:track.path, url};
  await usePlayerStore.getState().playTrack(track, [track], false, position);
  return track.path;
}

let loadedTrack: TrackRow | null = null;
const failedPaths = new Set<string>();

export const usePlayerStore = create<PlayerState>((set, get) => ({
  queue: [],
  originalQueue: [],
  currentIndex: -1,
  currentTrack: null,
  isPlaying: false,
  isStarting: false,
  playbackNotice: null,
  currentTime: 0,
  duration: 0,
  volume: 0.8,
  shuffle: false,
  repeat: "off",
  eq: readEq(null),
  isEqOpen: false,
  initialized: false,

  initSettings: async () => {
    if (get().initialized) return;

    try {
      const volStr = await getSetting("player_volume");
      const shufStr = await getSetting("player_shuffle");
      const repStr = await getSetting("player_repeat");
      const eqStr = await getSetting("player_eq");

      const savedVolume = volStr === null ? NaN : Number(volStr);
      const volume = Number.isFinite(savedVolume) ? Math.max(0, Math.min(1, savedVolume)) : 0.8;
      const shuffle = shufStr === "true";
      const repeat =
        repStr === "all" || repStr === "one" || repStr === "off"
          ? (repStr as RepeatMode)
          : "off";

      let eq = readEq(null);
      try {
        if (eqStr) eq = readEq(JSON.parse(eqStr));
      } catch {
        useLogStore.getState().addEntry("WARN", "Saved equalizer settings could not be read.");
      }

      audioEngine.setVolume(volume);
      audioEngine.setAllEq(eq);

      set({
        volume,
        shuffle,
        repeat,
        eq,
        initialized: true,
      });

      audioEngine.setCallbacks({
        onProgress: position => {
          if (get().isPlaying) listening.update(position);
        },
        onEnded: () => {
          if (loadedTrack && loadedTrack === get().currentTrack) get().handleTrackEnded();
        },
        onError: (err) => {
          const track = get().currentTrack;
          if (!loadedTrack || track !== loadedTrack) return;
          const msg = err && "message" in err ? err.message : "decode error";
          get().handleTrackError(
            track ? `${track.path} (${msg})` : `Playback error (${msg})`,
          );
        },
      });

      if ("mediaSession" in navigator) {
        navigator.mediaSession.setActionHandler("play", () => {
          void get().play();
        });
        navigator.mediaSession.setActionHandler("pause", () => {
          get().pause();
        });
        navigator.mediaSession.setActionHandler("previoustrack", () => {
          void get().previous();
        });
        navigator.mediaSession.setActionHandler("nexttrack", () => {
          void get().next();
        });
        navigator.mediaSession.setActionHandler("seekto", (details) => {
          if (details.seekTime != null) {
            get().seek(details.seekTime);
          }
        });
        navigator.mediaSession.setActionHandler("seekbackward", (details) => {
          const offset = details.seekOffset || useMediaDefaults.getState().values.seekSeconds * 2;
          get().seek(get().currentTime - offset);
        });
        navigator.mediaSession.setActionHandler("seekforward", (details) => {
          const offset = details.seekOffset || useMediaDefaults.getState().values.seekSeconds * 2;
          get().seek(get().currentTime + offset);
        });
      }
    } catch {
      set({ initialized: true });
    }
  },

  playTrack: async (track: TrackRow, newQueue?: TrackRow[], ordered = false, startSeconds?: number) => {
    const request = ++playbackRequest;
    if (get().isPlaying) listening.update(audioEngine.getCurrentTime(), "pause");
    void listening.discard();
    loadedTrack = null;
    audioEngine.pause();
    if (newQueue) failedPaths.clear();
    let {queue, originalQueue} = get();
    if (newQueue) {
      let index = newQueue.indexOf(track);
      if (index < 0) index = newQueue.findIndex(item => item.id === track.id);
      originalQueue = newQueue.map(item => ({ ...item }));
      track = originalQueue[index] ?? { ...track };
      if (index < 0) originalQueue = [track, ...originalQueue];
      queue = get().shuffle && !ordered ? [track, ...fisherYatesShuffle(originalQueue.filter(item => item !== track))] : [...originalQueue];
    } else if (!queue.includes(track)) {
      track = queue.find(item => item.id === track.id) ?? { ...track };
      if (!queue.includes(track)) {
        originalQueue = [...originalQueue, track];
        queue = [...queue, track];
      }
    }
    const resolvedIndex = queue.indexOf(track);

    set({
      queue,
      originalQueue,
      currentIndex: resolvedIndex,
      currentTrack: track,
      playbackNotice: null,
      introEnd: 0,
      isPlaying: false,
      isStarting: true,
      currentTime: 0,
      duration: track.duration_ms / 1000,
    });

    try {
      updateMediaSession(track);
      if (track.id >= 0 && activeStream) {
        activeStream = null;
        await invoke("close_remote_stream");
      }
      if (track.id < 0 && (activeStream?.path !== track.path || useNetwork.getState().offline)) throw new Error("Reconnect to the server to stream this song.");
      const url = track.id < 0 ? activeStream!.url : await invoke<string | null>("playback_url", { path: track.path });
      if (request !== playbackRequest) return;
      const key = "intro_" + track.id;
      const marker = track.id < 0 ? null : await Promise.resolve(getSetting(key)).catch(() => null);
      if (request !== playbackRequest) return;
      const cached = readIntro(track, marker);
      let saved = cached?.seconds ?? 0;
      if (cached?.legacy) void saveIntro(track, saved);
      const videoId = track.id >= 0 && track.path.match(/\[([A-Za-z0-9_-]{11})\]\.[a-z0-9]+$/i)?.[1];
      if (videoId && (!cached || cached.expiresAt !== undefined)) {
        const duration = track.duration_ms / 1000;
        let checked = cached?.localChecked;
        if (!checked && duration >= 8) {
          set({ playbackNotice: "Checking the opening audio…" });
          const local = await invoke<number>("local_intro", { path: track.path }).catch(() => null);
          if (request !== playbackRequest) return;
          if (local !== null && local > 0 && local < duration) saved = local;
          checked = local === 0 || saved > 0;
        }
        let expiresAt = cached?.expiresAt ?? 0;
        if (!saved && expiresAt <= Date.now() && !useNetwork.getState().offline) {
          set({ playbackNotice: "Checking for a reported intro ad…" });
          const result = await invoke<number>("lookup_intro", { videoId, duration }).catch(() => null);
          if (request !== playbackRequest) return;
          if (result === 0) expiresAt = Date.now() + missingIntroTtlMs;
          else if (result !== null && result > 0 && result < duration) saved = result;
        }
        if (saved) void saveIntro(track, saved);
        else if ((checked && !cached?.localChecked) || expiresAt > (cached?.expiresAt ?? 0)) {
          void saveIntro(track, 0, expiresAt, checked);
        }
      }
      if (request !== playbackRequest) return;
      const introEnd = saved > 0 && saved < track.duration_ms / 1000 ? saved : 0;
      set({ introEnd, playbackNotice: null });
      await loadGainTags();
      if (request !== playbackRequest) return;
      const start = startSeconds !== undefined && Number.isFinite(startSeconds)
        ? Math.max(introEnd, Math.min(startSeconds, track.duration_ms / 1000)) : introEnd;
      await audioEngine.loadAndPlay(url ?? convertFileSrc(track.path), start);
      if (request !== playbackRequest) return;
      loadedTrack = get().currentTrack;
      if (track.id >= 0) {
        const collections = useCollections.getState();
        void collections.played(track.id);
        if (collections.historyEnabled) listening.begin(track.id, get().duration - introEnd, start);
      }
      failedPaths.clear();
      set({ isPlaying: true, isStarting: false });
    } catch (e) {
      if (request !== playbackRequest) return;
      get().handleTrackError(
        `Failed to play ${track.path}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  },

  refreshMetadata: tracks => {
    const byId = new Map(tracks.map(track => [track.id, track]));
    const entries = new Map<TrackRow, TrackRow>();
    function refreshed(entry: TrackRow) {
      const saved = entries.get(entry);
      if (saved) return saved;
      const metadata = byId.get(entry.id);
      if (!metadata) return entry;
      // Queue entries for repeated plays have distinct identities.
      const updated = { ...metadata };
      entries.set(entry, updated);
      return updated;
    }
    const state = get();
    const currentTrack = state.currentTrack && refreshed(state.currentTrack);
    if (loadedTrack) loadedTrack = refreshed(loadedTrack);
    set({ currentTrack, queue: state.queue.map(refreshed), originalQueue: state.originalQueue.map(refreshed) });
    if (currentTrack) updateMediaSession(currentTrack);
  },

  enqueue: track => get().enqueueMany([track]),

  enqueueMany: tracks => {
    const entries = tracks.map(track => ({ ...track }));
    set(state => ({ queue: [...state.queue, ...entries], originalQueue: [...state.originalQueue, ...entries] }));
  },

  removeQueued: entry => {
    const {queue, originalQueue, currentTrack, currentIndex, isPlaying} = get();
    const remaining = queue.filter(item => item !== entry);
    set({queue: remaining, originalQueue: originalQueue.filter(item => item !== entry),
      currentIndex: currentTrack ? remaining.indexOf(currentTrack) : -1});
    if (currentTrack !== entry) return;
    get().pause();
    set({currentTrack: null, currentTime: 0, duration: 0});
    const next = remaining[Math.min(currentIndex, remaining.length - 1)];
    if (next && isPlaying) void get().playTrack(next);
  },

  setQueue: async (tracks, index = 0) => {
    const track = tracks[index];
    if (track) await get().playTrack(track, tracks);
    else if (tracks.length === 0) {
      get().pause();
      set({queue: [], originalQueue: [], currentTrack: null, currentIndex: -1, currentTime: 0, duration: 0});
    }
  },

  togglePlay: async () => {
    if (get().isPlaying || get().isStarting) get().pause();
    else await get().play();
  },

  play: async () => {
    if (get().isStarting || get().isPlaying) return;
    const { currentTrack, queue, currentIndex } = get();
    if (!currentTrack) {
      const queued = queue[Math.max(0, currentIndex)];
      if (queued) return get().playTrack(queued);
      const request = ++playbackRequest;
      set({ isStarting: true });
      try {
        const tracks = await getAllTracks();
        if (request !== playbackRequest) return;
        const recentId = useCollections.getState().recent[0];
        const first = tracks.find(track => track.id === recentId) ?? tracks[0];
        if (first) return get().setQueue([first, ...tracks.filter(track => track.id !== first.id)]);
        set({ isStarting: false, playbackNotice: "Choose a music folder or download a song to start playback." });
        useAppStore.getState().setView("library");
      } catch {
        if (request === playbackRequest) set({ isStarting: false, playbackNotice: "Could not load the music library." });
      }
      return;
    }
    if (loadedTrack !== currentTrack || failedPaths.has(currentTrack.path)) {
      failedPaths.clear();
      await get().playTrack(currentTrack, undefined, false, get().currentTime);
      return;
    }
    const request = ++playbackRequest;
    set({ isStarting: true, isPlaying: false });
    try {
      listening.resetPosition(audioEngine.getCurrentTime());
      await audioEngine.play();
      if (request !== playbackRequest) return;
      set({ isPlaying: true, isStarting: false });
    } catch (e) {
      if (request !== playbackRequest) return;
      get().handleTrackError(
        `Playback failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  },

  pause: () => {
    ++playbackRequest;
    if (get().isPlaying) listening.update(audioEngine.getCurrentTime(), "pause");
    audioEngine.pause();
    set({ isPlaying: false, isStarting: false, playbackNotice: null });
  },

  next: async () => {
    const { queue, currentIndex, repeat } = get();
    if (queue.length === 0) return;

    let nextIndex = currentIndex + 1;
    if (nextIndex >= queue.length) {
      if (repeat === "all") {
        nextIndex = 0;
      } else {
        get().pause();
        get().seek(get().introEnd);
        return;
      }
    }

    const nextTrack = queue[nextIndex];
    if (nextTrack) {
      await get().playTrack(nextTrack);
    }
  },

  previous: async () => {
    const { queue, currentIndex, currentTime } = get();
    if (queue.length === 0) return;

    if (currentTime > get().introEnd + 3) {
      get().seek(get().introEnd);
      return;
    }

    let prevIndex = currentIndex - 1;
    if (prevIndex < 0) {
      prevIndex = queue.length - 1;
    }

    const prevTrack = queue[prevIndex];
    if (prevTrack) {
      await get().playTrack(prevTrack);
    }
  },

  introEnd: 0,
  markIntro: (seconds) => {
    const { currentTrack, duration } = get();
    if (get().isStarting || !currentTrack || !Number.isFinite(seconds) || seconds < 0 || seconds >= duration) return;
    set({ introEnd: seconds });
    void saveIntro(currentTrack, seconds);
  },
  seek: (seconds: number) => {
    if (get().isStarting || !Number.isFinite(seconds) || !get().currentTrack) return;
    const position = Math.max(0, Math.min(seconds, get().duration));
    if (get().isPlaying) listening.update(audioEngine.getCurrentTime());
    listening.resetPosition(position);
    if (loadedTrack === get().currentTrack) audioEngine.seek(position);
    set({ currentTime: position });
  },

  setVolume: (volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    audioEngine.setVolume(clamped);
    set({ volume: clamped });
    void persistSetting("player_volume", String(clamped));
  },

  toggleShuffle: () => {
    const { shuffle, originalQueue, currentTrack } = get();
    const newShuffle = !shuffle;

    if (newShuffle) {
      if (currentTrack) {
        const rest = originalQueue.filter((t) => t !== currentTrack);
        const shuffledRest = fisherYatesShuffle(rest);
        const newQueue = [currentTrack, ...shuffledRest];
        set({ shuffle: true, queue: newQueue, currentIndex: 0 });
      } else {
        const newQueue = fisherYatesShuffle(originalQueue);
        set({ shuffle: true, queue: newQueue, currentIndex: 0 });
      }
    } else {
      let restoredIndex = 0;
      if (currentTrack) {
        const found = originalQueue.indexOf(currentTrack);
        if (found >= 0) restoredIndex = found;
      }
      set({
        shuffle: false,
        queue: [...originalQueue],
        currentIndex: restoredIndex,
      });
    }

    void persistSetting("player_shuffle", String(newShuffle));
  },

  toggleRepeat: () => {
    const { repeat } = get();
    const modes: RepeatMode[] = ["off", "all", "one"];
    const nextIdx = (modes.indexOf(repeat) + 1) % modes.length;
    const newRepeat = modes[nextIdx] ?? "off";

    set({ repeat: newRepeat });
    void persistSetting("player_repeat", newRepeat);
  },

  applyEq: value => {
    const previous = get().eq;
    const eq = readEq({ ...previous, ...value });
    set({ eq });
    audioEngine.setAllEq(eq);
    if (previous.normalization !== eq.normalization) void loadGainTags();
    void persistSetting("player_eq", JSON.stringify(eq));
  },

  resetEq: () => {
    get().applyEq({ bass: 0, mid: 0, treble: 0, preamp: 0, bands: readEq(null).bands });
  },

  setIsEqOpen: (open: boolean) => {
    set({ isEqOpen: open });
  },

  updateTime: (current: number, duration: number) => {
    set({ currentTime: current, duration: duration || get().duration });
  },

  handleTrackEnded: () => {
    listening.update(audioEngine.getCurrentTime(), "ended");
    loadedTrack = null;
    const { repeat, currentTrack } = get();
    if (repeat === "one" && currentTrack) {
      void get().playTrack(currentTrack);
    } else {
      void get().next();
    }
  },

  handleTrackError: (errorDetails?: string) => {
    const log = useLogStore.getState().addEntry;
    log("ERR", errorDetails || "Playback error on current track");
    const { currentTrack, queue, currentIndex, repeat } = get();
    if (!currentTrack) return;
    failedPaths.add(currentTrack.path);
    const upcoming = queue.slice(currentIndex + 1);
    if (repeat === "all") upcoming.push(...queue.slice(0, currentIndex));
    const next = upcoming.find(track => !failedPaths.has(track.path));
    if (next) {
      void get().playTrack(next);
    } else {
      get().pause();
      const missing = /no such file|cannot find the file|os error 2\b/i.test(errorDetails ?? "");
      set({ playbackNotice: missing
        ? "Audio file missing. Restore the file or download it again."
        : "Playback failed. Open Diagnostics for details." });
      log("WARN", "Playback stopped. No playable tracks remain in this queue.");
    }
  },
}));

useNetwork.subscribe((state, previous) => {
  if (state.offline && !previous.offline && activeStream) {
    activeStream = null;
    void usePlayerStore.getState().setQueue([]);
    void invoke("close_remote_stream");
  }
});

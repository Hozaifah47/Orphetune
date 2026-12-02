import { useNetwork } from "@/stores/networkStore";
import { usePlayerStore } from "./playerStore";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import {
  getAllTracks,
  getKnownFiles,
  upsertTracks,
  updateAlbumCover,
  getSetting,
  setSetting,
  searchTracks,
} from "@/services/db";
import { fetchCoverArt, scanLibrary } from "@/services/tauriCommands";
import { useLogStore } from "./logStore";
import type { TrackRow } from "@/services/db";
import type { ScanEventData } from "@/services/tauriCommands";

export interface Album {
  key: string;
  name: string;
  artist: string;
  coverPath: string | null;
  trackIds: number[];
  totalDurationMs: number;
}

interface LibraryState {
  tracks: TrackRow[];
  albums: Album[];
  isScanning: boolean;
  loadingCovers: boolean;
  scanProgress: { scanned: number; total: number } | null;
  libraryPath: string | null;
  folders: string[];
  changeFolder: (path: string, remove: boolean) => Promise<void>;
  initialized: boolean;
  scanOnStartup: boolean;
  setScanOnStartup: (enabled: boolean) => Promise<void>;
  onlineArt: boolean;
  setOnlineArt: (enabled: boolean) => Promise<void>;

  init: () => Promise<void>;
  pickFolder: (reportError?: boolean) => Promise<void>;
  startScan: (dirs: string[]) => Promise<void>;
  rescan: () => Promise<void>;
  loadTracks: () => Promise<void>;
  localSearch: (query: string) => Promise<TrackRow[]>;
}

function groupAlbums(tracks: TrackRow[]): Album[] {
  const map = new Map<string, Album>();
  for (const t of tracks) {
    const key = `${t.artist}|||${t.album}`;
    let album = map.get(key);
    if (!album) {
      album = {
        key,
        name: t.album,
        artist: t.artist,
        coverPath: t.cover_path,
        trackIds: [],
        totalDurationMs: 0,
      };
      map.set(key, album);
    }
    album.trackIds.push(t.id);
    album.totalDurationMs += t.duration_ms;
    if (!album.coverPath && t.cover_path) {
      album.coverPath = t.cover_path;
    }
  }
  return Array.from(map.values());
}

const pendingScans = new Set<string>();

export const useLibraryStore = create<LibraryState>((set, get) => ({
  tracks: [],
  albums: [],
  isScanning: false,
  loadingCovers: false,
  scanProgress: null,
  libraryPath: null,
  folders: [],
  initialized: false,
  scanOnStartup: false,
  setScanOnStartup: async enabled => {
    await setSetting("scan_on_startup", String(enabled));
    set({ scanOnStartup: enabled });
  },
  onlineArt: false,
  setOnlineArt: async (enabled) => {
    await setSetting("online_art", String(enabled));
    set({ onlineArt: enabled });
    if (enabled) void fillMissingCovers();
  },

  init: async () => {
    if (get().initialized) return;
    const folders = await invoke<string[]>("library_folders");
    const path = folders[0] ?? null;
    const [tracks, art, scan] = await Promise.all([
      getAllTracks(), getSetting("online_art"), getSetting("scan_on_startup"),
    ]);
    if (get().initialized) return;
    const scanOnStartup = scan === "true";
    set({
      libraryPath: path, folders,
      tracks,
      albums: groupAlbums(tracks),
      onlineArt: art === "true",
      scanOnStartup,
      initialized: true,
    });
    if (scanOnStartup && folders.length) {
      await get().startScan(folders);
      return;
    }
    const prior = await getSetting("scanned_folders");
    const scanned = new Set<string | null>(prior ? JSON.parse(prior) : [await getSetting("library_path")]);
    const pending = folders.filter(dir => !scanned.has(dir));
    if (pending.length) await get().startScan(pending);
    else if (path && get().onlineArt) void fillMissingCovers();
  },

  pickFolder: async (reportError = false) => {
    try {
      const dir = await invoke<string | null>("choose_library");
      if (!dir) return;
      const folders = await invoke<string[]>("library_folders");
      set({ libraryPath: folders[0] ?? null, folders });
      await get().startScan([dir]);
    } catch (error) {
      useLogStore.getState().addEntry("ERR", String(error));
      if (reportError) throw error;
    }
  },

  changeFolder: async (path, remove) => {
    const folders = await invoke<string[]>("change_library_folder", {path, remove});
    set({folders, libraryPath: folders[0] ?? null});
  },

  startScan: async (dirs) => {
    for (const dir of dirs) pendingScans.add(dir);
    if (get().isScanning) return;
    const addLog = useLogStore.getState().addEntry;
    set({ isScanning: true, scanProgress: null });

    try {
      const knownFiles = await getKnownFiles();

      const handleEvent = async (evt: ScanEventData) => {
        switch (evt.event) {
          case "Log":
            addLog(
              evt.data.level as "INFO" | "FETCH" | "WARN" | "ERR",
              evt.data.message,
            );
            break;
          case "Tracks":
            await upsertTracks(evt.data.tracks);
            break;
          case "Progress":
            set({ scanProgress: evt.data });
            break;
          case "Complete":
            addLog(
              "INFO",
              `Scan done: ${String(evt.data.new_tracks)} new, ${String(evt.data.skipped)} unchanged`,
            );
            break;
        }
      };

      const saved = await getSetting("scanned_folders");
      const completed = new Set<string>(saved ? JSON.parse(saved) : []);
      for (const dir of pendingScans) {
        pendingScans.delete(dir);
        try {
          await scanLibrary(dir, knownFiles, handleEvent);
          completed.add(dir);
          await setSetting("scanned_folders", JSON.stringify([...completed]));
        } catch (error) {
          addLog("ERR", `Scan failed for ${dir}: ${String(error)}`);
        }
      }
    } catch (e) {
      pendingScans.clear();
      addLog("ERR", `Scan failed: ${String(e)}`);
    } finally {
      try {
        await get().loadTracks();
        if (get().onlineArt) void fillMissingCovers();
      } catch (error) {
        addLog("ERR", `Library refresh failed: ${String(error)}`);
      } finally {
        set({ isScanning: false, scanProgress: null });
        if (pendingScans.size) void get().startScan([]);
      }
    }
  },

  rescan: async () => {
    await get().startScan(get().folders);
  },

  loadTracks: async () => {
    const tracks = await getAllTracks();
    set({ tracks, albums: groupAlbums(tracks) });
    usePlayerStore.getState().refreshMetadata(tracks);
  },

  localSearch: async (query: string) => {
    if (!query.trim()) return get().tracks;
    return searchTracks(query);
  },
}));

async function fillMissingCovers(): Promise<void> {
  const store = useLibraryStore;
  if (useNetwork.getState().offline || store.getState().loadingCovers) return;
  store.setState({ loadingCovers: true });
  try {
    const albums = store.getState().albums.filter(album => !album.coverPath && album.name !== "Unknown Album");
    for (const {artist, name} of albums) {
      if (useNetwork.getState().offline || !store.getState().onlineArt) break;
      const result = await fetchCoverArt(artist, name, event => {
        if (event.event === "Log") useLogStore.getState().addEntry("FETCH", event.data.message);
      });
      if (result.coverPath) {
        await updateAlbumCover(artist, name, result.coverPath);
        store.setState(state => ({
          albums: state.albums.map(album => album.artist === artist && album.name === name
            ? { ...album, coverPath: result.coverPath } : album),
          tracks: state.tracks.map(track => track.artist === artist && track.album === name && !track.cover_path
            ? { ...track, cover_path: result.coverPath } : track),
        }));
      }
    }
  } catch (error) {
    useLogStore.getState().addEntry("WARN", `Artwork lookup failed: ${String(error)}`);
  } finally {
    store.setState({ loadingCovers: false });
  }
}

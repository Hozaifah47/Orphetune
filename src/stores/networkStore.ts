import { create } from "zustand";
import { getSetting, setSetting } from "@/services/db";

interface NetworkState {
  offline: boolean;
  automaticLyrics: boolean;
  load: () => Promise<void>;
  setOffline: (enabled: boolean) => Promise<void>;
  setAutomaticLyrics: (enabled: boolean) => Promise<void>;
}

export const useNetwork = create<NetworkState>(set => ({
  offline: false,
  automaticLyrics: true,
  load: async () => {
    try {
      const [offline, lyrics] = await Promise.all([getSetting("offline_mode"), getSetting("automatic_lyrics")]);
      set({offline: offline === "true", automaticLyrics: lyrics !== "false"});
    } catch { set({offline: true}); }
  },
  setOffline: async enabled => {
    await setSetting("offline_mode", String(enabled));
    set({offline: enabled});
  },
  setAutomaticLyrics: async enabled => {
    await setSetting("automatic_lyrics", String(enabled));
    set({automaticLyrics: enabled});
  },
}));

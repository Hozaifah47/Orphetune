import { create } from "zustand";
import { Channel, invoke } from "@tauri-apps/api/core";
import { saveDownload } from "@/services/db";
import type { ScannedTrack } from "@/services/tauriCommands";
import { useLibraryStore } from "./libraryStore";
import { usePlayerStore } from "./playerStore";
import { usePlaylistStore } from "./playlistStore";

export interface Song { id: string; duration?: number; suffix: string | null; title: string; artist: string | null; album: string | null }
interface Transfer { active: boolean; message: string; cancelId: string | null; source: { server: string; songId: string; path: string } | null }
export const useRemoteTransfer = create<Transfer>(() => ({active:false, message:"", cancelId:null, source:null}));
function setTransfer(message: string) { useRemoteTransfer.setState({message}); }

export async function saveAndPlay(server: string, key: string, song: Song, startSeconds?: number) {
  if (useRemoteTransfer.getState().active) return;
  useRemoteTransfer.setState({active:true, cancelId:null});
  const previousPlayer = usePlayerStore.getState();
  setTransfer("Preparing download…");
  let receiving = true;
  try {
    if (!useLibraryStore.getState().libraryPath) await useLibraryStore.getState().pickFolder(true);
    const directory = useLibraryStore.getState().libraryPath;
    if (!directory) {setTransfer(""); return;}
    setTransfer("Downloading " + song.title);
    const progress = new Channel<{stage:"downloading"; percent:number | null} | {stage:"saving"}>();
    progress.onmessage = event => {
      if (!receiving) return;
      if (event.stage === "saving") {
        receiving = false;
        useRemoteTransfer.setState({message:"Saving " + song.title, cancelId:null});
      } else {
        const percent = event.percent === null ? "" : " · " + event.percent + "%";
        useRemoteTransfer.setState({message:"Downloading " + song.title + percent, cancelId:"server:" + progress.id});
      }
    };
    const track = await invoke<ScannedTrack>("save_remote_song", {server,key,song,directory,progress});
    await saveDownload(track);
    await Promise.all([useLibraryStore.getState().loadTracks(), usePlaylistStore.getState().loadPlaylists()]);
    const saved = useLibraryStore.getState().tracks.find(t => t.path === track.path);
    if (!saved) throw new Error("Track saved. Rescan the library to play it.");
    useRemoteTransfer.setState({message:"Saved to Downloads", source:{server:server.trim(), songId:song.id, path:saved.path}});
    const player = usePlayerStore.getState();
    if (player.currentTrack?.id === previousPlayer.currentTrack?.id && player.isPlaying === previousPlayer.isPlaying) {
      await player.playTrack(saved, [saved], false, startSeconds);
    }
  } catch (reason) { setTransfer(String(reason)); }
  finally { receiving = false; useRemoteTransfer.setState({active:false, cancelId:null}); }
}

import { useEffect, useRef } from "react";
import { audioEngine } from "@/services/audioEngine";
import { usePlayerStore } from "@/stores/playerStore";

export function useAudioEngine() {
  const initSettings = usePlayerStore((s) => s.initSettings);
  const updateTime = usePlayerStore((s) => s.updateTime);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  const animFrameRef = useRef<number | null>(null);

  useEffect(() => {
    void initSettings();

    // A keyboard gesture must unlock audio even when the pointer is unused.
    const unlockAudio = () => {
      void audioEngine.ensureContext();
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };

    window.addEventListener("pointerdown", unlockAudio, { once: true });
    window.addEventListener("keydown", unlockAudio, { once: true });

    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, [initSettings]);

  useEffect(() => {
    const tick = () => {
      const cur = audioEngine.getCurrentTime();
      const dur = audioEngine.getDuration();
      updateTime(cur, dur);
      animFrameRef.current = requestAnimationFrame(tick);
    };

    if (isPlaying) {
      animFrameRef.current = requestAnimationFrame(tick);
    } else if (!usePlayerStore.getState().isStarting) {
      const cur = audioEngine.getCurrentTime();
      const dur = audioEngine.getDuration();
      updateTime(cur, dur);
    }

    return () => {
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [isPlaying, updateTime]);
}

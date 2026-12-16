import { lazy, Suspense } from "react";
import { usePlayerStore } from "@/stores/playerStore";

const TrackLyrics = lazy(() => import("./TrackLyrics"));

export type Mode = "page" | "compact" | "side";

export function LyricsView({mode="page"}: {mode?: Mode}) {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  if (currentTrack && currentTrack.id < 0) return <p className="p-4 text-muted">Save this server song to Downloads to use lyrics.</p>;
  return <Suspense fallback={<p className="p-4 text-muted">Loading lyrics…</p>}>
    <TrackLyrics mode={mode} key={currentTrack?.id ?? "empty"} />
  </Suspense>;
}

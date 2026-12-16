import { getDb } from "./db";
import { useLogStore } from "@/stores/logStore";

export class ListeningSession {
  private position: number;
  private sampledAt = performance.now();
  private listened = 0;
  private saved = 0;
  private readonly threshold: number;
  private readonly started = Date.now();
  private readonly id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");

  constructor(private readonly trackId: number, duration: number, position: number) {
    this.position = position;
    this.threshold = duration > 0 ? Math.min(30, duration / 2) : 30;
  }

  resetPosition(position: number) {
    this.position = position;
    this.sampledAt = performance.now();
  }

  sample(position: number, event: "progress" | "pause" | "ended" = "progress") {
    const elapsed = (performance.now() - this.sampledAt) / 1000;
    const advance = position - this.position;
    this.resetPosition(position);
    if (advance > 0 && advance <= elapsed + 1.5) this.listened += advance;
    if (this.listened < this.threshold) return;
    if (event === "progress" && this.saved && this.listened - this.saved < 10) return;
    this.saved = this.listened;
    return [this.id, this.trackId, this.started, Math.round(this.listened * 1000), Number(event === "ended")];
  }
}

let session: ListeningSession | undefined;
let writing = Promise.resolve();

export const listening = {
  begin(track: number, duration: number, position: number) {
    session = new ListeningSession(track, duration, position);
  },
  resetPosition(position: number) {
    session?.resetPosition(position);
  },
  update(position: number, event?: "pause" | "ended") {
    const row = session?.sample(position, event);
    if (event === "ended") session = undefined;
    if (!row) return;
    writing = writing.then(async () => {
      const db = await getDb();
      await db.execute(`INSERT INTO listening_sessions(id, track_id, started_ms, listened_ms, completed)
        SELECT $1,$2,$3,$4,$5 WHERE COALESCE((SELECT value FROM settings WHERE key='listening_history'),'true') != 'false'
        ON CONFLICT(id) DO UPDATE SET listened_ms=excluded.listened_ms, completed=excluded.completed`, row);
    }).catch(error => useLogStore.getState().addEntry("WARN", "Could not save listening time. " + String(error)));
  },
  discard() {
    session = undefined;
    return writing;
  },
};

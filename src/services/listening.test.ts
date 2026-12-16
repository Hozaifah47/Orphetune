import { afterEach, expect, it, vi } from "vitest";
import { ListeningSession } from "./listening";
import { dateRange, summarize } from "./statistics";
import type { TrackRow } from "./db";

afterEach(() => { vi.restoreAllMocks(); });

it("ignores immediate skips, paused time, intro offsets and forward seeks", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const session = new ListeningSession(4, 120, 5);
  clock.mockReturnValue(5000);
  expect(session.sample(10, "pause")).toBeUndefined();
  clock.mockReturnValue(65000);
  session.resetPosition(10);
  clock.mockReturnValue(66000);
  expect(session.sample(70)).toBeUndefined();
  clock.mockReturnValue(91000);
  const row = session.sample(95)!;
  expect(row.slice(1)).toEqual([4, expect.any(Number), 30000, 0]);
  clock.mockReturnValue(93000);
  expect(session.sample(97)).toBeUndefined();
  expect(session.sample(97, "pause")).toEqual([row[0], 4, row[2], 32000, 0]);
});

it("counts half a short track and saves completion under the same session ID", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const session = new ListeningSession(7, 6, 0);
  clock.mockReturnValue(3000);
  const start = session.sample(3)!;
  expect(start[3]).toBe(3000);
  clock.mockReturnValue(6000);
  expect(session.sample(6, "ended")).toEqual([start[0], 7, start[2], 6000, 1]);
  expect(new ListeningSession(7, 6, 0).sample(6, "ended")).toBeUndefined();
});

it("uses inclusive local calendar dates across year and leap day boundaries", () => {
  const now = new Date(2026, 0, 3, 23, 55);
  expect(dateRange("7 days", now)).toEqual({from: "2025-12-28", to: "2026-01-03"});
  expect(dateRange("This year", now).from).toBe("2026-01-01");
  expect(dateRange("30 days", new Date(2024, 2, 29)).from).toBe("2024-02-29");
  expect(now.getDate()).toBe(3);
});

it("reports only active library tracks and distinguishes repeat plays from discoveries", () => {
  const track: TrackRow = {id:1, path:"/music/one", title:"One", artist:"Solo", album:"Live", genre:"Jazz",
    size:1, mtime:1, duration_ms:30000, format:"opus", track_no:null, cover_path:null};
  const tracks = new Map([[1, track], [2, {...track, id:2, title:"Two"}]]);
  const day = {track_id:1, day:"2026-02-01", plays:1, completed:1, ms:30000};
  const report = summarize([
    {...day, day:"2026-01-31"}, {...day, plays:2, ms:50000}, {...day, track_id:3},
    {...day, day:"2026-02-02", track_id:2}, {...day, day:"2026-02-03"},
  ], tracks, "2026-02-01", "2026-02-02");
  expect(report.totals).toEqual({
    "Listening time":"1m 20s", Plays:3, "Unique songs":2, "Played to end":2,
    "Listening days":2, "First recorded plays":1,
  });
  expect(report.rankings["Top songs"][0]).toEqual(["One · Solo", 2]);
  expect(report.rankings["Top artists"]).toEqual([["Solo", 3]]);
  expect(report.text).toContain("2026-02-01  0m 50s");
  expect(report.text).not.toContain(track.path);
});

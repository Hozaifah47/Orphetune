import { useNetwork } from "./networkStore";
import { beforeEach, expect, it, vi } from "vitest";
import { useLyricsStore } from "./lyricsStore";
import { localLyrics, fetchLyrics, getCachedLyrics, saveLyrics, type TrackRow } from "@/services";

vi.mock("@/services", async (original) => ({
  ...await original<typeof import("@/services")>(),
  localLyrics: vi.fn(), getCachedLyrics: vi.fn(), fetchLyrics: vi.fn(), saveLyrics: vi.fn(),
}));

const track: TrackRow = { id: 1, title: "First", artist: "Artist", album: "Album",
  path: "/first.wav", format: "wav", mtime: 0, size: 1, duration_ms: 6000, cover_path: null, track_no: null };

beforeEach(() => {
  vi.resetAllMocks();
  useNetwork.setState({offline:false, automaticLyrics:true});
  useLyricsStore.getState().clear();
  vi.mocked(localLyrics).mockResolvedValue(null);
  vi.mocked(getCachedLyrics).mockResolvedValue(null);
});

it("keeps lyrics for the latest selection when an older request finishes", async () => {
  let finish!: (data: Awaited<ReturnType<typeof fetchLyrics>>) => void;
  vi.mocked(fetchLyrics).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ synced: null, plain: "second", instrumental: false });
  const first = useLyricsStore.getState().loadLyricsForTrack(track);
  await vi.waitFor(() => expect(fetchLyrics).toHaveBeenCalledTimes(1));
  await useLyricsStore.getState().loadLyricsForTrack({ ...track, id: 2 });
  finish({ synced: null, plain: "first", instrumental: false });
  await first;
  expect(useLyricsStore.getState().plainLyrics).toBe("second");
});

it("loads offline lyrics and preserves them through a failed refresh", async () => {
  vi.mocked(getCachedLyrics).mockResolvedValue({ track_id: 1, synced: null, plain: "cached", instrumental: 0, fetched_at: 1 });
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(fetchLyrics).not.toHaveBeenCalled();
  vi.mocked(fetchLyrics).mockRejectedValue(new Error("offline"));
  await useLyricsStore.getState().loadLyricsForTrack(track, true);
  expect(useLyricsStore.getState()).toMatchObject({ plainLyrics: "cached", notFound: false, isLoading: false });
  expect(saveLyrics).not.toHaveBeenCalled();
});

it("displays fetched timed lyrics even if SQLite cannot save them", async () => {
  vi.mocked(fetchLyrics).mockResolvedValue({ synced: "[00:03.50]Fixture", plain: null, instrumental: false });
  vi.mocked(saveLyrics).mockRejectedValue(new Error("disk full"));
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(useLyricsStore.getState().lyrics?.lines[0]?.time).toBe(3.5);
  expect(useLyricsStore.getState().isLoading).toBe(false);
});

it("preserves the saved version when refresh finds no match", async () => {
  vi.mocked(getCachedLyrics).mockResolvedValue({ track_id: 1, synced: null, plain: "cached", instrumental: 0, fetched_at: 1 });
  await useLyricsStore.getState().loadLyricsForTrack(track);
  vi.mocked(fetchLyrics).mockResolvedValue({ synced: null, plain: null, instrumental: false });
  await useLyricsStore.getState().loadLyricsForTrack(track, true);
  expect(useLyricsStore.getState()).toMatchObject({ plainLyrics: "cached", isLoading: false, notFound: false });
  expect(saveLyrics).not.toHaveBeenCalled();
});

it("uses lyrics from the music folder without contacting a provider", async () => {
  vi.mocked(localLyrics).mockResolvedValue("[00:01]<00:01>One <00:02>two");
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(useLyricsStore.getState().lyrics?.lines[0]?.words).toHaveLength(2);
  expect(fetchLyrics).not.toHaveBeenCalled();
  expect(saveLyrics).not.toHaveBeenCalled();
});

it("uses cached lyrics offline and skips a network request on a cache miss", async () => {
  useNetwork.setState({offline:true});
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(useLyricsStore.getState().error).toMatch(/offline/i);
  vi.mocked(getCachedLyrics).mockResolvedValue({track_id:1, synced:null, plain:"saved", instrumental:0, fetched_at:1});
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(useLyricsStore.getState().plainLyrics).toBe("saved");
  expect(fetchLyrics).not.toHaveBeenCalled();
});

it("allows a manual provider lookup when automatic retrieval is disabled", async () => {
  useNetwork.setState({automaticLyrics:false});
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(fetchLyrics).not.toHaveBeenCalled();
  vi.mocked(fetchLyrics).mockResolvedValue({synced:null, plain:"manual", instrumental:false});
  await useLyricsStore.getState().loadLyricsForTrack(track,true);
  expect(useLyricsStore.getState().plainLyrics).toBe("manual");
});

it("shifts only the shorter recording and reuses its original timestamps offline", async () => {
  const long = {...track, duration_ms:120000};
  const synced = "[offset:100]\n[00:03]<00:03>One <00:04>two";
  const result = { synced, plain: null, instrumental: false, timingOffsetMs: 5250 };
  vi.mocked(fetchLyrics).mockResolvedValue(result);
  await useLyricsStore.getState().loadLyricsForTrack(long, false, 5.25);
  expect(fetchLyrics).toHaveBeenCalledWith("Artist","First","Album",120,5.25);
  expect(useLyricsStore.getState().lyrics?.lines[0]?.time).toBeCloseTo(8.35);
  expect(useLyricsStore.getState().lyrics?.lines[0]?.words?.[1]?.time).toBeCloseTo(9.35);
  expect(saveLyrics).toHaveBeenCalledWith(1,result,120000,5250);
  useLyricsStore.getState().clear();
  useNetwork.setState({offline:true});
  vi.mocked(getCachedLyrics).mockResolvedValue({ track_id:1, duration_ms:120000, intro_ms:5250,
    timing_offset_ms:5250, synced, plain:null, instrumental:0, fetched_at:1 });
  await useLyricsStore.getState().loadLyricsForTrack(long, false, 5.25);
  expect(useLyricsStore.getState().lyrics?.lines[0]?.time).toBeCloseTo(8.35);
  expect(fetchLyrics).toHaveBeenCalledOnce();
});

it("upgrades cached plain lyrics once the intro is known and leaves full-length timings intact", async () => {
  vi.mocked(getCachedLyrics).mockResolvedValue({ track_id:1, synced:null, plain:"one", instrumental:0, fetched_at:1 });
  vi.mocked(fetchLyrics).mockResolvedValue({ synced:"[00:04]one", plain:"one", instrumental:false, timingOffsetMs:0 });
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(fetchLyrics).not.toHaveBeenCalled();
  await useLyricsStore.getState().loadLyricsForTrack(track, false, 3);
  expect(useLyricsStore.getState().lyrics?.lines[0]?.time).toBe(4);
});

it("retains cached plain lyrics if the intro-aware lookup fails", async () => {
  vi.mocked(getCachedLyrics).mockResolvedValue({track_id:1, synced:null, plain:"one", instrumental:0, fetched_at:1});
  vi.mocked(fetchLyrics).mockRejectedValue(new Error("timeout"));
  await useLyricsStore.getState().loadLyricsForTrack(track,false,3);
  expect(useLyricsStore.getState()).toMatchObject({plainLyrics:"one", isLoading:false});
  expect(saveLyrics).not.toHaveBeenCalled();
});

it("does not use stale timed lyrics after a duration change", async () => {
  vi.mocked(getCachedLyrics).mockResolvedValue({track_id:1, synced:"[00:01]Old", duration_ms:8000,
    plain:null, instrumental:0, fetched_at:1});
  useNetwork.setState({offline:true});
  await useLyricsStore.getState().loadLyricsForTrack(track);
  expect(useLyricsStore.getState().lyrics).toBeNull();
  expect(useLyricsStore.getState().error).toMatch(/offline/);
});

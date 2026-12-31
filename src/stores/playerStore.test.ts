import { useNetwork } from "./networkStore";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getAllTracks, getSetting, setSetting } from "@/services/db";
import { audioEngine } from "@/services/audioEngine";
import { usePlayerStore } from "./playerStore";
import type { TrackRow } from "@/services/db";

vi.mock("./collectionStore", () => ({useCollections: {getState: () => ({played: vi.fn(), recent: [2]})}}));
vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn(), convertFileSrc: (p: string) => p}));
vi.mock("@/services/db", () => ({getAllTracks: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn()}));
vi.mock("@/services/audioEngine", () => ({
  audioEngine: {getCurrentTime: () => 0, setGainTags: vi.fn(), pause: vi.fn(), loadAndPlay: vi.fn(), seek: vi.fn()},
}));

const first: TrackRow = { id: 1, title: "First", artist: "Artist", album: "Album", path: "/first.wav", format: "wav", mtime: 0, size: 1, duration_ms: 6000, cover_path: null, track_no: null };
const second = {...first, id: 2, title: "Second", path: "/second.wav"};

beforeEach(() => {
  vi.stubGlobal("navigator", {});
  vi.resetAllMocks();
  useNetwork.setState({offline:false});
  usePlayerStore.setState(usePlayerStore.getInitialState());
  vi.mocked(invoke).mockResolvedValue(null);
});

it("keeps separate queue entries for the same track and restores their order", async () => {
  await usePlayerStore.getState().setQueue([first, second]);
  usePlayerStore.getState().enqueue(first);
  await usePlayerStore.getState().playTrack(usePlayerStore.getState().queue[2]!);
  usePlayerStore.getState().toggleShuffle();
  expect(usePlayerStore.getState().queue).toHaveLength(3);
  expect(usePlayerStore.getState().currentIndex).toBe(0);
  usePlayerStore.getState().toggleShuffle();
  expect(usePlayerStore.getState().currentIndex).toBe(2);
  usePlayerStore.getState().removeQueued(usePlayerStore.getState().queue[0]!);
  expect(usePlayerStore.getState().currentIndex).toBe(1);
});

it("stops when all files fail even under repeat all", async () => {
  vi.mocked(audioEngine.loadAndPlay).mockRejectedValue(new Error("unavailable"));
  usePlayerStore.setState({repeat:"all"});
  await usePlayerStore.getState().setQueue([first, second]);
  await vi.waitFor(() => expect(audioEngine.loadAndPlay).toHaveBeenCalledTimes(2));
  expect(usePlayerStore.getState().isPlaying).toBe(false);
  expect(usePlayerStore.getState().currentIndex).toBe(1);
  expect(usePlayerStore.getState().isStarting).toBe(false);
});

it("resumes the newly selected track if paused before its URL arrives", async () => {
  const player = usePlayerStore.getState();
  await player.setQueue([first, second]);
  let resolve!: (url: string) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const pending = player.next();
  player.pause();
  await player.play();
  resolve("stale-url");
  await pending;
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(second.path, 0);
  expect(usePlayerStore.getState().currentTrack?.id).toBe(second.id);
  expect(usePlayerStore.getState().isPlaying).toBe(true);
});

it("bounds seeks at both ends of the track", async () => {
  await usePlayerStore.getState().setQueue([first]);
  for (const [input, expected] of [[-10, 0], [60, 6]] as const) {
    usePlayerStore.getState().seek(input);
    expect(audioEngine.seek).toHaveBeenLastCalledWith(expected);
    expect(usePlayerStore.getState().currentTime).toBe(expected);
  }
});

it("starts the last played library song when Play is pressed after launch", async () => {
  vi.mocked(getAllTracks).mockResolvedValue([first,second]);
  await usePlayerStore.getState().togglePlay();
  expect(audioEngine.loadAndPlay).toHaveBeenCalledWith(second.path,0);
  expect(usePlayerStore.getState().queue.map(t => t.id)).toEqual([2,1]);
});

it("offers a library action when Play is pressed with no songs", async () => {
  vi.mocked(getAllTracks).mockResolvedValue([]);
  await usePlayerStore.getState().togglePlay();
  expect(usePlayerStore.getState().isStarting).toBe(false);
  expect(usePlayerStore.getState().playbackNotice).toContain("Choose a music folder");
});

it.each([
  ["flac", 2, 2],
  ["mp3", 7, 0],
])("starts a downloaded %s at its valid intro marker", async (extension, marker, expected) => {
  const track = {...first, path: `/music/First [abcdefghijk].${extension}`};
  vi.mocked(invoke).mockImplementation(async command => command === "lookup_intro" ? marker : null);
  await usePlayerStore.getState().playTrack(track);
  expect(invoke).toHaveBeenCalledWith("lookup_intro", {videoId: "abcdefghijk", duration: 6});
  expect(audioEngine.loadAndPlay).toHaveBeenCalledWith(track.path, expected);
  if (expected) expect(setSetting).toHaveBeenCalledWith("intro_1", JSON.stringify({seconds: expected, size: 1, mtime: 0, durationMs: 6000}));
  else expect(setSetting).not.toHaveBeenCalledWith("intro_1", expect.anything());
});

it.each([
  ["unchanged file", {seconds: 2, size: 1, mtime: 0, durationMs: 6000}, 2, false],
  ["replacement with the same duration", {seconds: 2, size: 1, mtime: 1, durationMs: 6000}, 0, true],
  ["manual reset", {seconds: 0, size: 1, mtime: 0, durationMs: 6000}, 0, false],
  ["legacy marker", 2, 2, false],
] as const)("handles the saved skip for %s", async (_, marker, start, lookup) => {
  const track = {...first, path: "/music/First [abcdefghijk].flac"};
  vi.mocked(getSetting).mockResolvedValue(JSON.stringify(marker));
  await usePlayerStore.getState().playTrack(track);
  expect(audioEngine.loadAndPlay).toHaveBeenCalledWith(track.path, start);
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "lookup_intro")).toBe(lookup);
  if (typeof marker === "number") {
    expect(setSetting).toHaveBeenCalledWith("intro_1", JSON.stringify({
      seconds: marker, size: track.size, mtime: track.mtime, durationMs: track.duration_ms,
    }));
  }
});

it("reuses a confirmed missing intro until it expires, then picks up a new marker", async () => {
  const track = {...first, path: "/music/First [abcdefghijk].opus"};
  const settings = new Map<string, string>();
  vi.mocked(setSetting).mockImplementation(async (key, value) => { settings.set(key, value); });
  vi.mocked(getSetting).mockImplementation(async key => settings.get(key) ?? null);
  const lookup = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(2);
  vi.mocked(invoke).mockImplementation(async command => command === "lookup_intro" ? lookup() : null);
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    await usePlayerStore.getState().playTrack(track);
    clock.mockReturnValue(1000 + 86_400_000 - 1);
    await usePlayerStore.getState().playTrack(track);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(track.path, 0);
    clock.mockReturnValue(1000 + 86_400_000);
    await usePlayerStore.getState().playTrack(track);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(track.path, 2);
  } finally {
    clock.mockRestore();
  }
});

it("plays from the start after a lookup failure and retries on the next play", async () => {
  const track = {...first, path: "/music/First [abcdefghijk].opus"};
  const lookup = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(2);
  vi.mocked(invoke).mockImplementation(async command => command === "lookup_intro" ? lookup() : null);
  await usePlayerStore.getState().playTrack(track);
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(track.path, 0);
  expect(setSetting).not.toHaveBeenCalledWith("intro_1", expect.anything());
  await usePlayerStore.getState().playTrack(track);
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(track.path, 2);
});

it("waits for the ad check even when an explicit start lies inside the intro", async () => {
  const track = {...first, path: "/music/First [abcdefghijk].opus"};
  let complete!: (seconds: number) => void;
  const lookup = new Promise<number>(resolve => { complete = resolve; });
  vi.mocked(invoke).mockImplementation(async command => command === "lookup_intro" ? lookup : null);
  const pending = usePlayerStore.getState().playTrack(track, undefined, false, 0);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("lookup_intro", expect.anything()));
  expect(audioEngine.loadAndPlay).not.toHaveBeenCalled();
  complete(2);
  await pending;
  expect(audioEngine.loadAndPlay).toHaveBeenCalledWith(track.path, 2);
  expect(usePlayerStore.getState().playbackNotice).toBeNull();
});

it.each(["cancel", "switch"])("ignores late intro results after %s", async action => {
  const track = {...first, path: "/music/First [abcdefghijk].opus"};
  let finish!: (seconds: number) => void;
  const lookup = new Promise<number>(resolve => { finish = resolve; });
  vi.mocked(invoke).mockImplementation(async command => command === "lookup_intro" ? lookup : null);
  const player = usePlayerStore.getState();
  const pending = player.playTrack(track);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("lookup_intro", expect.anything()));
  expect(usePlayerStore.getState().isStarting).toBe(true);
  if (action === "cancel") await player.togglePlay();
  else await player.playTrack(second);
  finish(2);
  await pending;
  expect(usePlayerStore.getState().isStarting).toBe(false);
  expect(usePlayerStore.getState().playbackNotice).toBeNull();
  expect(audioEngine.loadAndPlay).not.toHaveBeenCalledWith(track.path, expect.anything());
  expect(usePlayerStore.getState().isPlaying).toBe(action === "switch");
});

it("cancels while seeking without starting a second load", async () => {
  let finish!: () => void;
  vi.mocked(audioEngine.loadAndPlay).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  vi.mocked(getSetting).mockResolvedValue("2");
  const player = usePlayerStore.getState();
  const pending = player.playTrack(first);
  await vi.waitFor(() => expect(audioEngine.loadAndPlay).toHaveBeenCalledWith(first.path, 2));
  vi.mocked(audioEngine.pause).mockClear();
  await player.togglePlay();
  expect(audioEngine.pause).toHaveBeenCalledOnce();
  finish();
  await pending;
  expect(audioEngine.loadAndPlay).toHaveBeenCalledOnce();
  expect(usePlayerStore.getState()).toMatchObject({isPlaying: false, isStarting: false});
});

it("restarts repeat-one through the intro check and ignores duplicate Play commands", async () => {
  vi.mocked(getSetting).mockResolvedValue("2");
  const player = usePlayerStore.getState();
  usePlayerStore.setState({repeat:"one"});
  await player.playTrack(first);
  await player.play();
  expect(audioEngine.loadAndPlay).toHaveBeenCalledOnce();
  player.handleTrackEnded();
  await vi.waitFor(() => expect(audioEngine.loadAndPlay).toHaveBeenCalledTimes(2));
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(first.path, 2);
  expect(usePlayerStore.getState().isPlaying).toBe(true);
});

const download = {...first, duration_ms: 120000, path: "/music/Example [abcdefghijk].mp3"};

it.each([true, false])("checks the audio before playback and skips a matching promo (offline=%s)", async offline => {
  useNetwork.setState({offline});
  vi.mocked(invoke).mockImplementation(async name => name === "local_intro" ? 5 : null);
  await usePlayerStore.getState().playTrack(download);
  expect(audioEngine.loadAndPlay).toHaveBeenCalledWith(download.path, 5);
  expect(invoke).not.toHaveBeenCalledWith("lookup_intro", expect.anything());
});

it("checks earlier negative results once, preserving manual resets", async () => {
  const marker = {seconds:0, durationMs:120000, size:1, mtime:0};
  vi.mocked(getSetting).mockResolvedValueOnce(JSON.stringify({...marker, expiresAt: Date.now()+60000}))
    .mockResolvedValueOnce(JSON.stringify(marker));
  vi.mocked(invoke).mockImplementation(async name => name === "local_intro" ? 6.8 : null);
  await usePlayerStore.getState().playTrack(download);
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(download.path, 6.8);
  await usePlayerStore.getState().playTrack(download);
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(download.path, 0);
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "local_intro")).toHaveLength(1);
});

it("does not let a local miss suppress the first online lookup", async () => {
  useNetwork.setState({offline:true});
  vi.mocked(invoke).mockImplementation(async name => name === "local_intro" ? 0 : name === "lookup_intro" ? 7 : null);
  await usePlayerStore.getState().playTrack(download);
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(download.path, 0);
  vi.mocked(getSetting).mockResolvedValue(vi.mocked(setSetting).mock.calls[0]![1]);
  useNetwork.setState({offline:false});
  await usePlayerStore.getState().playTrack(download);
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(download.path, 7);
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "local_intro")).toHaveLength(1);
});

it("cancels a pending local check without caching or starting playback", async () => {
  let resolve!: (seconds: number) => void;
  const pending = new Promise<number>(done => { resolve = done; });
  vi.mocked(invoke).mockImplementation(async name => name === "local_intro" ? pending : null);
  const player = usePlayerStore.getState();
  const start = player.playTrack(download);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("local_intro", {path:download.path}));
  await player.togglePlay();
  resolve(5);
  await start;
  expect(audioEngine.loadAndPlay).not.toHaveBeenCalled();
  expect(setSetting).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalledWith("lookup_intro", expect.anything());
});

it("keeps an explicit lyric seek after cancelling startup without touching the previous file", async () => {
  const player = usePlayerStore.getState();
  await player.playTrack(second);
  const pending = player.playTrack(download);
  player.seek(3);
  expect(usePlayerStore.getState().currentTime).toBe(0);
  player.pause();
  await pending;
  player.seek(42);
  expect(audioEngine.seek).not.toHaveBeenCalled();
  vi.mocked(invoke).mockImplementation(async name => name === "local_intro" ? 5 : null);
  await player.play();
  expect(audioEngine.loadAndPlay).toHaveBeenLastCalledWith(download.path, 42);
});

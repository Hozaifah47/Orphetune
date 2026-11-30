import { beforeEach, expect, it, vi } from "vitest";
import { useAppearance } from "./appearanceStore";
import { getSetting, setSetting } from "@/services/db";

vi.mock("@/services/db", () => ({getSetting: vi.fn(), setSetting: vi.fn()}));

beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(getSetting).mockResolvedValue(null);
  await useAppearance.getState().load();
});

it("loads valid saved appearance values while rejecting an unsupported startup page", async () => {
  vi.mocked(getSetting).mockResolvedValue(JSON.stringify({startup: "__proto__", largeLyrics: true, reduceMotion: "false"}));
  await useAppearance.getState().load();
  expect(useAppearance.getState().preferences).toMatchObject({startup: "home", largeLyrics: true, reduceMotion: false});
});

it("keeps both changes when saves overlap and preserves the last saved value on failure", async () => {
  const store = useAppearance.getState();
  await Promise.all([store.change({startup: "recent"}), store.change({compact: true})]);
  expect(JSON.parse(vi.mocked(setSetting).mock.lastCall![1])).toMatchObject({compact: true, startup: "recent"});
  vi.mocked(setSetting).mockRejectedValueOnce(Error("write failed"));
  await store.change({compact: false});
  expect(useAppearance.getState().preferences.compact).toBe(true);
  expect(useAppearance.getState().error).toContain("write failed");
});

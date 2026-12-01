import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changeAudioOutput, restoreAudioOutput, savedAudioOutput, type RoutableContext } from "./audioOutput";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("restores the selected output and remembers switching back to the system default", async () => {
  const setSinkId = vi.fn().mockResolvedValue(undefined);
  const context = { setSinkId } as unknown as RoutableContext;
  await changeAudioOutput(context, "headphones");
  await restoreAudioOutput(context);
  await changeAudioOutput(context, "");
  expect(setSinkId.mock.calls).toEqual([["headphones"], ["headphones"], [""]]);
  expect(savedAudioOutput()).toBe("");
});

it("keeps the previous choice on a failed switch and recovers if it disappears before restart", async () => {
  const setSinkId = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error("Disconnected"));
  const context = { setSinkId } as unknown as RoutableContext;
  await changeAudioOutput(context, "speakers");
  await expect(changeAudioOutput(context, "headphones")).rejects.toThrow("Disconnected");
  expect(savedAudioOutput()).toBe("speakers");
  await restoreAudioOutput(context);
  expect(savedAudioOutput()).toBe("");
});

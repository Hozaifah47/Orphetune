import { useMediaDefaults } from "./mediaDefaults";
import { useNetwork } from "./networkStore";
import { expect, it, vi } from "vitest";
import { useTransfers } from "./transferStore";
import { useSearchStore } from "./searchStore";

it("continues a reordered batch after a failed item and skips duplicate requests", async () => {
  const completions = new Map<string, () => void>();
  const order: string[] = [];
  vi.spyOn(useSearchStore.getState(), "triggerDownload").mockImplementation(item => {
    order.push(item.id);
    return new Promise(resolve => completions.set(item.id, () => {
      useSearchStore.setState(s => ({ downloads: { ...s.downloads,
        [item.id]: {videoId: item.id, status: item.id === "a" ? "error" : "complete"} } }));
      resolve();
    }));
  });
  const items = ["a","b","c","a"].map(id => ({id, title:id, uploader:"", duration:0, thumbnail:null}));
  const store = useTransfers.getState();
  store.enqueue(items);
  store.moveUp("c");
  expect(order).toEqual(["a"]);
  completions.get("a")!();
  await vi.waitFor(() => expect(order).toEqual(["a","c"]));
  store.cancel("b");
  completions.get("c")!();
  await vi.waitFor(() => expect(useTransfers.getState().jobs.map(j => j.state)).toEqual(["error","complete","cancelled"]));
  vi.restoreAllMocks();
});

it("leaves offline transfers queued until connectivity is enabled", async () => {
  useNetwork.setState({offline:true});
  const run = vi.spyOn(useSearchStore.getState(), "triggerDownload").mockResolvedValue(undefined);
  const item = {id:"offline", title:"Local queue", uploader:"", duration:0, thumbnail:null};
  const previous = useMediaDefaults.getState().values;
  useMediaDefaults.setState({values: {...previous, format:"m4a", quality:"128K", filename:"artist-title"}});
  useTransfers.getState().enqueue([item]);
  useMediaDefaults.setState({values:previous});
  expect(useTransfers.getState().jobs.find(j => j.item.id===item.id)?.state).toBe("queued");
  expect(run).not.toHaveBeenCalled();
  useNetwork.setState({offline:false});
  await vi.waitFor(() => expect(run).toHaveBeenCalledWith(item,undefined,{format:"m4a",quality:"128K",filename:"artist-title"}));
  vi.restoreAllMocks();
});

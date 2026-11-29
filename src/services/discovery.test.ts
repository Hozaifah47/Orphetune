import { expect, it } from "vitest";
import { makeMix, readRule, smartTracks } from "./discovery";
import type { TrackRow } from "./db";

function track(id:number,artist:string,album:string):TrackRow {
  return {id,artist,album,title:String(id),path:"/"+id,size:1,mtime:1,format:"flac",duration_ms:120000,track_no:null,cover_path:null};
}
const library=[track(1,"North","Morning"),track(2,"North","Morning"),track(3,"South","Evening"),track(4,"West","Night")];
it("keeps song and artist radio local and puts the seed or artist first",()=>{
  for(const seed of [library[0]!, "North"]) {
    const ids=makeMix(library,new Set([3]),[3],"radio",7,seed).map(t=>t.id);
    expect(new Set(ids.slice(0,2))).toEqual(new Set([1,2]));
    expect(new Set(ids).size).toBe(library.length);
    if(typeof seed!=="string") expect(ids[0]).toBe(1);
  }
});
it("returns the same daily mix for the same signals and handles sparse history",()=>{
  expect(makeMix(library,new Set(),[],"daily",1)).toEqual(makeMix(library,new Set(),[],"daily",1));
  expect(makeMix(library,new Set(),[4,1],"unplayed",7).map(t=>t.id).sort()).toEqual([2,3]);
  expect(makeMix(library,new Set([2,4]),[4],"rediscover",7).map(t=>t.id)).toEqual([2,4]);
  expect(makeMix([],new Set(),[],"shuffle",2)).toEqual([]);
});
it("evaluates ALL and ANY rules with current likes and ignores invalid stored definitions",()=>{
  const rule=readRule('{"mode":"all","conditions":[{"field":"liked","value":""},{"field":"artist","value":"north"}]}')!;
  expect(smartTracks(library,rule,new Set([1,3]),[]).map(t=>t.id)).toEqual([1]);
  expect(smartTracks(library,{...rule,mode:"any"},new Set([3]),[]).map(t=>t.id)).toEqual([1,2,3]);
  expect(smartTracks(library,rule,new Set(),[])).toEqual([]);
  expect(readRule('{"mode":"any","conditions":[{"field":"constructor","value":"x"}]}')).toBeNull();
});

import type { TrackRow } from "./db";

export type Mix = "daily" | "unplayed" | "rediscover" | "new" | "shuffle" | "radio";

function key(text: string): string {
  return text.trim().toLocaleLowerCase();
}

function artist(track: TrackRow): string {
  const value = key(track.artist);
  return value === "unknown artist" ? "" : value;
}

function album(track: TrackRow): string {
  const value = key(track.album);
  return value && value !== "unknown album" ? artist(track) + "\n" + value : "";
}

function noise(id: number, seed: number): number {
  let h = Math.imul(id ^ seed, 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function makeMix(tracks: TrackRow[], liked: Set<number>, recent: number[], mode: Mix,
  seed: number, radio?: TrackRow | string, neighbors?: Map<number,number>): TrackRow[] {
  const positions = new Map(recent.map((id,i) => [id,i]));
  const artists = new Map<string,number>();
  const albums = new Map<string,number>();
  for (const track of tracks) {
    const position = positions.get(track.id);
    const weight = (liked.has(track.id) ? 3 : 0) + (position === undefined ? 0 : 1/(1+position/8));
    if (!weight) continue;
    for (const [map,k] of [[artists,artist(track)],[albums,album(track)]] as const) {
      if (k) map.set(k,(map.get(k) ?? 0)+weight);
    }
  }
  const relatedArtist = typeof radio === "string" ? key(radio) : radio && artist(radio);
  const relatedAlbum = typeof radio === "object" && album(radio);
  const candidates = tracks.filter(t => mode === "unplayed" ? !positions.has(t.id) :
    mode === "rediscover" ? liked.has(t.id) : true);
  const ranked = candidates.map(track => {
    const position = positions.get(track.id);
    let score = noise(track.id,seed);
    if (mode === "new") score = track.id;
    if (mode === "rediscover") score += position ?? recent.length;
    if (mode === "daily" || mode === "radio") {
      score += Math.log1p(artists.get(artist(track)) ?? 0) + Math.log1p(albums.get(album(track)) ?? 0);
      score += position === undefined ? 1 : -2/(1+position/4);
      if (mode === "radio") {
        score += 3 * Math.log1p(neighbors?.get(track.id) ?? 0);
        if (relatedArtist && artist(track) === relatedArtist) score += 10;
        if (relatedAlbum && album(track) === relatedAlbum) score += 4;
        if (typeof radio === "object" && track.id === radio.id) score += 100;
      }
    }
    return {track,score};
  }).sort((a,b) => b.score-a.score || a.track.id-b.track.id);
  if (mode === "shuffle" || mode === "daily") {
    for (let i=1;i<ranked.length;i++) {
      const previous = artist(ranked[i-1]!.track);
      if (!previous || previous !== artist(ranked[i]!.track)) continue;
      const end = Math.min(i+16,ranked.length);
      for (let j=i+1;j<end;j++) {
        if (artist(ranked[j]!.track) !== previous) {
          [ranked[i],ranked[j]] = [ranked[j]!,ranked[i]!];
          break;
        }
      }
    }
  }
  return (mode === "shuffle" ? ranked : ranked.slice(0,50)).map(item => item.track);
}

export const conditions = { liked:"Liked", unplayed:"Unplayed", artist:"Artist is", album:"Album is", format:"Format is", minutes:"Longer than (minutes)" };
export type Condition = {field:keyof typeof conditions; value:string};
export interface SmartRule { mode:"all" | "any"; conditions:Condition[] }

export function readRule(raw:string): SmartRule | null {
  try {
    const rule = JSON.parse(raw);
    if (!rule || !["all","any"].includes(rule.mode) || !Array.isArray(rule.conditions) ||
      !rule.conditions.length || rule.conditions.length>12) return null;
    for (const c of rule.conditions) {
      if (!c || !Object.prototype.hasOwnProperty.call(conditions,c.field) || typeof c.value !== "string") return null;
      if (c.field !== "liked" && c.field !== "unplayed" && !c.value.trim()) return null;
      if (c.field === "minutes" && (!Number.isFinite(Number(c.value)) || Number(c.value)<0)) return null;
    }
    return rule;
  } catch {return null;}
}

export function smartTracks(tracks:TrackRow[], rule:SmartRule, liked:Set<number>, recent:number[]) {
  const played = new Set(recent);
  return tracks.filter(track => {
    const match = ({field,value}:Condition) => {
      switch(field) {
        case "liked": return liked.has(track.id);
        case "unplayed": return !played.has(track.id);
        case "minutes": return track.duration_ms > Number(value)*60000;
        default: return key(track[field]) === key(value);
      }
    };
    return rule.mode === "all" ? rule.conditions.every(match) : rule.conditions.some(match);
  });
}

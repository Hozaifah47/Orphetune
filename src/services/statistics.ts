import { getDb, type TrackRow } from "./db";

export type Day = { track_id: number; day: string; plays: number; ms: number; completed: number };
export const periods = ["Today", "7 days", "30 days", "This year", "All time", "Custom"] as const;
export type Period = typeof periods[number];

export async function listeningDays() {
  const db = await getDb();
  return db.select<Day[]>(`SELECT track_id, date(started_ms/1000,'unixepoch','localtime') AS day,
    count(*) AS plays, sum(listened_ms) AS ms, sum(completed) AS completed
    FROM listening_sessions GROUP BY track_id, day ORDER BY day`);
}

export function dateRange(period: Period, now = new Date()) {
  const iso = (d: Date) => [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
  const start = new Date(now);
  if (period === "This year") start.setMonth(0, 1);
  if (period === "7 days" || period === "30 days") start.setDate(now.getDate() - (period === "7 days" ? 6 : 29));
  return {from: period === "All time" ? "" : iso(start), to: iso(now)};
}

export function listeningTime(ms: number) {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + "h " : "") + Math.floor(seconds / 60) % 60 + "m " + seconds % 60 + "s";
}

export function summarize(days: Day[], tracks: Map<number, TrackRow>, from: string, to: string) {
  const songs = new Map<number, number>();
  const artists = new Map<string, number>();
  const albums = new Map<string, number>();
  const genres = new Map<string, number>();
  const daily = new Map<string, number>();
  const earlier = new Set<number>();
  let plays = 0, ms = 0, completed = 0;
  for (const day of days) {
    const track = tracks.get(day.track_id);
    if (!track || day.day > to) continue;
    if (day.day < from) {
      earlier.add(track.id);
      continue;
    }
    plays += day.plays;
    ms += day.ms;
    completed += day.completed;
    daily.set(day.day, (daily.get(day.day) ?? 0) + day.ms);
    songs.set(track.id, (songs.get(track.id) ?? 0) + day.plays);
    if (track.artist && track.artist !== "Unknown Artist") artists.set(track.artist, (artists.get(track.artist) ?? 0) + day.plays);
    if (track.album && track.album !== "Unknown Album") {
      const album = track.album + " · " + track.artist;
      albums.set(album, (albums.get(album) ?? 0) + day.plays);
    }
    if (track.genre) genres.set(track.genre, (genres.get(track.genre) ?? 0) + day.plays);
  }
  const top = <K>(counts: Map<K, number>) => [...counts].sort((a,b) => b[1]-a[1]).slice(0,5);
  const titles = top(songs).map(([id, count]): [string, number] => {
    const track = tracks.get(id)!;
    return [track.title + " · " + track.artist, count];
  });
  const rankings = { "Top songs": titles, "Top artists": top(artists), "Top albums": top(albums), "Top genres": top(genres) };
  const totals = {
    "Listening time": listeningTime(ms), Plays: plays, "Unique songs": songs.size,
    "Played to end": completed, "Listening days": daily.size,
    "First recorded plays": [...songs.keys()].filter(id => !earlier.has(id)).length,
  };
  const text = [
    "Orphetune listening recap", (from || "All history") + " through " + to,
    ...Object.entries(totals).map(([label, value]) => label + " · " + value),
    ...Object.entries(rankings).flatMap(([label, rows]) => rows.length ? ["", label, ...rows.map(([name,n]) => n + "  " + name)] : []),
    "", "Daily listening time", ...[...daily].map(([date,time]) => date + "  " + listeningTime(time)),
  ].join("\n");
  return {totals, rankings, daily, text};
}

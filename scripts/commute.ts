/**
 * Commute to Manhattan by train, bus, and car.
 *
 * Why not Census ACS mean travel time: it measures commute to *anywhere*, so
 * towns whose residents work locally look fast. Validated against the source
 * spreadsheet's researched NYC times, ACS correlated at **-0.656** -- it ranked
 * Princeton fastest (actually 75 min to NYC) and Hoboken second-slowest
 * (actually 15). It inverts the thing being measured, so it is not used.
 *
 * Confidence differs sharply by mode, and the UI says so:
 *
 *   train  real GTFS schedules (NJT, Metro-North, LIRR, PATH). Validated at
 *          +0.897 correlation, 6.9 min mean error, against researched times.
 *   bus    real GTFS schedules, but NJ Transit only -- the MTA Bus Company
 *          feed is 403 and the Westchester and Rockland operators publish no
 *          public GTFS. NY towns therefore have no bus figure.
 *   car    an ESTIMATE. No free routing engine permits 1,850 bulk requests
 *          (OSRM's demo server forbids it), so this is distance-based with a
 *          congestion factor, calibrated against OSRM free-flow samples.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { unzipSync } from 'fflate';

import { splitRow } from './csv';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; my-next-house/0.1)' };
const CACHE = join('data', 'cache');

export type CommuteMode = 'car' | 'bus' | 'train';

/**
 * NJ Transit trains terminating at Hoboken need a PATH ride to finish the
 * journey. Whole lines end there -- Bergen County, Main, Pascack Valley -- so
 * omitting Hoboken routes those towns via rare through-trains and overstates
 * them badly (Ridgewood modelled 79 min against a researched 45 before this).
 */
const HOBOKEN_TO_NYC = 12;
const TRANSFER_PENALTY = 6;
const VIA_HOBOKEN = HOBOKEN_TO_NYC + TRANSFER_PENALTY;

export interface Terminal { name: string; penalty: number }
interface Feed { name: string; mode: 'train' | 'bus'; url: string; terminals: Terminal[] }

const FEEDS: readonly Feed[] = [
  {
    name: 'njt', mode: 'train', url: 'https://www.njtransit.com/rail_data.zip',
    terminals: [
      { name: 'new york penn station', penalty: 0 },
      { name: 'hoboken', penalty: VIA_HOBOKEN },
    ],
  },
  {
    name: 'mnr', mode: 'train', url: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfsmnr.zip',
    terminals: [{ name: 'grand central', penalty: 0 }],
  },
  {
    name: 'lirr', mode: 'train', url: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfslirr.zip',
    terminals: [
      { name: 'penn station', penalty: 0 },
      { name: 'grand central', penalty: 0 },
    ],
  },
  {
    name: 'path', mode: 'train', url: 'https://data.trilliumtransit.com/gtfs/path-nj-us/path-nj-us.zip',
    terminals: [
      { name: 'world trade center', penalty: 0 },
      { name: '33rd street', penalty: 0 },
    ],
  },
  {
    name: 'njtbus', mode: 'bus', url: 'https://www.njtransit.com/bus_data.zip',
    terminals: [
      { name: 'port authority bus terminal', penalty: 0 },
      { name: 'port authority drop off', penalty: 0 },
    ],
  },
];

/** Access leg: park-and-walk overhead plus suburban driving to the stop. */
const ACCESS_FIXED_MIN = 5;
const ACCESS_MIN_PER_KM = 1.5;

/**
 * Straight-line distance does not know the Hudson is there.
 *
 * Without this, Bergen County towns were routed to Metro-North stations a few
 * kilometres east *across the river* -- Tenafly, which has no rail station,
 * came out at 32 min by "train" via a Yonkers stop it cannot drive to. There is
 * no crossing between the GWB and the Tappan Zee, some 30 km apart, so a
 * cross-river access leg is charged for the detour.
 */
const HUDSON_CROSSING_PENALTY = 25;

/** Rough Hudson centreline, south to north, as (lat, lon) waypoints. */
const HUDSON: readonly [number, number][] = [
  [40.70, -74.02], [40.75, -74.01], [40.80, -73.96], [40.85, -73.95],
  [40.90, -73.92], [41.00, -73.92], [41.10, -73.93], [41.20, -73.95],
];

/** True when the point lies west of the river at its own latitude. */
export function westOfHudson(lat: number, lon: number): boolean {
  if (lat <= HUDSON[0]![0]) return lon < HUDSON[0]![1];
  const last = HUDSON[HUDSON.length - 1]!;
  if (lat >= last[0]) return lon < last[1];

  for (let i = 0; i < HUDSON.length - 1; i++) {
    const [aLat, aLon] = HUDSON[i]!;
    const [bLat, bLon] = HUDSON[i + 1]!;
    if (lat >= aLat && lat <= bLat) {
      const t = (lat - aLat) / (bLat - aLat);
      return lon < aLon + t * (bLon - aLon);
    }
  }
  return lon < last[1];
}

/**
 * Car model. OSRM free-flow put Livingston->Midtown at 45 min over 38.9 km of
 * road for 29.1 km straight-line, i.e. ~1.34x circuity at ~52 km/h. Peak
 * congestion and the tunnel queue drop the effective speed well below that;
 * these constants reproduce ~61 min for Livingston and ~19 for Hoboken, which
 * match typical peak drive times. It remains an estimate, not a measurement.
 */
const MIDTOWN = { lat: 40.758, lon: -73.9855 };
const CAR_FIXED_MIN = 12;
const CAR_MIN_PER_KM = 1.7;

/**
 * Trips vary from all-stops locals to peak expresses. The 10th percentile
 * approximates the train a commuter would actually choose, where the minimum
 * would take the single fastest express of the day as typical.
 */
const TRIP_PERCENTILE = 0.1;

export interface Station {
  name: string;
  lat: number;
  lon: number;
  minutes: number;
  feed: string;
  mode: 'train' | 'bus';
  /** A Manhattan terminal, reachable on foot but not a park-and-ride. */
  terminal?: boolean;
}

/**
 * Terminals sit in the stop list at zero minutes, which let any town claim a
 * transit commute by *driving to Port Authority* -- Scarsdale scored a 52 min
 * "bus" that was really a 30 km drive into Midtown. Boarding at a terminal only
 * counts if you could plausibly walk to it.
 */
const TERMINAL_ACCESS_KM = 4;

async function loadFeed(name: string, url: string): Promise<Record<string, Uint8Array>> {
  mkdirSync(CACHE, { recursive: true });
  const zipPath = join(CACHE, `gtfs_${name}.zip`);
  if (!existsSync(zipPath)) {
    const res = await fetch(url, { headers: UA });
    if (!res.ok) throw new Error(`GTFS ${name}: HTTP ${res.status}`);
    writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
  }
  return unzipSync(readFileSync(zipPath));
}

function rows(bytes: Uint8Array): { header: string[]; lines: string[] } {
  const text = Buffer.from(bytes).toString('utf8');
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  return { header: splitRow(lines[0]!).map((h) => h.replace(/^"|"$/g, '')), lines: lines.slice(1) };
}

/** GTFS times may exceed 24h for trips running past midnight. */
function toMinutes(hhmmss: string): number | null {
  const m = hhmmss.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 60 : null;
}

// Module level, not inside haversineKm: tsx wraps every inner function in a
// name-setting helper, so defining it per call cost ~3s over 5.2M calls.
const toRad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

interface StopInfo { name: string; lat: number; lon: number }

function parseStops(bytes: Uint8Array): Map<string, StopInfo> {
  const { header, lines } = rows(bytes);
  const iId = header.indexOf('stop_id');
  const iName = header.indexOf('stop_name');
  const iLat = header.indexOf('stop_lat');
  const iLon = header.indexOf('stop_lon');

  const out = new Map<string, StopInfo>();
  for (const line of lines) {
    const r = splitRow(line).map((c) => c.replace(/^"|"$/g, ''));
    const lat = Number(r[iLat]);
    const lon = Number(r[iLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out.set(r[iId]!, { name: r[iName] ?? '', lat, lon });
  }
  return out;
}

/**
 * Scheduled minutes from every stop to a terminal.
 *
 * Two passes. The first records only which trips touch a terminal; the second
 * accumulates rows for those trips alone. The NJ Transit bus feed has 1.79M
 * stop_time rows and almost none of them belong to a Manhattan-bound trip, so
 * a single-pass group-by would hold most of that in memory for nothing.
 */
export function timesToTerminal(
  stopTimes: Uint8Array,
  stops: Map<string, StopInfo>,
  terminals: readonly Terminal[],
): Map<string, number[]> {
  const { header, lines } = rows(stopTimes);
  const iTrip = header.indexOf('trip_id');
  const iArr = header.indexOf('arrival_time');
  const iStop = header.indexOf('stop_id');
  const iSeq = header.indexOf('stop_sequence');

  const penaltyOf = (stopId: string): number | null => {
    const name = stops.get(stopId)?.name.toLowerCase().trim();
    if (name === undefined) return null;
    return terminals.find((t) => t.name === name)?.penalty ?? null;
  };

  const relevant = new Set<string>();
  const parsed: string[][] = [];
  for (const line of lines) {
    const r = splitRow(line).map((c) => c.replace(/^"|"$/g, ''));
    parsed.push(r);
    if (penaltyOf(r[iStop]!) !== null) relevant.add(r[iTrip]!);
  }

  const trips = new Map<string, { seq: number; stopId: string; arr: number }[]>();
  for (const r of parsed) {
    const tripId = r[iTrip]!;
    if (!relevant.has(tripId)) continue;
    const arr = toMinutes(r[iArr] ?? '');
    if (arr === null) continue;
    const list = trips.get(tripId) ?? [];
    list.push({ seq: Number(r[iSeq]), stopId: r[iStop]!, arr });
    trips.set(tripId, list);
  }

  const observed = new Map<string, number[]>();
  for (const list of trips.values()) {
    list.sort((a, b) => a.seq - b.seq);
    const terminalIdx = list.findIndex((s) => penaltyOf(s.stopId) !== null);
    if (terminalIdx <= 0) continue;
    const terminalArr = list[terminalIdx]!.arr;
    const penalty = penaltyOf(list[terminalIdx]!.stopId)!;

    for (let i = 0; i < terminalIdx; i++) {
      const duration = terminalArr - list[i]!.arr;
      // Guard against overnight wraps and malformed rows.
      if (duration <= 0 || duration > 240) continue;
      const key = list[i]!.stopId;
      const arr = observed.get(key) ?? [];
      arr.push(duration + penalty);
      observed.set(key, arr);
    }
  }
  return observed;
}

/** Build the stop list per mode, deduplicated by name, keeping the fastest. */
export async function fetchStations(mode: 'train' | 'bus'): Promise<Station[]> {
  const cached = join(CACHE, `stops_${mode}.json`);
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8')) as Station[];

  const byName = new Map<string, Station>();
  for (const feed of FEEDS.filter((f) => f.mode === mode)) {
    const files = await loadFeed(feed.name, feed.url);
    const names = Object.keys(files);
    const stopsKey = names.find((f) => f.endsWith('stops.txt'));
    const timesKey = names.find((f) => f.endsWith('stop_times.txt'));
    if (!stopsKey || !timesKey) continue;

    const stops = parseStops(files[stopsKey]!);
    const observed = timesToTerminal(files[timesKey]!, stops, feed.terminals);

    for (const [stopId, durations] of observed) {
      const info = stops.get(stopId);
      if (!info) continue;
      durations.sort((a, b) => a - b);
      const minutes = percentile(durations, TRIP_PERCENTILE);
      const key = `${info.name.toLowerCase().trim()}|${feed.name}`;
      const prev = byName.get(key);
      if (!prev || minutes < prev.minutes) {
        byName.set(key, {
          name: info.name, lat: info.lat, lon: info.lon, minutes, feed: feed.name, mode: feed.mode,
        });
      }
    }

    // A terminal is its own destination, at its own transfer cost.
    for (const [, info] of stops) {
      const term = feed.terminals.find((t) => t.name === info.name.toLowerCase().trim());
      if (!term) continue;
      const key = `${info.name.toLowerCase().trim()}|${feed.name}`;
      const prev = byName.get(key);
      if (!prev || term.penalty < prev.minutes) {
        byName.set(key, {
          name: info.name, lat: info.lat, lon: info.lon,
          minutes: term.penalty, feed: feed.name, mode: feed.mode, terminal: true,
        });
      }
    }
  }

  const stations = [...byName.values()];
  writeFileSync(cached, JSON.stringify(stations));
  return stations;
}

interface Located { geoid: string; lat: number | null; lon: number | null }

/**
 * Nearest usable stop, by total journey time rather than distance -- a farther
 * station on a faster line often wins.
 *
 * No distance cap. Capping left far-flung towns with a *null* commute, and null
 * renormalizes away rather than penalizing, so Atlantic City shore towns ranked
 * near the top of a NYC commuter's list by never being charged for being
 * unreachable. Every town gets a real number and `maxCommuteMinutes` excludes
 * the hopeless ones.
 */
export function bestVia(town: Located, stations: readonly Station[]): number | null {
  if (town.lat === null || town.lon === null || stations.length === 0) return null;
  const townWest = westOfHudson(town.lat, town.lon);

  let best = Infinity;
  for (const st of stations) {
    const km = haversineKm(town.lat, town.lon, st.lat, st.lon);
    if (st.terminal && km > TERMINAL_ACCESS_KM) continue;
    const crossing = westOfHudson(st.lat, st.lon) === townWest ? 0 : HUDSON_CROSSING_PENALTY;
    const total = ACCESS_FIXED_MIN + km * ACCESS_MIN_PER_KM + crossing + st.minutes;
    if (total < best) best = total;
  }
  return Number.isFinite(best) ? Math.round(best) : null;
}

function carMinutes(town: Located): number | null {
  if (town.lat === null || town.lon === null) return null;
  const km = haversineKm(town.lat, town.lon, MIDTOWN.lat, MIDTOWN.lon);
  return Math.round(CAR_FIXED_MIN + km * CAR_MIN_PER_KM);
}

export interface CommuteResult {
  byTown: Map<string, Record<CommuteMode, number | null>>;
  stationCount: { train: number; bus: number };
}

export async function fetchCommuteMinutes(towns: Located[]): Promise<CommuteResult> {
  const trainStops = await fetchStations('train');
  const busStops = await fetchStations('bus');

  const byTown = new Map<string, Record<CommuteMode, number | null>>();
  for (const town of towns) {
    byTown.set(town.geoid, {
      train: bestVia(town, trainStops),
      bus: bestVia(town, busStops),
      car: carMinutes(town),
    });
  }

  return { byTown, stationCount: { train: trainStops.length, bus: busStops.length } };
}

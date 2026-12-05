/**
 * Walkable amenity density: how much is within a stroll of the town centre.
 *
 * This is the "is it a lively place" dimension the other factors miss entirely.
 * Schools, price, and commute all rate a town as somewhere to raise children;
 * none of them separate Hoboken from Livingston as somewhere to *live*.
 *
 * Counted as places within 1.5 km of the town centroid, not per capita inside
 * the municipal boundary. Two reasons: it needs no boundary polygons, and it
 * measures the thing people mean by walkable -- what you can reach on foot --
 * rather than a town-wide average that a single dense corner could carry.
 *
 * Assigning each POI to its nearest town centroid was tried first and failed
 * badly: New York City's centroid sits out in Brooklyn, so Midtown restaurants
 * were nearer to Hoboken's centroid than to their own city's, and Hoboken came
 * out with 3,333 amenities. Cross-river POIs are now excluded outright.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UA = { 'User-Agent': 'my-next-house/0.1 (personal research)' };
const CACHE = join('data', 'cache');

const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

/** What counts as somewhere you would walk to. */
const AMENITIES = 'restaurant|cafe|bar|pub';
const SHOPS = 'supermarket|bakery|greengrocer|butcher';

/**
 * Split into sub-boxes: one query over the whole commutable region times out.
 * Together these cover north and central NJ, Westchester, Rockland, and Long
 * Island -- everywhere a town can plausibly commute to Manhattan from.
 */
export const BOXES = [
  '40.60,-74.80,41.30,-73.90', // north NJ
  '40.05,-75.20,40.65,-74.00', // central NJ, down to Princeton
  '40.85,-74.10,41.45,-73.35', // Westchester, Rockland, Putnam
  '40.55,-73.95,41.05,-72.70', // Long Island
] as const;

export const WALK_KM = 1.5;

/**
 * True when a radius around a point lies inside the fetched boxes, so a count
 * there is a measurement. A town outside them was never queried; counting it
 * would store 0 for "unknown", and that scores as the worst town instead of
 * dropping the factor. Checks the 9 points of the radius's bounding square,
 * which is conservative: a town near an edge drops out rather than undercounting.
 */
export function insideBoxes(lat: number, lon: number, km: number): boolean {
  const dLat = km / 111;
  const dLon = km / (111 * Math.cos((lat * Math.PI) / 180));
  const boxes = BOXES.map((b) => b.split(',').map(Number) as [number, number, number, number]);
  for (const y of [lat - dLat, lat, lat + dLat]) {
    for (const x of [lon - dLon, lon, lon + dLon]) {
      if (!boxes.some(([s, w, n, e]) => y >= s && y <= n && x >= w && x <= e)) return false;
    }
  }
  return true;
}

interface Poi { lat: number; lon: number }

async function fetchBox(bbox: string, index: number): Promise<Poi[]> {
  mkdirSync(CACHE, { recursive: true });
  const cached = join(CACHE, `osm_amenities_${index}.json`);
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8')) as Poi[];

  const query = `[out:json][timeout:300];
(
  node["amenity"~"^(${AMENITIES})$"](${bbox});
  node["shop"~"^(${SHOPS})$"](${bbox});
);
out body;`;

  // Overpass is a free shared service and returns 504 when busy. Retry across
  // both mirrors with a widening pause rather than hammering either one.
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const base of MIRRORS) {
      try {
        const res = await fetch(base, {
          method: 'POST',
          headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `data=${encodeURIComponent(query)}`,
        });
        if (!res.ok) { lastErr = `HTTP ${res.status}`; continue; }
        const json = (await res.json()) as { elements?: Poi[] };
        const pois = (json.elements ?? []).map((e) => ({ lat: e.lat, lon: e.lon }));
        writeFileSync(cached, JSON.stringify(pois));
        return pois;
      } catch (e) {
        lastErr = (e as Error).message;
      }
    }
    const wait = 20_000 * (attempt + 1);
    console.log(`  box ${index}: ${lastErr}, retrying in ${wait / 1000}s`);
    await new Promise((r) => setTimeout(r, wait));
  }
  throw new Error(`Overpass box ${index}: ${lastErr}`);
}

// Module level, not inside haversineKm: tsx wraps every inner function in a
// name-setting helper, so defining it per call adds that cost to every call.
const toRad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** Rough Hudson centreline, south to north. */
const HUDSON: readonly [number, number][] = [
  [40.70, -74.02], [40.75, -74.01], [40.80, -73.96], [40.85, -73.95],
  [40.90, -73.92], [41.00, -73.92], [41.10, -73.93], [41.20, -73.95],
];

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

/** ~2.2 km cells, so a 1.5 km radius never spans more than the 3x3 neighbourhood. */
const CELL = 0.02;
const cellKey = (lat: number, lon: number) =>
  `${Math.floor(lat / CELL)}|${Math.floor(lon / CELL)}`;

export interface AmenityResult {
  byTown: Map<string, number>;
  poiCount: number;
}

export async function fetchAmenityCounts(
  towns: { geoid: string; lat: number | null; lon: number | null }[],
): Promise<AmenityResult> {
  const seen = new Set<string>();
  const pois: Poi[] = [];
  for (const [i, bbox] of BOXES.entries()) {
    for (const p of await fetchBox(bbox, i)) {
      // Boxes overlap slightly; drop the duplicates.
      const key = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pois.push(p);
    }
  }

  // A grid index keeps this from being 1,850 x ~80,000 distance computations.
  const grid = new Map<string, Poi[]>();
  for (const p of pois) {
    const key = cellKey(p.lat, p.lon);
    const bucket = grid.get(key);
    if (bucket) bucket.push(p);
    else grid.set(key, [p]);
  }

  const byTown = new Map<string, number>();
  for (const town of towns) {
    if (town.lat === null || town.lon === null) continue;
    if (!insideBoxes(town.lat, town.lon, WALK_KM)) continue;
    const townWest = westOfHudson(town.lat, town.lon);
    const baseLat = Math.floor(town.lat / CELL);
    const baseLon = Math.floor(town.lon / CELL);

    let count = 0;
    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLon = -1; dLon <= 1; dLon++) {
        const bucket = grid.get(`${baseLat + dLat}|${baseLon + dLon}`);
        if (!bucket) continue;
        for (const p of bucket) {
          if (westOfHudson(p.lat, p.lon) !== townWest) continue;
          if (haversineKm(town.lat, town.lon, p.lat, p.lon) <= WALK_KM) count++;
        }
      }
    }
    byTown.set(town.geoid, count);
  }

  return { byTown, poiCount: pois.length };
}

/**
 * Recreation access: parks, playgrounds, and sports grounds near the town centre.
 *
 * A sibling to the walkable-amenity factor, and deliberately a different thing.
 * Amenities measure café-and-shop liveliness; this measures green and open
 * space — the two diverge sharply (West Orange has almost no walkable shopfront
 * but sits among a dozen parks; a dense downtown can be the reverse).
 *
 * Counted as recreation features whose centre is within 3 km of the town
 * centroid. Wider than the 1.5 km walkable radius because a park is a
 * destination you cross town for, not something you want on your corner; 3 km is
 * a short walk or a five-minute drive.
 *
 * Two OSM traps this handles that the amenity connector did not have to:
 *   - Parks are polygons. Almost every park, playground, and recreation ground
 *     is a `way` or `relation`, not a `node`, so the query is `nwr` with
 *     `out center` — counting only nodes would miss nearly all of them.
 *   - Cross-river POIs are excluded, same as amenities: a Manhattan park is not
 *     recreation you can reach from Hoboken without a tunnel.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UA = { 'User-Agent': 'my-next-house/0.1 (personal research)' };
const CACHE = join('data', 'cache');

const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

/** Public recreation space. Excludes `pitch`, which tags every tennis court and
 *  would swamp genuine parks with sports-facility noise. */
const RECREATION = 'park|playground|garden|nature_reserve|dog_park|sports_centre|recreation_ground';

/** Same commutable-region boxes the amenity connector uses. */
const BOXES = [
  '40.60,-74.80,41.30,-73.90', // north NJ
  '40.05,-75.20,40.65,-74.00', // central NJ, down to Princeton
  '40.85,-74.10,41.45,-73.35', // Westchester, Rockland, Putnam
  '40.55,-73.95,41.05,-72.70', // Long Island
] as const;

export const RECREATION_KM = 3;

interface Poi { lat: number; lon: number }
/** Overpass returns nodes with lat/lon and ways/relations with a `center`. */
interface Element { lat?: number; lon?: number; center?: { lat: number; lon: number } }

async function fetchBox(bbox: string, index: number): Promise<Poi[]> {
  mkdirSync(CACHE, { recursive: true });
  const cached = join(CACHE, `osm_recreation_${index}.json`);
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8')) as Poi[];

  const query = `[out:json][timeout:300];
nwr["leisure"~"^(${RECREATION})$"](${bbox});
out center;`;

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
        const json = (await res.json()) as { elements?: Element[] };
        const pois = (json.elements ?? [])
          .map((e) => ({ lat: e.lat ?? e.center?.lat ?? NaN, lon: e.lon ?? e.center?.lon ?? NaN }))
          .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
        writeFileSync(cached, JSON.stringify(pois));
        return pois;
      } catch (e) {
        lastErr = (e as Error).message;
      }
    }
    const wait = 20_000 * (attempt + 1);
    console.log(`  rec box ${index}: ${lastErr}, retrying in ${wait / 1000}s`);
    await new Promise((r) => setTimeout(r, wait));
  }
  throw new Error(`Overpass recreation box ${index}: ${lastErr}`);
}

function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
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

function westOfHudson(lat: number, lon: number): boolean {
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

/** ~3.4 km cells, so a 3 km radius never spans more than the 3x3 neighbourhood. */
const CELL = 0.04;

export interface RecreationResult {
  byTown: Map<string, number>;
  poiCount: number;
}

export async function fetchRecreationCounts(
  towns: { geoid: string; lat: number | null; lon: number | null }[],
): Promise<RecreationResult> {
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

  // A grid index keeps this from being 1,850 x ~N distance computations.
  const grid = new Map<string, Poi[]>();
  const cellKey = (lat: number, lon: number) => `${Math.floor(lat / CELL)}|${Math.floor(lon / CELL)}`;
  for (const p of pois) {
    const key = cellKey(p.lat, p.lon);
    const bucket = grid.get(key);
    if (bucket) bucket.push(p);
    else grid.set(key, [p]);
  }

  const byTown = new Map<string, number>();
  for (const town of towns) {
    if (town.lat === null || town.lon === null) continue;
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
          if (haversineKm(town.lat, town.lon, p.lat, p.lon) <= RECREATION_KM) count++;
        }
      }
    }
    byTown.set(town.geoid, count);
  }

  return { byTown, poiCount: pois.length };
}

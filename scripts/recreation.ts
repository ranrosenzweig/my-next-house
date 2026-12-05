/**
 * Green space: hectares of park within 3 km of the town centre.
 *
 * A sibling to the walkable-amenity factor, and deliberately a different thing.
 * Amenities measure café-and-shop liveliness; this measures green and open
 * space — the two diverge sharply (West Orange has almost no walkable shopfront
 * but sits among a dozen parks; a dense downtown can be the reverse).
 *
 * Measured as AREA, not a count. Counting features was tried first and measured
 * density instead: every pocket playground counted the same as a state forest,
 * so Union City scored 412 and Kinnelon, surrounded by forest, 7. It correlated
 * -0.57 with commute time -- it was ranking how urban a town is.
 *
 * Area is sampled, not clipped: a 150 m grid inside the 3 km circle, each point
 * tested against the park polygons. Overlapping parks (a garden inside a
 * reserve) count once, and a reserve whose centre is 5 km away still counts for
 * the part that reaches into the circle.
 *
 * OSM traps handled:
 *   - Large parks are multipolygon relations whose outer ring is split across
 *     many ways. The even-odd point test runs over all member segments at once,
 *     so the ring never needs stitching and inner holes subtract themselves.
 *   - Points across the Hudson are skipped: a Manhattan park is not green space
 *     you can reach from Hoboken without a tunnel. The circle's water still
 *     counts as non-park, which is honest -- you cannot picnic on the river.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BOXES, insideBoxes } from './amenities';

const UA = { 'User-Agent': 'my-next-house/0.1 (personal research)' };
const CACHE = join('data', 'cache');

const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

/** Public green space. Excludes `pitch` and `sports_centre`: courts and gyms are
 *  facilities, not open space, and tag a large share of small urban polygons. */
const GREEN = 'park|playground|garden|nature_reserve|dog_park|recreation_ground|common';

// Same commutable-region boxes the amenity connector uses: imported, not
// copied, so the "was this town queried" check cannot drift from the fetch.

export const RECREATION_KM = 3;

/** One park: its bounding box and every boundary segment run as flat
 *  [lat, lon, lat, lon, ...] lines. Lines need not be closed individually. */
export interface Park { s: number; w: number; n: number; e: number; lines: number[][] }

interface Pt { lat: number; lon: number }
interface Element {
  type: 'way' | 'relation';
  id: number;
  geometry?: Pt[];
  members?: { type: string; role: string; geometry?: Pt[] }[];
}

function toPark(e: Element): Park | null {
  const rings: Pt[][] = [];
  if (e.type === 'way' && e.geometry && e.geometry.length > 3) {
    const g = e.geometry;
    // An unclosed way is a line, not an area; skip it rather than invent a polygon.
    if (g[0]!.lat === g[g.length - 1]!.lat && g[0]!.lon === g[g.length - 1]!.lon) rings.push(g);
  } else if (e.type === 'relation') {
    for (const m of e.members ?? []) {
      if (m.type === 'way' && m.geometry && (m.role === 'outer' || m.role === 'inner')) rings.push(m.geometry);
    }
  }
  if (rings.length === 0) return null;
  let s = 90, w = 180, n = -90, east = -180;
  const lines = rings.map((r) => r.flatMap((p) => {
    s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lon); east = Math.max(east, p.lon);
    return [p.lat, p.lon];
  }));
  return { s, w, n, e: east, lines };
}

/** Even-odd test over all of a park's segments, so split outer rings and inner
 *  holes need no assembly. Exported for the test. */
export function insidePark(lat: number, lon: number, park: Park): boolean {
  if (lat < park.s || lat > park.n || lon < park.w || lon > park.e) return false;
  let inside = false;
  for (const l of park.lines) {
    for (let i = 0; i + 3 < l.length; i += 2) {
      const yi = l[i]!, xi = l[i + 1]!, yj = l[i + 2]!, xj = l[i + 3]!;
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

async function fetchBox(bbox: string, index: number): Promise<Park[]> {
  mkdirSync(CACHE, { recursive: true });
  // New name: the old osm_recreation_* caches hold centre points only.
  const cached = join(CACHE, `osm_green_${index}.json`);
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8')) as Park[];

  // State forests and wildlife areas are often tagged only as protected areas
  // (Norvin Green State Forest has no leisure tag), and without them Bloomingdale,
  // which sits inside one, measured 0 ha. Closed land -- private or no-access
  // watershed -- is left out: it is green but not usable.
  const query = `[out:json][timeout:600];
(
  wr["leisure"~"^(${GREEN})$"](${bbox});
  wr["boundary"="protected_area"]["access"!~"^(private|no)$"](${bbox});
);
out geom;`;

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
        // Keyed by OSM id so the overlap between boxes is dropped in the caller.
        const parks = (json.elements ?? []).flatMap((e) => {
          const p = toPark(e);
          return p ? [{ ...p, id: `${e.type}/${e.id}` }] : [];
        });
        writeFileSync(cached, JSON.stringify(parks));
        return parks;
      } catch (e) {
        lastErr = (e as Error).message;
      }
    }
    const wait = 20_000 * (attempt + 1);
    console.log(`  park box ${index}: ${lastErr}, retrying in ${wait / 1000}s`);
    await new Promise((r) => setTimeout(r, wait));
  }
  throw new Error(`Overpass park box ${index}: ${lastErr}`);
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


/** Sample spacing. 150 m keeps ~1,250 points per circle: a 2.25 ha resolution,
 *  finer than a typical town park, and the whole region runs in seconds. */
const STEP_KM = 0.15;
const CELL = 0.02;

/** Hectares of park within `km` of a point, same side of the Hudson. */
export function parkHectares(lat: number, lon: number, grid: Map<string, Park[]>, km = RECREATION_KM): number {
  const west = westOfHudson(lat, lon);
  const kmLat = 1 / 111;
  const kmLon = 1 / (111 * Math.cos((lat * Math.PI) / 180));
  let green = 0;
  for (let dy = -km; dy <= km; dy += STEP_KM) {
    for (let dx = -km; dx <= km; dx += STEP_KM) {
      if (dx * dx + dy * dy > km * km) continue;
      const pLat = lat + dy * kmLat;
      const pLon = lon + dx * kmLon;
      if (westOfHudson(pLat, pLon) !== west) continue;
      const bucket = grid.get(`${Math.floor(pLat / CELL)}|${Math.floor(pLon / CELL)}`);
      if (bucket?.some((p) => insidePark(pLat, pLon, p))) green++;
    }
  }
  return green * STEP_KM * STEP_KM * 100; // km² -> ha
}

/** Index each park under every cell its bounding box touches. */
export function indexParks(parks: Park[]): Map<string, Park[]> {
  const grid = new Map<string, Park[]>();
  for (const p of parks) {
    for (let y = Math.floor(p.s / CELL); y <= Math.floor(p.n / CELL); y++) {
      for (let x = Math.floor(p.w / CELL); x <= Math.floor(p.e / CELL); x++) {
        const key = `${y}|${x}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(p);
        else grid.set(key, [p]);
      }
    }
  }
  return grid;
}

export interface ParkResult {
  byTown: Map<string, number>;
  parkCount: number;
}

export async function fetchParkHectares(
  towns: { geoid: string; lat: number | null; lon: number | null }[],
): Promise<ParkResult> {
  const byId = new Map<string, Park>();
  for (const [i, bbox] of BOXES.entries()) {
    for (const p of (await fetchBox(bbox, i)) as (Park & { id: string })[]) byId.set(p.id, p);
  }
  const grid = indexParks([...byId.values()]);

  const byTown = new Map<string, number>();
  for (const town of towns) {
    if (town.lat === null || town.lon === null) continue;
    if (!insideBoxes(town.lat, town.lon, RECREATION_KM)) continue;
    byTown.set(town.geoid, Math.round(parkHectares(town.lat, town.lon, grid)));
  }
  return { byTown, parkCount: byId.size };
}

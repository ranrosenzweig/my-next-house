/**
 * School quality per town, from state assessment results for 2024-25: percent
 * proficient in grades 3-8, the mean of math and reading.
 *
 * Two joins have to work:
 *
 *  1. town centroid -> school district, via TIGERweb point-in-polygon. NJ and NY
 *     both use unified districts mostly, with elementary/secondary pairs in
 *     places; all three layers are tried.
 *  2. school district -> proficiency, via NCES LEAID. TIGERweb's district GEOID
 *     *is* the LEAID, which was verified against EDFacts before relying on it.
 *
 * Validated against the EDFacts SY2017-18 figures this replaced: district rank
 * agreement 0.90 (NJ) and 0.80 (NY); against the 11 researched towns, Spearman
 * 0.876, the same as SY2017-18. The two states fell by similar amounts (-2.7 /
 * -1.8 pts), so they stay comparable on one percentile scale. Known limit: in
 * NY test opt-outs run high in places -- 153 districts under 80% participation
 * read about 4 pts low.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseCsv } from './csv';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; my-next-house/0.1)' };
const TIGER_SCHOOL =
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/School/MapServer';

/** Unified first: most NJ/NY towns sit in one. Then elementary, then secondary. */
const LAYERS = [0, 2, 1] as const;

/**
 * District proficiency, vendored and keyed by LEAID. Built once from:
 *  - NJ: NJSLA 2024-25 per-grade spreadsheets (nj.gov/education/assessment/
 *    results/reports/2425/), "District Total" / "All Students" rows; proficient
 *    = levels 4+5, weighted by valid scores over grades 3-8.
 *  - NY: NYSED report card database SRC2025 (data.nysed.gov), YEAR=2025,
 *    district rows. Reading = ELA3_8. Math = MATH3-5 plus Combined6-8Math, summed
 *    per grade: the state's MATH3_8 total is suppressed wherever advanced
 *    students sit Regents instead (Scarsdale), and Combined counts them.
 * The state district codes map to LEAID through EDFacts' ST_LEAID column.
 */
const VENDOR_FILE = join('data', 'vendor', 'schools_2425_njny.csv');

/** District LEAID -> percent proficient, for one subject. */
export function fetchSubject(subject: 'math' | 'rla'): Map<string, number> {
  const column = subject === 'math' ? 'MATH_PCTPROF' : 'RLA_PCTPROF';
  const out = new Map<string, number>();
  for (const row of parseCsv(readFileSync(VENDOR_FILE, 'utf8'))) {
    // Blank = suppressed for privacy; it stays null, never zero.
    if (row[column]) out.set(row.LEAID!, Number(row[column]));
  }
  return out;
}

type DistrictCache = Record<string, string | null>;

function loadCache(): DistrictCache {
  const path = join('data', 'cache', 'town_districts.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as DistrictCache) : {};
}

function saveCache(cache: DistrictCache): void {
  mkdirSync(join('data', 'cache'), { recursive: true });
  writeFileSync(join('data', 'cache', 'town_districts.json'), JSON.stringify(cache));
}

async function districtAt(lat: number, lon: number): Promise<string | null> {
  const geometry = encodeURIComponent(JSON.stringify({ x: lon, y: lat }));
  for (const layer of LAYERS) {
    const url =
      `${TIGER_SCHOOL}/${layer}/query?geometry=${geometry}&geometryType=esriGeometryPoint` +
      '&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=GEOID&returnGeometry=false&f=json';
    try {
      const res = await fetch(url, { headers: UA });
      if (!res.ok) continue;
      const json = (await res.json()) as { features?: { attributes: { GEOID: string } }[] };
      const geoid = json.features?.[0]?.attributes.GEOID;
      if (geoid) return geoid;
    } catch {
      // A single failed lookup leaves that town without a school score, which
      // coverage already reports. It must not abort the whole pipeline.
    }
  }
  return null;
}

/** Resolve districts for many towns, bounded concurrency, cached across runs. */
async function resolveDistricts(
  towns: { geoid: string; lat: number | null; lon: number | null }[],
  concurrency = 8,
): Promise<DistrictCache> {
  const cache = loadCache();
  const pending = towns.filter((t) => t.lat !== null && t.lon !== null && !(t.geoid in cache));

  if (pending.length === 0) return cache;
  process.stdout.write(`  resolving ${pending.length} town districts`);

  let index = 0;
  let done = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (index < pending.length) {
      const town = pending[index++]!;
      cache[town.geoid] = await districtAt(town.lat!, town.lon!);
      if (++done % 200 === 0) process.stdout.write('.');
    }
  });

  await Promise.all(workers);
  process.stdout.write(' done\n');
  saveCache(cache);
  return cache;
}

export interface SchoolResult {
  /** Town GEOID -> combined proficiency score (mean of math and reading). */
  byTown: Map<string, number>;
  districtsResolved: number;
  matchedEdfacts: number;
}

export async function fetchSchoolQuality(
  towns: { geoid: string; lat: number | null; lon: number | null }[],
): Promise<SchoolResult> {
  const [math, rla] = [fetchSubject('math'), fetchSubject('rla')];
  const districts = await resolveDistricts(towns);

  const byTown = new Map<string, number>();
  let districtsResolved = 0;
  let matchedEdfacts = 0;

  for (const town of towns) {
    const lea = districts[town.geoid];
    if (!lea) continue;
    districtsResolved++;

    const scores = [math.get(lea), rla.get(lea)].filter((v): v is number => v !== undefined);
    if (scores.length === 0) continue;

    matchedEdfacts++;
    byTown.set(town.geoid, scores.reduce((a, b) => a + b, 0) / scores.length);
  }

  return { byTown, districtsResolved, matchedEdfacts };
}

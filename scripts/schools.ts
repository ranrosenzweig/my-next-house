/**
 * School quality per town, from federal EDFacts assessment results.
 *
 * Two joins have to work:
 *
 *  1. town centroid -> school district, via TIGERweb point-in-polygon. NJ and NY
 *     both use unified districts mostly, with elementary/secondary pairs in
 *     places; all three layers are tried.
 *  2. school district -> proficiency, via NCES LEAID. TIGERweb's district GEOID
 *     *is* the LEAID, which was verified against EDFacts before relying on it.
 *
 * Vintage: SY2017-18. It is the last pre-COVID year EDFacts published in this
 * form. SY2020-21 exists and is newer, but testing that year had wildly uneven
 * participation across districts, which biases cross-district comparison in
 * ways that cannot be corrected for. Relative standing between districts is
 * stable over time, and relative standing is what a ranking needs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { splitRow } from './csv';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; my-next-house/0.1)' };
const EDFACTS = 'https://www2.ed.gov/about/inits/ed/edfacts/data-files';
const TIGER_SCHOOL =
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/School/MapServer';

/** Unified first: most NJ/NY towns sit in one. Then elementary, then secondary. */
const LAYERS = [0, 2, 1] as const;

/**
 * EDFacts suppresses small cells as a band ("55-59", "GE50", "LT50") instead of
 * a number. The midpoint is the honest reading of a band; a bound is taken at
 * its edge. Anything unparseable stays null rather than becoming a zero.
 */
export function parseProficiency(raw: string): number | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);

  const band = v.match(/^(\d+)-(\d+)$/);
  if (band) return (Number(band[1]) + Number(band[2])) / 2;

  const bound = v.match(/^(GE|GT|LE|LT)(\d+)$/i);
  if (bound) return Number(bound[2]);

  return null;
}

async function download(file: string, url: string): Promise<string> {
  mkdirSync(join('data', 'cache'), { recursive: true });
  const path = join('data', 'cache', file);
  if (!existsSync(path)) {
    const res = await fetch(url, { headers: UA });
    // Host and status, never the full URL: these connectors carry keys in the
    // query string (see pipeline.ts), and a URL in an error message is how a
    // key reaches a log. EDFacts needs no key, but the next connector might.
    if (!res.ok) throw new Error(`${new URL(url).host} ${file} -> HTTP ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  return readFileSync(path, 'utf8');
}

/** District LEAID -> percent proficient, for one subject. */
async function fetchSubject(subject: 'math' | 'rla'): Promise<Map<string, number>> {
  const text = await download(
    `edfacts_${subject}_1718.csv`,
    `${EDFACTS}/${subject}-achievement-lea-sy2017-18.csv`,
  );
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const header = splitRow(lines[0]!);
  const iState = header.indexOf('STNAM');
  const iLea = header.indexOf('LEAID');
  const iPct = header.findIndex((h) => /^ALL_(MTH|RLA)00PCTPROF_1718$/.test(h));
  if (iPct < 0) throw new Error(`no ALL_*PCTPROF column in ${subject} file`);

  const out = new Map<string, number>();
  for (const line of lines.slice(1)) {
    const row = splitRow(line);
    if (row[iState] !== 'NEW JERSEY' && row[iState] !== 'NEW YORK') continue;
    const pct = parseProficiency(row[iPct] ?? '');
    if (pct !== null) out.set(row[iLea]!, pct);
  }
  return out;
}

type DistrictCache = Record<string, string | null>;

function loadCache(): DistrictCache {
  const path = join('data', 'cache', 'town_districts.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as DistrictCache) : {};
}

function saveCache(cache: DistrictCache): void {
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
  const [math, rla] = await Promise.all([fetchSubject('math'), fetchSubject('rla')]);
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

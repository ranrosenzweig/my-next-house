/**
 * Builds the static town dataset the web app reads.
 *
 * Runs in Node, never the browser: the Census key must not reach a client
 * bundle. Output is public/data/towns.json, which the app fetches and scores
 * client-side so weight changes re-rank instantly with no server.
 *
 *   npm run pipeline
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Measure, Town } from '../src/core/types';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'data', 'cache');
const OUT = join(ROOT, 'public', 'data', 'towns.json');
const CURATED = join(ROOT, 'data', 'curated', 'towns.csv');

const ACS_YEAR = 2023;
const DETAIL = `https://api.census.gov/data/${ACS_YEAR}/acs/acs5`;
const SUBJECT = `https://api.census.gov/data/${ACS_YEAR}/acs/acs5/subject`;

const STATES = { NJ: '34', NY: '36' } as const;
type StateCode = keyof typeof STATES;

/** Census jargon for "no estimate". Must never be read as a real number. */
const NULL_SENTINEL = -666666666;

function apiKey(): string {
  const fromEnv = process.env.CENSUS_API_KEY;
  if (fromEnv) return fromEnv;
  const envFile = join(ROOT, '.env');
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      if (line.startsWith('CENSUS_API_KEY=')) return line.slice('CENSUS_API_KEY='.length).trim();
    }
  }
  throw new Error('CENSUS_API_KEY not set; see .env.example');
}

/**
 * Geography differs by state and this decides which towns exist at all.
 *
 * NJ: every municipality is a county subdivision, and they tile the state.
 * NY: county subdivisions are *towns*, but the places people name -- Tarrytown,
 *     Nyack -- are incorporated villages nested inside them, and villages are
 *     "places". Querying the wrong geography silently drops target towns.
 */
function geography(state: StateCode): { forClause: string; inClause: string; label: string } {
  const fips = STATES[state];
  return state === 'NJ'
    ? { forClause: 'county subdivision:*', inClause: `state:${fips} county:*`, label: 'cousub' }
    : { forClause: 'place:*', inClause: `state:${fips}`, label: 'place' };
}

async function fetchCensus(base: string, get: string, state: StateCode, cacheName: string): Promise<string[][]> {
  mkdirSync(CACHE, { recursive: true });
  const cached = join(CACHE, `${cacheName}.json`);
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8')) as string[][];

  const { forClause, inClause } = geography(state);
  const url =
    `${base}?get=${encodeURIComponent(get)}` +
    `&for=${encodeURIComponent(forClause)}&in=${encodeURIComponent(inClause)}&key=${apiKey()}`;

  const res = await fetch(url, { headers: { 'User-Agent': 'my-next-house/0.1' } });
  if (!res.ok) throw new Error(`Census ${res.status}: ${(await res.text()).slice(0, 200)}`);

  const rows = (await res.json()) as string[][];
  writeFileSync(cached, JSON.stringify(rows));
  return rows;
}

function toNumber(raw: string | undefined): Measure {
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > NULL_SENTINEL ? n : null;
}

/** Strip the trailing municipal type so "Tenafly borough, ..." matches "Tenafly". */
function cleanName(name: string): string {
  return (name.split(',')[0] ?? '').replace(/\s+(city|town|township|borough|village|CDP)$/i, '').trim();
}

interface CensusRow {
  geoid: string;
  town: string;
  population: Measure;
  household_income: Measure;
  insured_rate: Measure;
}

/**
 * The trailing geography columns concatenate into the GEOID.
 * NJ: state + county + cousub (10 digits). NY: state + place (7 digits).
 */
function geoidFrom(row: string[], firstGeoColumn: number): string {
  return row.slice(firstGeoColumn).join('');
}

async function fetchState(state: StateCode): Promise<CensusRow[]> {
  const { label } = geography(state);
  const detail = await fetchCensus(DETAIL, 'NAME,B01003_001E,B19013_001E', state, `acs_${state}_${label}_detail`);
  const subject = await fetchCensus(SUBJECT, 'NAME,S2701_C03_001E', state, `acs_${state}_${label}_insured`);

  // Geography columns follow the requested variables: NAME + 2 vars = index 3.
  const insuredByGeoid = new Map<string, Measure>();
  for (const row of subject.slice(1)) insuredByGeoid.set(geoidFrom(row, 2), toNumber(row[1]));

  return detail
    .slice(1)
    .map((row) => {
      const geoid = geoidFrom(row, 3);
      return {
        geoid,
        town: cleanName(row[0]!),
        population: toNumber(row[1]),
        household_income: toNumber(row[2]),
        insured_rate: insuredByGeoid.get(geoid) ?? null,
      };
    })
    // "County subdivisions not defined" placeholders carry no people.
    .filter((r) => r.population !== null && r.population > 0);
}

// --- Centroids -------------------------------------------------------------
// TIGERweb layer 1 is County Subdivisions (NJ); 4 and 5 are Incorporated Places
// and CDPs (NY). Joined on GEOID, never on name.

const TIGERWEB =
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Places_CouSub_ConCity_SubMCD/MapServer';
const PAGE = 1000;

async function fetchCentroids(state: StateCode): Promise<Map<string, { lat: number; lon: number }>> {
  mkdirSync(CACHE, { recursive: true });
  const cached = join(CACHE, `centroids_${state}.json`);
  if (existsSync(cached)) {
    return new Map(Object.entries(JSON.parse(readFileSync(cached, 'utf8')) as Record<string, { lat: number; lon: number }>));
  }

  const layers = state === 'NJ' ? [1] : [4, 5];
  const out = new Map<string, { lat: number; lon: number }>();

  for (const layer of layers) {
    for (let offset = 0; ; offset += PAGE) {
      const url =
        `${TIGERWEB}/${layer}/query?where=${encodeURIComponent(`STATE='${STATES[state]}'`)}` +
        `&outFields=GEOID,CENTLAT,CENTLON&returnGeometry=false&f=json` +
        `&resultOffset=${offset}&resultRecordCount=${PAGE}`;
      const res = await fetch(url, { headers: { 'User-Agent': 'my-next-house/0.1' } });
      const json = (await res.json()) as {
        features?: { attributes: { GEOID: string; CENTLAT: string; CENTLON: string } }[];
        error?: { message?: string };
      };
      if (json.error) throw new Error(`TIGERweb: ${json.error.message ?? 'unknown error'}`);

      const features = json.features ?? [];
      for (const f of features) {
        const lat = Number(f.attributes.CENTLAT);
        const lon = Number(f.attributes.CENTLON);
        if (Number.isFinite(lat) && Number.isFinite(lon)) out.set(f.attributes.GEOID, { lat, lon });
      }
      if (features.length < PAGE) break;
    }
  }

  writeFileSync(cached, JSON.stringify(Object.fromEntries(out)));
  return out;
}

/** Minimal quote-aware CSV reader -- the curated file is hand-edited. */
function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  const header = splitRow(lines[0]!);
  return lines.slice(1).map((line) => {
    const cells = splitRow(line);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}

function splitRow(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

const CURATED_NUMERIC = [
  'school_quality', 'jewish_community', 'commute_minutes', 'median_home_price', 'healthcare_index',
] as const;

/**
 * Resolve one curated row to exactly one Census town.
 *
 * The curated file is keyed by name, but names are not unique -- NJ has six
 * townships called "Washington". An ambiguous name is reported and the most
 * populous candidate wins; add a `geoid` column to the CSV to pin it exactly.
 */
function resolveSeed(
  seed: Record<string, string>,
  census: (CensusRow & { state: StateCode })[],
  warnings: string[],
): string | null {
  if (seed.geoid) {
    const exact = census.find((c) => c.geoid === seed.geoid);
    if (!exact) warnings.push(`geoid ${seed.geoid} (${seed.town}) matched no Census town`);
    return exact?.geoid ?? null;
  }

  const hits = census.filter(
    (c) => c.town.toLowerCase() === (seed.town ?? '').toLowerCase() && c.state === seed.state,
  );
  if (hits.length === 0) {
    warnings.push(`"${seed.town}, ${seed.state}" matched no Census town`);
    return null;
  }
  if (hits.length > 1) {
    const best = hits.reduce((a, b) => ((b.population ?? 0) > (a.population ?? 0) ? b : a));
    warnings.push(
      `"${seed.town}, ${seed.state}" is ambiguous (${hits.length} towns share the name) — ` +
        `using GEOID ${best.geoid}, pop ${best.population?.toLocaleString()}. Add a geoid column to pin it.`,
    );
    return best.geoid;
  }
  return hits[0]!.geoid;
}

async function main() {
  const states = Object.keys(STATES) as StateCode[];

  const census = (
    await Promise.all(states.map(async (state) => (await fetchState(state)).map((r) => ({ ...r, state }))))
  ).flat();

  const centroids = new Map<string, { lat: number; lon: number }>();
  for (const state of states) {
    for (const [geoid, point] of await fetchCentroids(state)) centroids.set(geoid, point);
  }

  const curated = parseCsv(readFileSync(CURATED, 'utf8'));
  const warnings: string[] = [];
  const seedByGeoid = new Map<string, Record<string, string>>();
  for (const seed of curated) {
    const geoid = resolveSeed(seed, census, warnings);
    if (geoid) seedByGeoid.set(geoid, seed);
  }

  const towns: Town[] = census.map((row) => {
    const seed = seedByGeoid.get(row.geoid);
    const point = centroids.get(row.geoid);
    const values: Record<string, Measure> = {
      population: row.population,
      household_income: row.household_income,
      insured_rate: row.insured_rate,
    };
    for (const key of CURATED_NUMERIC) values[key] = seed ? toNumber(seed[key]) : null;
    return {
      geoid: row.geoid,
      town: row.town,
      state: row.state,
      lat: point?.lat ?? null,
      lon: point?.lon ?? null,
      values,
      ...(seed?.notes ? { notes: seed.notes } : {}),
    };
  });

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), towns }, null, 0));

  const njCount = towns.filter((t) => t.state === 'NJ').length;
  console.log(`towns:     ${towns.length} (NJ ${njCount} / NY ${towns.length - njCount})`);
  console.log(`curated:   ${seedByGeoid.size}/${curated.length} seed rows resolved to a Census town`);
  console.log(`centroids: ${pctOf(towns.filter((t) => t.lat !== null).length, towns.length)} of towns mapped`);
  console.log(`coverage:  income ${pct(towns, 'household_income')}, insured ${pct(towns, 'insured_rate')}`);
  for (const w of warnings) console.warn(`  WARN: ${w}`);
  console.log(`wrote      ${OUT}`);
}

const pctOf = (n: number, total: number) => `${Math.round((n / total) * 100)}%`;
const pct = (towns: Town[], key: string) =>
  pctOf(towns.filter((t) => t.values[key] !== null).length, towns.length);

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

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
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ACS_TO_ZORI } from '../src/core/defaultConfig';
import type { Measure, Town } from '../src/core/types';
import { fetchAmenityCounts } from './amenities';
import { fetchCommuteMinutes } from './commute';
import { parseCsv, splitRow } from './csv';
import { fetchHospitalStars } from './healthcare';
import { acsEffectiveRate, fetchPropertyTaxRates } from './propertyTax';
import { fetchParkHectares } from './recreation';
import { fetchSchoolQuality } from './schools';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'data', 'cache');
const OUT = join(ROOT, 'public', 'data', 'towns.json');
const CURATED = join(ROOT, 'data', 'curated', 'towns.csv');

const ACS_YEAR = 2023;
const DETAIL = `https://api.census.gov/data/${ACS_YEAR}/acs/acs5`;

const STATES = { NJ: '34', NY: '36' } as const;
export type StateCode = keyof typeof STATES;

/**
 * Census places dropped before anything else runs, by GEOID, with the reason.
 *
 * New York city is one NY place spanning five counties, so it arrived as a
 * single "town" of 8.5M people with county null and every centroid-based factor
 * (commute, amenities, parks) measured around one point in Brooklyn. It ranked
 * #2 of 312 on defaults. A buyer comparing suburbs cannot act on that row.
 * Splitting it into the five boroughs (counties 36005/36047/36061/36081/36085)
 * would need a county ACS pull, county centroids, a borough price source (Zillow's
 * city file has only "New York") and a school roll-up across 32 geographic
 * districts -- and commute-to-Manhattan is degenerate for Manhattan itself.
 */
export const EXCLUDED_GEOIDS: ReadonlyMap<string, string> = new Map([
  ['3651000', 'New York city: five-county city, not a suburb; boroughs not yet modelled'],
]);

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

export function toNumber(raw: string | undefined): Measure {
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > NULL_SENTINEL ? n : null;
}

/** Strip the trailing municipal type so "Tenafly borough, ..." matches "Tenafly". */
export function cleanName(name: string): string {
  return (name.split(',')[0] ?? '').replace(/\s+(city|town|township|borough|village|CDP)$/i, '').trim();
}

/**
 * The municipal type `cleanName` strips -- "borough" in "Chatham borough, ..."
 * -- lowercased, or null. Kept because it is the only thing that tells apart a
 * borough and township of one name in one county.
 */
export function municipalType(name: string): string | null {
  return /\s(city|town|township|borough|village|CDP)$/i.exec(name.split(',')[0] ?? '')?.[1]?.toLowerCase() ?? null;
}

/**
 * Census NAME carries the county for NJ county subdivisions -- "Livingston
 * township, Essex County, New Jersey" -- but not for NY places, which can
 * straddle county lines. Returns null when it is not there to be had.
 */
export function countyFromName(name: string): string | null {
  const parts = name.split(',').map((p) => p.trim());
  return parts.length >= 3 && parts[1]!.endsWith('County') ? parts[1]! : null;
}

export interface CensusRow {
  geoid: string;
  town: string;
  /** Census municipal type ("borough", "township", ...); see `municipalType`. */
  kind: string | null;
  /** Present for NJ only; used to disambiguate duplicate town names. */
  county: string | null;
  population: Measure;
  household_income: Measure;
  /** NY only: ACS-derived effective tax rate. NJ uses the state's exact table. */
  acs_tax_rate: Measure;
  /** ACS B25077 median owner-reported home value, in ACS terms (not yet rescaled). */
  acs_home_value: Measure;
  /**
   * ACS B25064 median gross rent, all renter households. Top-coded: any median
   * over $3,500 is reported as 3501, kept as that number -- it is a floor, and
   * nulling it would drop the factor for exactly the most expensive towns.
   */
  median_rent: Measure;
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
  const taxRates = new Map<string, Measure>();
  if (state === 'NY') {
    const tax = await fetchCensus(DETAIL, 'NAME,B25090_001E,B25082_001E', state, `acs_${state}_${label}_tax`);
    for (const row of tax.slice(1)) taxRates.set(geoidFrom(row, 3), acsEffectiveRate(toNumber(row[1]), toNumber(row[2])));
  }
  const value = await fetchCensus(DETAIL, 'NAME,B25077_001E,B25077_001M', state, `acs_${state}_${label}_value`);
  const homeValues = new Map(value.slice(1).map((row) => [geoidFrom(row, 3), toNumber(row[1])]));
  const rent = await fetchCensus(DETAIL, 'NAME,B25064_001E,B25064_001M', state, `acs_${state}_${label}_rent`);
  const rents = new Map(rent.slice(1).map((row) => [geoidFrom(row, 3), toNumber(row[1])]));

  // Geography columns follow the requested variables: NAME + 2 vars = index 3.
  return detail
    .slice(1)
    .map((row) => {
      const geoid = geoidFrom(row, 3);
      return {
        geoid,
        town: cleanName(row[0]!),
        kind: municipalType(row[0]!),
        county: countyFromName(row[0]!),
        population: toNumber(row[1]),
        household_income: toNumber(row[2]),
        acs_tax_rate: taxRates.get(geoid) ?? null,
        acs_home_value: homeValues.get(geoid) ?? null,
        median_rent: rents.get(geoid) ?? null,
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

// --- Home prices (Zillow ZHVI) ---------------------------------------------
// Zillow publishes market research as free bulk CSVs. This is not listing data
// and carries none of the scraping restrictions their site terms impose.

const ZHVI_URL =
  'https://files.zillowstatic.com/research/public_csvs/zhvi/' +
  'City_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv';

export interface ZhviIndex {
  /** `name|state|county` -- exact, used wherever the county is known. */
  byCounty: Map<string, number>;
  /** `name|state` -- safe only when the name is unique on both sides. */
  byName: Map<string, number>;
  asOf: string;
}

/** Zillow's city rent index -- smoothed asking rent on new leases, all home types. */
const ZORI_URL =
  'https://files.zillowstatic.com/research/public_csvs/zori/City_zori_uc_sfrcondomfr_sm_month.csv';

/** Zillow's city CSVs share one layout, so home values and rents load alike. */
async function fetchZillowCity(url: string, cacheName: string): Promise<ZhviIndex> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, cacheName);
  if (!existsSync(file)) {
    const res = await fetch(url, { headers: { 'User-Agent': 'my-next-house/0.1' } });
    if (!res.ok) throw new Error(`Zillow ${cacheName} ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }

  const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const header = splitRow(lines[0]!);
  const col = {
    name: header.indexOf('RegionName'),
    state: header.indexOf('State'),
    county: header.indexOf('CountyName'),
  };

  const byCounty = new Map<string, number>();
  const byName = new Map<string, number>();
  let asOf = '';

  for (const line of lines.slice(1)) {
    const row = splitRow(line);
    const state = row[col.state];
    if (state !== 'NJ' && state !== 'NY') continue;

    // ZHVI trails by a month or two, and not every row ends on the same month.
    let value: number | null = null;
    for (let c = header.length - 1; c > col.county; c--) {
      if (row[c]) {
        value = Number(row[c]);
        if (header[c]! > asOf) asOf = header[c]!;
        break;
      }
    }
    if (value === null || !Number.isFinite(value)) continue;

    const name = row[col.name]!;
    const county = row[col.county] ?? '';
    byCounty.set(`${name}|${state}|${county}`, value);
    byName.set(`${name}|${state}`, value);
  }

  return { byCounty, byName, asOf };
}

/**
 * Look up a town's home value without ever guessing.
 *
 * Names repeat -- NJ has six Washington townships -- so a bare name match is
 * only trusted when the name is unique on our side. Ambiguous names with no
 * county to disambiguate return null rather than an arbitrary town's price.
 *
 * The county does not always settle it either: a borough and a township of
 * the same name can share one (Chatham, Freehold, Shrewsbury -- 16 pairs),
 * and both clean to one name. Zillow has a single row for that name, so it is
 * one of the pair's price and both took it -- Shrewsbury township, 1,200
 * people, got the borough's $1.0M against a Census $163k. `ambiguous` holds
 * those `name|state|county` keys too, and they are left null for ACS to fill.
 */
export function lookupZhvi(
  town: CensusRow & { state: StateCode },
  zhvi: ZhviIndex,
  ambiguousNames: Set<string>,
): number | null {
  if (town.county) {
    if (ambiguousNames.has(`${town.town}|${town.state}|${town.county}`)) return null;
    const exact = zhvi.byCounty.get(`${town.town}|${town.state}|${town.county}`);
    if (exact !== undefined) return exact;
  }
  if (ambiguousNames.has(`${town.town}|${town.state}`)) return null;
  return zhvi.byName.get(`${town.town}|${town.state}`) ?? null;
}

/**
 * ACS B25077 runs below ZHVI: owners self-report, it is a 5-year average, and
 * it lags the market. Dividing by the median ACS/ZHVI ratio over the 1,000
 * towns that have both puts it in ZHVI terms. Validated against ZHVI: Spearman
 * 0.974, median error 10.6%, p90 28.7%. Top-coded $2,000,001 stays a floor.
 */
export const ACS_TO_ZHVI = 0.694;

export type PriceSource = 'zhvi' | 'curated' | 'acs';

/**
 * ZHVI first, then the curated seed, and ACS only where both are missing --
 * a fallback never overwrites a measured market price.
 */
export function pickHomePrice(
  zhvi: number | null,
  seed: Measure,
  acs: Measure,
): { price: number; source: PriceSource } | null {
  if (zhvi !== null) return { price: zhvi, source: 'zhvi' };
  if (seed !== null) return { price: seed, source: 'curated' };
  if (acs !== null) return { price: acs / ACS_TO_ZHVI, source: 'acs' };
  return null;
}

/**
 * How far a Zillow rent may sit from the rescaled ACS rent before it is
 * distrusted. Across 320 NJ/NY towns the ratio runs 0.7-1.9x, then jumps to
 * 5-14x for six resort towns (Montauk, Southampton, Bay Head ...) whose ZORI
 * prices seasonal rentals -- Sagaponack reads $90,000 a month. 2x falls in
 * that gap; 1.5x would also throw out Sleepy Hollow, where ACS is the one
 * that is wrong (rent-stabilized sitting tenants).
 */
export const ZORI_GUARD = 2;

/**
 * Zillow's current asking rent where ACS confirms it, else ACS rescaled to
 * Zillow's level. A ZORI value with no ACS to check it against is not used:
 * that is where the seasonal outliers live. Validated: rescaled ACS vs current
 * ZORI, Spearman 0.82, median error 10.3%, p90 30.6%.
 */
export function pickRent(zori: number | null, acs: Measure): { rent: number; source: 'zori' | 'acs' } | null {
  if (acs === null) return null;
  const scaled = Math.round(acs / ACS_TO_ZORI);
  if (zori !== null && zori <= scaled * ZORI_GUARD && zori >= scaled / ZORI_GUARD) {
    return { rent: Math.round(zori), source: 'zori' };
  }
  return { rent: scaled, source: 'acs' };
}

const NY_PLACE_COUNTY_URL =
  'https://www2.census.gov/geo/docs/reference/codes2020/place_by_cou/' +
  'st36_ny_place_by_county2020.txt';

/**
 * County for a NY place, keyed on GEOID -- the authoritative Census source.
 *
 * NY's Census NAME omits the county (places can straddle county lines), so
 * county was previously back-filled from Zillow by name. That left 600+ real
 * towns -- Salisbury, Ossining, Harrison -- blank, and mislabelled a handful
 * more. This pipe-delimited file lists every NY place with its county, keyed on
 * STATEFP+PLACEFP, which is exactly our GEOID.
 *
 * Places that straddle counties appear once per county; per the repo's rule we
 * leave those null rather than guess, so only single-county places are returned.
 */
async function fetchNyPlaceCounty(): Promise<Map<string, string>> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, 'ny_place_county.txt');
  if (!existsSync(file)) {
    const res = await fetch(NY_PLACE_COUNTY_URL, { headers: { 'User-Agent': 'my-next-house/0.1' } });
    if (!res.ok) throw new Error(`NY place-county ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }

  // STATE|STATEFP|COUNTYFP|COUNTYNAME|PLACEFP|... -- GEOID is STATEFP+PLACEFP.
  const counties = new Map<string, Set<string>>();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/).slice(1)) {
    const c = line.split('|');
    if (c.length < 5) continue;
    const geoid = c[1]! + c[4]!;
    let set = counties.get(geoid);
    if (!set) counties.set(geoid, (set = new Set()));
    set.add(c[3]!);
  }

  const byGeoid = new Map<string, string>();
  for (const [geoid, set] of counties) if (set.size === 1) byGeoid.set(geoid, [...set][0]!);
  return byGeoid;
}

const CURATED_NUMERIC = [
  'school_quality', 'jewish_community', 'commute_minutes', 'median_home_price',
] as const;

/**
 * Resolve one curated row to exactly one Census town.
 *
 * The curated file is keyed by name, but names are not unique -- NJ has six
 * townships called "Washington". An ambiguous name is reported and left
 * unresolved rather than guessed at; add a `geoid` column to the CSV to pin it.
 */
export function resolveSeed(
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
    warnings.push(
      `"${seed.town}, ${seed.state}" is ambiguous (${hits.length} towns share the name: ` +
        `${hits.map((h) => h.geoid).join(', ')}) — left unresolved. Add a geoid column to pin it.`,
    );
    return null;
  }
  return hits[0]!.geoid;
}

async function main() {
  const states = Object.keys(STATES) as StateCode[];

  const census = (
    await Promise.all(states.map(async (state) => (await fetchState(state)).map((r) => ({ ...r, state }))))
  )
    .flat()
    .filter((c) => !EXCLUDED_GEOIDS.has(c.geoid));

  const centroids = new Map<string, { lat: number; lon: number }>();
  for (const state of states) {
    for (const [geoid, point] of await fetchCentroids(state)) centroids.set(geoid, point);
  }

  const zhvi = await fetchZillowCity(ZHVI_URL, 'zhvi_city.csv');
  const zori = await fetchZillowCity(ZORI_URL, 'zori_city.csv');
  const nyCounty = await fetchNyPlaceCounty();

  // Names that repeat within a state cannot be matched on name alone.
  // Within a county too: a borough and township of one name share a county.
  const nameCounts = new Map<string, number>();
  for (const c of census) {
    for (const k of [`${c.town}|${c.state}`, ...(c.county ? [`${c.town}|${c.state}|${c.county}`] : [])])
      nameCounts.set(k, (nameCounts.get(k) ?? 0) + 1);
  }
  const ambiguousNames = new Set([...nameCounts].filter(([, n]) => n > 1).map(([k]) => k));

  const curated = parseCsv(readFileSync(CURATED, 'utf8'));
  const warnings: string[] = [];
  const seedByGeoid = new Map<string, Record<string, string>>();
  for (const seed of curated) {
    const geoid = resolveSeed(seed, census, warnings);
    if (geoid) seedByGeoid.set(geoid, seed);
  }

  // Schools and commute both need centroids, so they run after the join.
  const located = census.map((c) => ({
    geoid: c.geoid,
    lat: centroids.get(c.geoid)?.lat ?? null,
    lon: centroids.get(c.geoid)?.lon ?? null,
  }));
  const schools = await fetchSchoolQuality(located);
  const commute = await fetchCommuteMinutes(located);
  const amenities = await fetchAmenityCounts(located);
  const parks = await fetchParkHectares(located);
  const hospitals = await fetchHospitalStars(located);
  const tax = fetchPropertyTaxRates(census);

  let zhviHits = 0;
  let acsFills = 0;
  let zoriHits = 0;
  let zoriRejected = 0;
  const towns: Town[] = census.map((row) => {
    const seed = seedByGeoid.get(row.geoid);
    const point = centroids.get(row.geoid);
    const values: Record<string, Measure> = {
      population: row.population,
      household_income: row.household_income,
    };
    for (const key of CURATED_NUMERIC) values[key] = seed ? toNumber(seed[key]) : null;

    // Measured ZHVI supersedes the curated seed, which was a placeholder for it;
    // rescaled ACS fills in only where neither exists.
    const price = pickHomePrice(lookupZhvi(row, zhvi, ambiguousNames), values.median_home_price ?? null, row.acs_home_value);
    values.median_home_price = price?.price ?? null;
    if (price?.source === 'zhvi') zhviHits++;
    if (price?.source === 'acs') acsFills++;

    const zoriRent = lookupZhvi(row, zori, ambiguousNames);
    const rent = pickRent(zoriRent, row.median_rent);
    values.median_rent = rent?.rent ?? null;
    if (rent?.source === 'zori') zoriHits++;
    else if (zoriRent !== null && rent) zoriRejected++;

    // Likewise measured test scores supersede the curated letter-grade stand-in.
    const school = schools.byTown.get(row.geoid);
    if (school !== undefined) values.school_quality = school;

    // And the GTFS model supersedes the hand-entered commute times. Each mode
    // is stored separately; which of them the score uses is a UI choice.
    const modes = commute.byTown.get(row.geoid);
    if (modes) {
      values.commute_train = modes.train;
      values.commute_bus = modes.bus;
      values.commute_car = modes.car;
    }

    const walkable = amenities.byTown.get(row.geoid);
    if (walkable !== undefined) values.amenity_count = walkable;

    const parkHa = parks.byTown.get(row.geoid);
    if (parkHa !== undefined) values.park_hectares = parkHa;

    const stars = hospitals.byTown.get(row.geoid);
    if (stars !== undefined) values.hospital_stars = stars;

    const taxRate = tax.byGeoid.get(row.geoid) ?? row.acs_tax_rate;
    if (taxRate !== null) values.effective_tax_rate = taxRate;

    return {
      geoid: row.geoid,
      town: row.town,
      state: row.state,
      // NJ carries county in the Census NAME; NY does not, so a GEOID-keyed
      // Census place-to-county file fills it in.
      county: row.county ?? nyCounty.get(row.geoid) ?? null,
      lat: point?.lat ?? null,
      lon: point?.lon ?? null,
      values,
      ...(price ? { price_source: price.source } : {}),
      ...(seed?.notes ? { notes: seed.notes } : {}),
    };
  });

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), towns }, null, 0));

  const njCount = towns.filter((t) => t.state === 'NJ').length;
  console.log(`towns:     ${towns.length} (NJ ${njCount} / NY ${towns.length - njCount}), ` +
    `${EXCLUDED_GEOIDS.size} excluded: ${[...EXCLUDED_GEOIDS.values()].join('; ')}`);
  console.log(`county:    ${pctOf(towns.filter((t) => t.county !== null).length, towns.length)} resolved ` +
    `(NY straddlers left null)`);
  console.log(`curated:   ${seedByGeoid.size}/${curated.length} seed rows resolved to a Census town`);
  console.log(`centroids: ${pctOf(towns.filter((t) => t.lat !== null).length, towns.length)} of towns mapped`);
  console.log(`zhvi:      ${pctOf(zhviHits, towns.length)} matched a home value (as of ${zhvi.asOf}), ` +
    `ACS B25077 filled ${pctOf(acsFills, towns.length)} more`);
  console.log(`rent:      ${zoriHits} towns on Zillow ZORI (as of ${zori.asOf}), ` +
    `${zoriRejected} ZORI values rejected as off ACS by >${ZORI_GUARD}x, ` +
    `${pct(towns, 'median_rent')} with any rent`);
  console.log(`schools:   ${pctOf(schools.districtsResolved, towns.length)} in a district, ` +
    `${pctOf(schools.matchedEdfacts, towns.length)} with state test scores (2024-25)`);
  console.log(`commute:   ${commute.stationCount.train} rail stops, ${commute.stationCount.bus} bus stops`);
  console.log(`coverage:  income ${pct(towns, 'household_income')}, ` +
    `price ${pct(towns, 'median_home_price')}, schools ${pct(towns, 'school_quality')}`);
  console.log(`           commute — train ${pct(towns, 'commute_train')}, ` +
    `bus ${pct(towns, 'commute_bus')}, car ${pct(towns, 'commute_car')}`);
  console.log(`amenities: ${amenities.poiCount.toLocaleString()} walkable POIs, ` +
    `${pct(towns, 'amenity_count')} of towns scored`);
  console.log(`parks:     ${parks.parkCount.toLocaleString()} park polygons, ` +
    `${pct(towns, 'park_hectares')} of towns scored`);
  console.log(`hospitals: ${hospitals.hospitalCount} emergency hospitals placed, ` +
    `${pct(towns, 'hospital_stars')} of towns scored`);
  console.log(`tax:       ${tax.matched} NJ towns matched an effective rate ` +
    `(${pct(towns, 'effective_tax_rate')} of all incl. NY from ACS), ${tax.ambiguousDropped} name+county collisions dropped`);
  for (const w of warnings) console.warn(`  WARN: ${w}`);
  console.log(`wrote      ${OUT}`);
}

const pctOf = (n: number, total: number) => `${Math.round((n / total) * 100)}%`;
const pct = (towns: Town[], key: string) =>
  // `!= null` catches both null and an absent key -- a factor only set on a
  // match (effective_tax_rate) leaves no key at all on the towns it misses.
  pctOf(towns.filter((t) => t.values[key] != null).length, towns.length);

// Run only as a script, so tests can import the pure helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

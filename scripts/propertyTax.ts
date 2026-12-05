/**
 * Effective property-tax rate per town (New Jersey only).
 *
 * The source is the NJ Division of Taxation's annual "General Tax Rates" table,
 * published as a PDF. It carries two columns; only the EFFECTIVE rate is used --
 * it normalises to true market value, whereas the general rate is per $100 of
 * *assessed* value and each town assesses at a different fraction of market, so
 * the general rate ranks towns wrong (Livingston's general 6.197 vs effective
 * 3.309). The extract lives in data/curated; refresh notes are in its header.
 *
 * NJ only. New York has no single comparable rate -- county, municipal, and
 * school levies stack on assessed value with a separate village layer -- so NY
 * towns are left null, which renormalises away rather than scoring as zero.
 *
 * Names are not unique: NJ has six "Washington" municipalities, and Warren
 * County alone holds two (a township and a borough) at different rates. Census
 * cleans the municipal type off the name, so those two collapse to one key. The
 * type is matched instead -- the table's BORO/TWP against Census's borough/
 * township -- which resolves all 16 such pairs; one that still cannot be told
 * apart is dropped to null rather than guessed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseCsv } from './csv';

const CSV = join('data', 'curated', 'nj_effective_tax_rates_2024.csv');

/**
 * The tax table and Census spell the same town differently -- "FAIRLAWN BORO"
 * vs "Fair Lawn", "HASBROUCK HGHTS" vs "Hasbrouck Heights", "WOOD RIDGE" vs
 * "Wood-Ridge". Collapsing to alphanumeric-only handles the spacing and hyphen
 * gaps; the few genuine abbreviations the table uses are expanded first.
 */
const ABBREV: [RegExp, string][] = [
  // Leading directions and Mount/Point: "E RUTHERFORD", "SO HACKENSACK", "MT HOLLY".
  // Only as the first word, so "E RUTHERFORD" never falls back to Rutherford.
  [/^ e /, 'east'],
  [/^ so /, 'south'],
  [/^ no /, 'north'],
  [/^ mt /, 'mount'],
  [/^ pt /, 'point'],
  // Census "City of Orange", "Peapack and Gladstone"; the table "ORANGE", "PEAPACK GLADSTONE".
  [/^ city of /, ''],
  [/\band\b/g, ''],
  [/\bhghts\b/g, 'heights'],
  [/\bhts\b/g, 'heights'],
  [/\briv\b/g, 'river'],
  [/\btr hls\b/g, 'troy hills'],
];
function norm(s: string): string {
  let x = ` ${s.toLowerCase()} `;
  for (const [re, to] of ABBREV) x = x.replace(re, ` ${to} `);
  return x.replace(/[^a-z0-9]/g, '');
}

/**
 * Split a raw district into its name and whether it is a city.
 *
 * The type suffix is load-bearing for the *-City towns: the table writes both
 * "EGG HARBOR CITY" (the city) and "EGG HARBOR TWP" (the township), and only
 * the suffix tells them apart -- Census keeps them as "Egg Harbor City" and
 * "Egg Harbor". "TWNSHP" and "TR HLS" are the table's own abbreviations.
 */
const TYPE = /\s+(city|town|township|twp|twnshp|twsp|borough|boro|bor|village|vlg|cdp)$/i;
/** The table's type abbreviations, in Census's words. */
const KIND: Record<string, string> = {
  city: 'city', town: 'town', township: 'township', twp: 'township', twnshp: 'township',
  twsp: 'township', borough: 'borough', boro: 'borough', bor: 'borough', village: 'village', vlg: 'village', cdp: 'CDP',
};
function parseDistrict(raw: string): { base: string; isCity: boolean; kind: string | null } {
  const m = TYPE.exec(raw);
  const type = m?.[1]?.toLowerCase();
  return {
    base: m ? raw.slice(0, m.index).trim() : raw.trim(),
    isCity: type === 'city',
    kind: type ? (KIND[type] ?? null) : null,
  };
}

/**
 * New York: effective rate from Census ACS, aggregate real-estate taxes paid
 * (B25090) over aggregate owner-occupied home value (B25082), per Census place.
 *
 * NY has no single published rate -- county, town, village, and school levies
 * stack, and hamlets like Hewlett are not taxing units at all -- while ACS
 * covers every place by GEOID. Validated on NJ against the Division of
 * Taxation's exact rates, towns of 5,000+: Pearson 0.876, mean error 0.18 pts.
 *
 * AGGREGATES, never medians: ACS median taxes paid (B25103) is top-coded at
 * "$10,000+" in 552 towns -- the expensive ones -- so the median "rate" became
 * $10,001 / home value and ranked pricier towns as lower-tax (Scarsdale 0.59%).
 *
 * ACS runs slightly low against the NJ truth; the median NJ ratio rescales it
 * so NY towns are not favoured by the method alone.
 */
export const ACS_TAX_SCALE = 1.026;
export function acsEffectiveRate(aggregateTax: number | null, aggregateValue: number | null): number | null {
  if (!aggregateTax || !aggregateValue || aggregateTax <= 0 || aggregateValue <= 0) return null;
  return Math.round(((100 * aggregateTax) / aggregateValue) * ACS_TAX_SCALE * 1000) / 1000;
}

export interface TaxResult {
  /** Town GEOID -> effective tax rate (percent of true market value). */
  byGeoid: Map<string, number>;
  matched: number;
  /** GEOIDs dropped because two districts resolved to them at different rates. */
  ambiguousDropped: number;
}

export function fetchPropertyTaxRates(
  towns: { geoid: string; town: string; kind?: string | null; county: string | null; state: 'NJ' | 'NY' }[],
): TaxResult {
  // Census town set per county: normalized name -> the GEOIDs that share it,
  // and the same keyed with the municipal type, for a name two towns in one
  // county share (Freehold borough vs township, both cleaned to "Freehold").
  const census = new Map<string, Map<string, Set<string>>>();
  const add = (byName: Map<string, Set<string>>, k: string, geoid: string) => {
    let geoids = byName.get(k);
    if (!geoids) byName.set(k, (geoids = new Set()));
    geoids.add(geoid);
  };
  for (const t of towns) {
    if (t.state !== 'NJ' || !t.county) continue;
    let byName = census.get(t.county);
    if (!byName) census.set(t.county, (byName = new Map()));
    add(byName, norm(t.town), t.geoid);
    if (t.kind) add(byName, `${norm(t.town)}|${t.kind}`, t.geoid);
  }

  // Resolve each rate to a GEOID via the Census set. A GEOID reached by two
  // different rates is a genuine collision and is dropped rather than guessed.
  const rateByGeoid = new Map<string, number>();
  const conflicted = new Set<string>();
  for (const row of parseCsv(readFileSync(CSV, 'utf8'))) {
    const rate = Number(row.effective_rate);
    if (!Number.isFinite(rate)) continue;
    const byName = census.get(row.county!);
    if (!byName) continue;

    let { base, isCity, kind } = parseDistrict(row.district!);
    // A *-City town keeps "City" (Egg Harbor City); a plain city drops it
    // (Hoboken). Prefer the "<base> city" town, and only when it really exists.
    let geoids = (isCity && byName.get(norm(`${base} city`))) || byName.get(norm(base));
    // A few rows carry two type words ("CALDWELL BORO TWP", "ORANGE CITY TWP"):
    // if the name alone did not match, drop the second one too.
    if (!geoids) {
      const inner = parseDistrict(base);
      if (inner.kind) ({ base } = inner), (geoids = byName.get(norm(base)));
    }
    // A shared name: let the type decide, and only if it names exactly one.
    if (geoids && geoids.size > 1 && kind) geoids = byName.get(`${norm(base)}|${kind}`);
    if (!geoids || geoids.size !== 1) continue;

    const geoid = [...geoids][0]!;
    const prior = rateByGeoid.get(geoid);
    if (prior !== undefined && prior !== rate) conflicted.add(geoid);
    rateByGeoid.set(geoid, rate);
  }

  const byGeoid = new Map<string, number>();
  for (const [geoid, rate] of rateByGeoid) if (!conflicted.has(geoid)) byGeoid.set(geoid, rate);

  return { byGeoid, matched: byGeoid.size, ambiguousDropped: conflicted.size };
}

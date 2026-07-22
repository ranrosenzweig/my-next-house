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
 * cleans the municipal type off the name, so those two collapse to one key that
 * cannot be told apart -- that key is dropped to null rather than guessed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseCsv } from './csv';

const CSV = join('data', 'curated', 'nj_effective_tax_rates_2024.csv');

/**
 * Reduce the raw CSV district ("JERSEY CITY CITY", "LIVINGSTON TWP") to the form
 * Census already produces ("Jersey City", "Livingston"), lowercased for the join.
 *
 * Only ONE trailing type token is stripped, and only from the CSV side. The
 * Census town arrives already cleaned; stripping it again would turn "Jersey
 * City" into "Jersey" and the join would silently miss every *-City municipality.
 */
const stripType = (raw: string): string =>
  raw.replace(/\s+(city|town|township|borough|village|twp|boro|cdp)$/i, '').trim();

const districtKey = (raw: string, county: string): string => `${stripType(raw).toLowerCase()}|${county}`;
const townKey = (town: string, county: string): string => `${town.trim().toLowerCase()}|${county}`;

export interface TaxResult {
  /** Town GEOID -> effective tax rate (percent of true market value). */
  byGeoid: Map<string, number>;
  matched: number;
  /** (name, county) keys dropped because they mapped to more than one rate. */
  ambiguousDropped: number;
}

export function fetchPropertyTaxRates(
  towns: { geoid: string; town: string; county: string | null; state: 'NJ' | 'NY' }[],
): TaxResult {
  // Build the lookup, flagging any (name, county) that resolves to two rates.
  const byKey = new Map<string, number>();
  const ambiguous = new Set<string>();
  for (const row of parseCsv(readFileSync(CSV, 'utf8'))) {
    const rate = Number(row.effective_rate);
    if (!Number.isFinite(rate)) continue;
    const k = districtKey(row.district!, row.county!);
    const prior = byKey.get(k);
    if (prior !== undefined && prior !== rate) ambiguous.add(k);
    byKey.set(k, rate);
  }

  const byGeoid = new Map<string, number>();
  for (const t of towns) {
    if (t.state !== 'NJ' || !t.county) continue;
    const k = townKey(t.town, t.county);
    if (ambiguous.has(k)) continue;
    const rate = byKey.get(k);
    if (rate !== undefined) byGeoid.set(t.geoid, rate);
  }

  return { byGeoid, matched: byGeoid.size, ambiguousDropped: ambiguous.size };
}

/**
 * The Census join in `scripts/pipeline.ts`: which number a town gets, and which
 * town a number goes to. Every failure here is silent -- the pipeline still
 * writes a towns.json, just with a sentinel scored as a value or one
 * Washington township's price on another.
 */
import { describe, expect, it } from 'vitest';

import { parseCsv, splitRow } from '../scripts/csv';
import { ACS_TO_ZORI, DEFAULT_CONFIG, FACTOR_FORMAT, RENT_CAP } from '../src/core/defaultConfig';
import { composite } from '../src/core/score';
import {
  type CensusRow,
  cleanName,
  countyFromName,
  lookupZhvi,
  pickHomePrice,
  resolveSeed,
  type StateCode,
  pickRent,
  toNumber,
  type ZhviIndex,
} from '../scripts/pipeline';

type Row = CensusRow & { state: StateCode };
const row = (geoid: string, town: string, county: string | null, population: number, state: StateCode = 'NJ'): Row =>
  ({ geoid, town, kind: null, county, population, household_income: null, acs_tax_rate: null, acs_home_value: null, median_rent: null, state });

describe('median rent: the Census $3,501 cap', () => {
  // ACS reports any median rent over $3,500 as 3501. Read as null, the factor
  // would drop out for exactly the priciest towns and renormalize away, so a
  // Rent profile would rank Scarsdale *better* for renters, not worse.
  const town = (geoid: string, acsRent: string) => ({
    geoid, town: geoid, state: 'NJ' as const, county: null, lat: null, lon: null,
    values: { median_rent: pickRent(null, toNumber(acsRent))?.rent ?? null },
  });
  const rentOnly = { median_rent: { ...DEFAULT_CONFIG.factors.median_rent!, weight: 1 } };

  it('keeps the cap as a number and ranks that town as the most expensive', () => {
    expect(pickRent(null, toNumber('3501'))!.rent).toBe(RENT_CAP);
    const [capped, mid, cheap] = composite(
      [town('capped', '3501'), town('mid', '2200'), town('cheap', '1400')], rentOnly, 0,
    ).map((t) => t.score);
    expect(capped).not.toBeNull(); // measured, not renormalized away
    expect(cheap!).toBeGreaterThan(mid!);
    expect(mid!).toBeGreaterThan(capped!);
  });

  it('labels the cap as a floor, and a measured rent as itself', () => {
    expect(FACTOR_FORMAT.median_rent!(RENT_CAP)).toMatch(/^\$5,202\+$/);
    expect(FACTOR_FORMAT.median_rent!(2953)).toBe('$2,953');
  });
});

describe('pickRent: Zillow only where Census confirms it', () => {
  const scaled = (acs: number) => Math.round(acs / ACS_TO_ZORI);

  it('takes a Zillow rent within the guard band', () => {
    expect(pickRent(3000, 2200)).toEqual({ rent: 3000, source: 'zori' });
  });

  it('rejects a seasonal resort rent and falls back to rescaled ACS', () => {
    // East Hampton's ZORI ran 11x its ACS rent: summer rentals, not leases.
    expect(pickRent(40_711, 2500)).toEqual({ rent: scaled(2500), source: 'acs' });
  });

  it('uses no Zillow rent that Census cannot check', () => {
    // Sagaponack: ZORI $90,000/month, too few renters for an ACS median.
    expect(pickRent(90_000, null)).toBeNull();
  });

  it('keeps a Zillow rent above the ACS cap when it agrees with the floor', () => {
    // Scarsdale: ACS capped, ZORI $6,150 -- a real measurement above the cap.
    expect(pickRent(6150, 3501)).toEqual({ rent: 6150, source: 'zori' });
  });
});

describe('toNumber: ACS null handling', () => {
  it('reads the Census "no estimate" sentinels as null, never as a number', () => {
    // ACS annotates missing estimates with large negative codes; the
    // -666666666 family must not reach a percentile rank as a real income.
    for (const raw of ['-666666666', '-666666666.0', '-999999999', '-888888888']) {
      expect(toNumber(raw)).toBeNull();
    }
  });

  it('reads empty and absent cells as null, not zero', () => {
    expect(toNumber('')).toBeNull();
    expect(toNumber(undefined)).toBeNull();
    expect(toNumber('N/A')).toBeNull();
  });

  it('keeps a real value, including a real zero', () => {
    expect(toNumber('104250')).toBe(104250);
    expect(toNumber('0')).toBe(0);
  });
});

describe('Census NAME parsing', () => {
  it('strips the municipal type so names match the curated and Zillow keys', () => {
    expect(cleanName('Tenafly borough, Bergen County, New Jersey')).toBe('Tenafly');
    expect(cleanName('Livingston township, Essex County, New Jersey')).toBe('Livingston');
    expect(cleanName('Tarrytown village, New York')).toBe('Tarrytown');
  });

  it('takes the county from an NJ subdivision NAME', () => {
    expect(countyFromName('Livingston township, Essex County, New Jersey')).toBe('Essex County');
  });

  it('leaves an NY place county null rather than reading the state as one', () => {
    expect(countyFromName('Tarrytown village, New York')).toBeNull();
  });
});

describe('lookupZhvi: a home price never goes to the wrong same-named town', () => {
  const zhvi: ZhviIndex = {
    byCounty: new Map([['Washington|NJ|Morris County', 700_000]]),
    byName: new Map([['Washington|NJ', 400_000], ['Livingston|NJ', 900_000]]),
    asOf: '2026-10-31',
  };
  const ambiguous = new Set(['Washington|NJ']);

  it('matches exactly on name, state and county where the county is known', () => {
    expect(lookupZhvi(row('1', 'Washington', 'Morris County', 1), zhvi, ambiguous)).toBe(700_000);
  });

  it('leaves an ambiguous name null when the county does not settle it', () => {
    // The byName entry is one of six Washingtons -- whichever Zillow listed last.
    expect(lookupZhvi(row('2', 'Washington', 'Warren County', 1), zhvi, ambiguous)).toBeNull();
    expect(lookupZhvi(row('3', 'Washington', null, 1), zhvi, ambiguous)).toBeNull();
  });

  it('falls back to the bare name only when the name is unique', () => {
    expect(lookupZhvi(row('4', 'Livingston', 'Essex County', 1), zhvi, ambiguous)).toBe(900_000);
  });

  it('leaves both null when a borough and township share a name and a county', () => {
    // Zillow's one "Shrewsbury" row was given to both; it is only one of them.
    const index: ZhviIndex = {
      byCounty: new Map([['Shrewsbury|NJ|Monmouth County', 1_000_000]]),
      byName: new Map([['Shrewsbury|NJ', 1_000_000]]),
      asOf: '2026-10-31',
    };
    const both = new Set(['Shrewsbury|NJ', 'Shrewsbury|NJ|Monmouth County']);
    expect(lookupZhvi(row('5', 'Shrewsbury', 'Monmouth County', 4_000), index, both)).toBeNull();
  });
});

describe('resolveSeed: a curated row lands on exactly one GEOID', () => {
  const census = [
    row('3402776730', 'Washington', 'Bergen County', 9_000),
    row('3404177240', 'Washington', 'Warren County', 6_000),
    row('3401341310', 'Livingston', 'Essex County', 31_000),
    row('3600000001', 'Livingston', null, 3_000, 'NY'),
  ];

  it('pins by GEOID when the seed carries one, ignoring the name', () => {
    const warnings: string[] = [];
    expect(resolveSeed({ town: 'Washington', state: 'NJ', geoid: '3404177240' }, census, warnings)).toBe('3404177240');
    expect(warnings).toEqual([]);
  });

  it('returns null and warns for a GEOID that matches nothing, rather than falling back to the name', () => {
    const warnings: string[] = [];
    expect(resolveSeed({ town: 'Livingston', state: 'NJ', geoid: '9999999999' }, census, warnings)).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it('matches the name within the seed\'s state only', () => {
    expect(resolveSeed({ town: 'livingston', state: 'NJ' }, census, [])).toBe('3401341310');
    expect(resolveSeed({ town: 'Livingston', state: 'NY' }, census, [])).toBe('3600000001');
  });

  it('leaves an ambiguous name unresolved, and says so, rather than guessing', () => {
    // The more populous Washington is no likelier to be the one researched.
    const warnings: string[] = [];
    expect(resolveSeed({ town: 'Washington', state: 'NJ' }, census, warnings)).toBeNull();
    expect(warnings.join()).toMatch(/ambiguous/);
  });

  it('returns null for a name with no Census town', () => {
    expect(resolveSeed({ town: 'Nowhere', state: 'NJ' }, census, [])).toBeNull();
  });
});

describe('csv', () => {
  it('keeps a quoted comma inside its cell and unescapes doubled quotes', () => {
    expect(splitRow('a,"Teaneck, NJ","say ""hi""",b')).toEqual(['a', 'Teaneck, NJ', 'say "hi"', 'b']);
  });

  it('skips comments and blank lines, and fills short rows with empty strings', () => {
    expect(parseCsv('# note\r\ntown,state,notes\r\n\r\nTenafly,NJ\r\n')).toEqual([
      { town: 'Tenafly', state: 'NJ', notes: '' },
    ]);
  });
});

describe('pickHomePrice: ACS never overwrites a measured price', () => {
  it('keeps ZHVI and the seed over ACS, and fills only a true gap', () => {
    expect(pickHomePrice(900_000, 1_200_000, 100_000)).toEqual({ price: 900_000, source: 'zhvi' });
    expect(pickHomePrice(null, 1_200_000, 100_000)).toEqual({ price: 1_200_000, source: 'curated' });
    expect(pickHomePrice(null, null, 694_000)?.source).toBe('acs');
    expect(pickHomePrice(null, null, 694_000)?.price).toBeCloseTo(1_000_000);
    expect(pickHomePrice(null, null, null)).toBeNull();
  });
});

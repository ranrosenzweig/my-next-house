import { describe, expect, it } from 'vitest';

import { acsEffectiveRate, fetchPropertyTaxRates } from '../scripts/propertyTax';

type Row = { geoid: string; town: string; kind?: string | null; county: string | null; state: 'NJ' | 'NY' };
const njn = (geoid: string, town: string, county: string): Row => ({ geoid, town, county, state: 'NJ' });

describe('fetchPropertyTaxRates', () => {
  it('uses the EFFECTIVE rate, not the general rate', () => {
    // Kearny 2024: general 10.705, effective 2.041 — the general rate is an
    // assessment-ratio artifact (Kearny assesses at a low fraction of market),
    // so only the effective rate compares across towns.
    const { byGeoid } = fetchPropertyTaxRates([
      njn('a', 'Kearny', 'Hudson County'),
      njn('b', 'Livingston', 'Essex County'),
    ]);
    expect(byGeoid.get('a')).toBe(2.041);
    expect(byGeoid.get('b')).toBe(2.035);
  });

  it('matches municipalities whose name ends in a type word', () => {
    // "Jersey City" must not be over-stripped to "Jersey" on the join.
    expect(fetchPropertyTaxRates([njn('a', 'Jersey City', 'Hudson County')]).byGeoid.get('a')).toBe(1.919);
  });

  it('drops a name+county collision to null rather than guessing', () => {
    // Warren County holds both a Washington township and a Washington borough at
    // different rates; Census strips the type, so the two are indistinguishable.
    const { byGeoid, ambiguousDropped } = fetchPropertyTaxRates([
      njn('w', 'Washington', 'Warren County'),
      njn('m', 'Washington', 'Morris County'), // unambiguous — one Washington in Morris
    ]);
    expect(byGeoid.has('w')).toBe(false);
    expect(ambiguousDropped).toBeGreaterThanOrEqual(1);
    expect(byGeoid.get('m')).toBe(2.343);
  });

  it('tells a *-City town apart from the like-named township', () => {
    // The table writes "EGG HARBOR CITY" and "EGG HARBOR TWP"; only the type
    // suffix distinguishes the city (effective 3.488) from the township (2.388).
    // Stripping the type blindly collapsed both and dropped the pair.
    const { byGeoid } = fetchPropertyTaxRates([
      njn('c', 'Egg Harbor City', 'Atlantic County'),
      njn('t', 'Egg Harbor', 'Atlantic County'),
    ]);
    expect(byGeoid.get('c')).toBe(3.488);
    expect(byGeoid.get('t')).toBe(2.388);
  });

  it('joins across the table\'s spelling and abbreviations', () => {
    // "CHERRY HILL TWNSHP" -> Cherry Hill, "FAIRLAWN BORO" -> Fair Lawn: the
    // type abbreviation, missing space, and hyphenation all have to normalise.
    const { byGeoid } = fetchPropertyTaxRates([
      njn('ch', 'Cherry Hill', 'Camden County'),
      njn('fl', 'Fair Lawn', 'Bergen County'),
      njn('wr', 'Wood-Ridge', 'Bergen County'),
    ]);
    expect(byGeoid.get('ch')).toBe(2.663);
    expect(byGeoid.get('fl')).toBe(2.259);
    expect(byGeoid.get('wr')).toBe(2.077);
  });

  it('drops a borough and township of the same name in one county', () => {
    // Monmouth holds both a Shrewsbury borough and township at different rates;
    // Census cleans both to "Shrewsbury", so neither can be assigned safely.
    const { byGeoid } = fetchPropertyTaxRates([
      njn('s1', 'Shrewsbury', 'Monmouth County'),
      njn('s2', 'Shrewsbury', 'Monmouth County'),
    ]);
    expect(byGeoid.has('s1')).toBe(false);
    expect(byGeoid.has('s2')).toBe(false);
  });

  it('tells the pair apart by municipal type when Census supplies it', () => {
    // The table writes SHREWSBURY BORO 1.809 and SHREWSBURY TWP 2.002; with the
    // type kept from the Census NAME, each gets its own rate.
    const { byGeoid } = fetchPropertyTaxRates([
      { ...njn('b', 'Shrewsbury', 'Monmouth County'), kind: 'borough' },
      { ...njn('t', 'Shrewsbury', 'Monmouth County'), kind: 'township' },
    ]);
    expect(byGeoid.get('b')).toBe(1.809);
    expect(byGeoid.get('t')).toBe(2.002);
  });

  it('expands the table’s leading abbreviations and doubled type words', () => {
    // "E RUTHERFORD BORO" is East Rutherford (1.577), not Rutherford (2.311).
    const { byGeoid } = fetchPropertyTaxRates([
      njn('er', 'East Rutherford', 'Bergen County'),
      njn('r', 'Rutherford', 'Bergen County'),
      njn('mh', 'Mount Holly', 'Burlington County'),
      njn('slh', 'Spring Lake Heights', 'Monmouth County'), // "...HEIGHTS BOR"
      njn('c', 'Caldwell', 'Essex County'), // "CALDWELL BORO TWP"
      njn('o', 'City of Orange', 'Essex County'), // "ORANGE CITY TWP"
      njn('pg', 'Peapack and Gladstone', 'Somerset County'),
    ]);
    expect(byGeoid.get('er')).toBe(1.577);
    expect(byGeoid.get('r')).toBe(2.311);
    expect(byGeoid.get('mh')).toBe(2.361);
    expect(byGeoid.get('slh')).toBe(1.154);
    expect(byGeoid.get('c')).toBe(2.333);
    expect(byGeoid.get('o')).toBe(3.892);
    expect(byGeoid.get('pg')).toBe(1.698);
  });

  it('leaves New York towns null — the source is NJ only', () => {
    const { byGeoid } = fetchPropertyTaxRates([
      { geoid: 'ny', town: 'Tarrytown', county: 'Westchester County', state: 'NY' },
    ]);
    expect(byGeoid.has('ny')).toBe(false);
  });
});

describe('acsEffectiveRate', () => {
  it('divides aggregate taxes by aggregate value, rescaled to the NJ truth', () => {
    // Livingston ACS aggregates give 2.00% raw; the state's exact rate is 2.035.
    expect(acsEffectiveRate(2_000_000, 100_000_000)).toBe(2.052);
  });

  it('is null, never zero, when ACS has no aggregate', () => {
    expect(acsEffectiveRate(0, 0)).toBeNull();
    expect(acsEffectiveRate(null, 5e8)).toBeNull();
  });
});

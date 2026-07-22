import { describe, expect, it } from 'vitest';

import { fetchPropertyTaxRates } from '../scripts/propertyTax';

type Row = { geoid: string; town: string; county: string | null; state: 'NJ' | 'NY' };
const njn = (geoid: string, town: string, county: string): Row => ({ geoid, town, county, state: 'NJ' });

describe('fetchPropertyTaxRates', () => {
  it('uses the EFFECTIVE rate, not the general rate', () => {
    // Jersey City 2024: general 1.766, effective 1.109. Livingston: general
    // 6.197, effective 3.309 — the general rate is an assessment-ratio artifact.
    const { byGeoid } = fetchPropertyTaxRates([
      njn('a', 'Jersey City', 'Hudson County'),
      njn('b', 'Livingston', 'Essex County'),
    ]);
    expect(byGeoid.get('a')).toBe(1.109);
    expect(byGeoid.get('b')).toBe(3.309);
  });

  it('matches municipalities whose name ends in a type word', () => {
    // "Jersey City" must not be over-stripped to "Jersey" on the join.
    expect(fetchPropertyTaxRates([njn('a', 'Jersey City', 'Hudson County')]).byGeoid.get('a')).toBe(1.109);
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
    expect(byGeoid.get('m')).toBe(2.203);
  });

  it('tells a *-City town apart from the like-named township', () => {
    // The table writes "EGG HARBOR CITY" and "EGG HARBOR TWP"; only the type
    // suffix distinguishes the city (effective 1.458) from the township (3.488).
    // Stripping the type blindly collapsed both and dropped the pair.
    const { byGeoid } = fetchPropertyTaxRates([
      njn('c', 'Egg Harbor City', 'Atlantic County'),
      njn('t', 'Egg Harbor', 'Atlantic County'),
    ]);
    expect(byGeoid.get('c')).toBe(1.458);
    expect(byGeoid.get('t')).toBe(3.488);
  });

  it('joins across the table\'s spelling and abbreviations', () => {
    // "CHERRY HILL TWNSHP" -> Cherry Hill, "FAIRLAWN BORO" -> Fair Lawn: the
    // type abbreviation, missing space, and hyphenation all have to normalise.
    const { byGeoid } = fetchPropertyTaxRates([
      njn('ch', 'Cherry Hill', 'Camden County'),
      njn('fl', 'Fair Lawn', 'Bergen County'),
      njn('wr', 'Wood-Ridge', 'Bergen County'),
    ]);
    expect(byGeoid.get('ch')).toBe(2.566);
    expect(byGeoid.get('fl')).toBe(1.017);
    expect(byGeoid.get('wr')).toBe(2.057);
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

  it('leaves New York towns null — the source is NJ only', () => {
    const { byGeoid } = fetchPropertyTaxRates([
      { geoid: 'ny', town: 'Tarrytown', county: 'Westchester County', state: 'NY' },
    ]);
    expect(byGeoid.has('ny')).toBe(false);
  });
});

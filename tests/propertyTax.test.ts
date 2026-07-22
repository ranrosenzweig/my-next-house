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

  it('leaves New York towns null — the source is NJ only', () => {
    const { byGeoid } = fetchPropertyTaxRates([
      { geoid: 'ny', town: 'Tarrytown', county: 'Westchester County', state: 'NY' },
    ]);
    expect(byGeoid.has('ny')).toBe(false);
  });
});

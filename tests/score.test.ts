import { describe, expect, it } from 'vitest';

import {
  applyCommuteModes,
  composite,
  explainExclusions,
  explainScore,
  normalize,
  percentileRank,
  rankTowns,
} from '../src/core/score';
import { DEFAULT_CONFIG } from '../src/core/defaultConfig';
import type { AppConfig, Factors, ScoredTown, Town } from '../src/core/types';

const hi = (weight: number): Factors[string] =>
  ({ mode: 'higher_better', weight, label: '', source: '' });

describe('percentileRank', () => {
  it('matches pandas rank(pct=True): rank / count', () => {
    expect(percentileRank([1, 2, 3])).toEqual([1 / 3, 2 / 3, 1]);
  });

  it('averages tied ranks', () => {
    expect(percentileRank([5, 5, 9])).toEqual([0.5, 0.5, 1]);
  });

  it('passes nulls through without consuming a rank slot', () => {
    expect(percentileRank([1, null, 3])).toEqual([0.5, null, 1]);
  });
});

describe('normalize', () => {
  it('orders higher_better ascending', () => {
    const s = normalize([1, 2, 3], hi(1));
    expect(s[0]!).toBeLessThan(s[1]!);
    expect(s[1]!).toBeLessThan(s[2]!);
  });

  it('inverts lower_better', () => {
    const s = normalize([1, 2, 3], { mode: 'lower_better', weight: 1, label: '', source: '' });
    expect(s[0]!).toBeGreaterThan(s[2]!);
  });

  it('favors closest to target, not cheapest', () => {
    // A $400k town must not beat a $1M town when the budget target is $1M.
    const s = normalize([400_000, 1_000_000, 1_600_000], {
      mode: 'target', target: 1_000_000, weight: 1, label: '', source: '',
    });
    expect(s[1]!).toBeGreaterThan(s[0]!);
    expect(s[1]!).toBeGreaterThan(s[2]!);
  });
});

describe('composite', () => {
  const towns = (vals: (number | null)[][]): Town[] =>
    vals.map((v, i) => ({
      geoid: `34000${i}`, town: `t${i}`, state: 'NJ' as const, county: null,
      lat: null, lon: null, values: { a: v[0]!, b: v[1]! },
    }));

  it('renormalizes around a missing factor instead of scoring it zero', () => {
    const out = composite(towns([[1, 1], [2, null], [3, 3]]), { a: hi(1), b: hi(1) }, 0.4);
    expect(out[1]!.coverage).toBe(0.5);
    // Scored on factor "a" alone: rank 2 of 3 -> 6.67.
    expect(out[1]!.score).toBeCloseTo(6.67, 2);
  });

  it('flags a thin-coverage town as unranked', () => {
    const out = composite(towns([[1, 1], [2, null]]), { a: hi(1), b: hi(3) }, 0.6);
    expect(out[0]!.ranked).toBe(true);
    expect(out[1]!.ranked).toBe(false); // 25% coverage
  });
});

describe('applyCommuteModes', () => {
  const town = (values: Record<string, number | null>): Town => ({
    geoid: '3400001', town: 'T', state: 'NJ', county: null, lat: null, lon: null, values,
  });

  const modes = { commute_train: 47, commute_bus: 62, commute_car: 55 };

  it('scores the single selected mode', () => {
    const [t] = applyCommuteModes([town(modes)], ['bus']);
    expect(t!.values.commute_minutes).toBe(62);
  });

  it('takes the fastest when several modes are selected', () => {
    const [t] = applyCommuteModes([town(modes)], ['train', 'bus', 'car']);
    expect(t!.values.commute_minutes).toBe(47);
  });

  it('skips modes with no data rather than treating them as instant', () => {
    // NJ Transit is the only public bus feed, so NY towns have no bus figure.
    const [t] = applyCommuteModes([town({ ...modes, commute_bus: null })], ['bus', 'car']);
    expect(t!.values.commute_minutes).toBe(55);
  });

  it('yields null when no selected mode has data', () => {
    const [t] = applyCommuteModes([town({ commute_train: 40, commute_bus: null })], ['bus']);
    expect(t!.values.commute_minutes).toBeNull();
  });

  it('leaves the other factor values untouched', () => {
    const [t] = applyCommuteModes([town({ ...modes, school_quality: 77 })], ['train']);
    expect(t!.values.school_quality).toBe(77);
  });
});

// --- Ground truth: parity with the validated Python implementation ------------
// Values transcribed from the source spreadsheet; letter grades on a 4.3 scale,
// Jewish-percentage ranges at their midpoints. The expected scores below are the
// Python output, pinned so the rewrite is verified rather than assumed.

const GROUND_TRUTH: Town[] = (
  [
    ['Livingston', 'NJ', 4.3, 43.0, 50, 1_200_000, 9.5, 230_000, 31_000],
    ['Princeton', 'NJ', 4.3, 12.5, 75, 1_500_000, 9.0, 145_000, 30_000],
    ['Summit', 'NJ', 4.3, 12.5, 40, 1_400_000, 9.6, 240_000, 22_000],
    ['Tenafly', 'NJ', 4.3, 22.5, 40, 1_000_000, 9.3, 208_000, 15_000],
    ['West Orange', 'NJ', 4.0, 17.5, 48, 640_000, 9.1, 131_000, 49_000],
    ['Ridgewood', 'NJ', 4.3, 11.0, 45, 980_000, 9.2, 210_000, 25_000],
    ['Montclair', 'NJ', 4.0, 6.5, 38, 870_000, 8.3, 140_000, 39_000],
    ['Hoboken', 'NJ', 3.3, 4.0, 15, 850_000, 8.5, 130_000, 54_000],
    ['Jersey City', 'NJ', 3.3, 3.0, 20, 623_000, 7.8, 95_000, 293_000],
    ['Tarrytown', 'NY', 3.3, 8.5, 40, 685_000, 9.0, 124_000, 12_000],
    ['Nyack', 'NY', 4.0, 7.5, 50, 690_000, 8.6, 90_000, 7_000],
  ] as const
).map(([town, state, school, jewish, commute, price, hc, income, pop], i) => ({
  geoid: `ground-truth-${i}`,
  town,
  state,
  county: null,
  lat: null,
  lon: null,
  values: {
    school_quality: school,
    jewish_community: jewish,
    commute_minutes: commute,
    median_home_price: price,
    healthcare_index: hc,
    household_income: income,
    population: pop,
  },
}));

const CONFIG: AppConfig = {
  ui: DEFAULT_CONFIG.ui,
  profiles: DEFAULT_CONFIG.profiles,
  search: {
    minPopulation: 5_000, maxCommuteMinutes: 75, maxHomePrice: 1_500_000,
    minCoverage: 0.6, commuteModes: ['train'], excludedGeoids: [], excludedCounties: [],
  },
  factors: {
    school_quality: { mode: 'higher_better', weight: 3, label: 'Schools', source: 'nj doe' },
    jewish_community: { mode: 'higher_better', weight: 3, label: 'Jewish community', source: 'curated' },
    commute_minutes: { mode: 'lower_better', weight: 2, label: 'NYC commute', source: 'gtfs' },
    median_home_price: { mode: 'target', target: 1_000_000, weight: 2, label: 'Home price', source: 'zhvi' },
    healthcare_index: { mode: 'higher_better', weight: 1, label: 'Healthcare', source: 'composite' },
    household_income: { mode: 'higher_better', weight: 0.5, label: 'Income', source: 'acs' },
  },
};

describe('ground truth parity with the Python implementation', () => {
  const ranked = rankTowns(GROUND_TRUTH, CONFIG);

  it('reproduces the exact Python ranking order', () => {
    expect(ranked.map((t) => t.town)).toEqual([
      'Tenafly', 'Livingston', 'Ridgewood', 'Summit', 'West Orange',
      'Montclair', 'Princeton', 'Hoboken', 'Tarrytown', 'Nyack', 'Jersey City',
    ]);
  });

  it('reproduces the exact Python scores', () => {
    const scores = Object.fromEntries(ranked.map((t) => [t.town, t.score]));
    expect(scores).toEqual({
      Tenafly: 8.06, Livingston: 7.11, Ridgewood: 6.6, Summit: 6.32,
      'West Orange': 5.02, Montclair: 4.82, Princeton: 4.62, Hoboken: 4.03,
      Tarrytown: 3.79, Nyack: 3.52, 'Jersey City': 2.61,
    });
  });

  it('scores every ground-truth town at full coverage', () => {
    expect(ranked.every((t) => t.coverage === 1 && t.ranked)).toBe(true);
  });
});

describe('explainExclusions', () => {
  const town = (name: string, values: Record<string, number | null>): Town => ({
    geoid: name, town: name, state: 'NJ', county: null, lat: null, lon: null,
    values: { population: 10_000, commute_minutes: 30, median_home_price: 500_000, ...values },
  });


  it('attributes a town to the one filter that excludes it', () => {
    const out = explainExclusions([town('small', { population: 100 })], CONFIG);
    expect(out.total).toBe(1);
    expect(out.soleCause.minPopulation).toBe(1);
    expect(out.soleCause.maxCommuteMinutes).toBe(0);
  });

  it('attributes a town failing several filters to none of them', () => {
    // Relaxing any one alone would not return it, so counting it under each
    // would promise the user something the filter cannot deliver.
    const out = explainExclusions([town('both', { population: 100, commute_minutes: 400 })], CONFIG);
    expect(out.total).toBe(1);
    expect(out.soleCause.minPopulation).toBe(0);
    expect(out.soleCause.maxCommuteMinutes).toBe(0);
  });

  it('never counts a town twice: sole causes never exceed the total', () => {
    const towns = [
      town('ok', {}),
      town('small', { population: 100 }),
      town('slow', { commute_minutes: 400 }),
      town('both', { population: 100, commute_minutes: 400 }),
    ];
    const out = explainExclusions(towns, CONFIG);
    const sole = Object.values(out.soleCause).reduce((a, b) => a + b, 0);
    expect(out.total).toBe(3);
    expect(sole).toBeLessThanOrEqual(out.total);
    expect(sole).toBe(2);
  });

  it('treats an unknown value as not yet excluded, matching rankTowns', () => {
    const out = explainExclusions([town('unmeasured', { commute_minutes: null })], CONFIG);
    expect(out.total).toBe(0);
  });

  it('agrees with rankTowns on how many towns survive', () => {
    const towns = [
      town('ok', {}),
      town('small', { population: 100 }),
      town('slow', { commute_minutes: 400 }),
      town('pricey', { median_home_price: 9_000_000 }),
    ];
    const survivors = rankTowns(towns, CONFIG).length;
    expect(explainExclusions(towns, CONFIG).total + survivors).toBe(towns.length);
  });
});

describe('factor cutoffs', () => {
  const town = (name: string, values: Record<string, number | null>): Town => ({
    geoid: name, town: name, state: 'NJ', county: null, lat: null, lon: null,
    values: { population: 10_000, commute_minutes: 30, median_home_price: 500_000, ...values },
  });

  /** CONFIG with a minimum on one higher_better factor. */
  const withMin = (min: number | undefined): AppConfig => ({
    ...CONFIG,
    factors: {
      ...CONFIG.factors,
      school_quality: { mode: 'higher_better', weight: 3, label: 'Schools', short: 'Schools', source: 'nj doe', min },
    },
  });

  const towns = [
    town('good', { school_quality: 80 }),
    town('poor', { school_quality: 20 }),
    town('unmeasured', { school_quality: null }),
  ];

  it('excludes towns below the cutoff', () => {
    const kept = rankTowns(towns, withMin(50)).map((t) => t.town);
    expect(kept).not.toContain('poor');
    expect(kept).toContain('good');
  });

  it('keeps a town whose value is unknown -- a gap is not a failure', () => {
    // The rule the search filters already follow: unknown is "not yet
    // excluded", or gaps in the data masquerade as the buyer's criteria.
    expect(rankTowns(towns, withMin(50)).map((t) => t.town)).toContain('unmeasured');
  });

  it('applies no cutoff when none is set', () => {
    expect(rankTowns(towns, withMin(undefined))).toHaveLength(3);
  });

  it('treats a cutoff of zero as a real cutoff, not as absent', () => {
    // Distinct from undefined: 0 still excludes a negative or missing-as-zero
    // value, and the UI must be able to express it.
    const negative = [town('neg', { school_quality: -1 }), ...towns];
    expect(rankTowns(negative, withMin(0)).map((t) => t.town)).not.toContain('neg');
  });

  it('attributes the exclusion to the factor, not to a search limit', () => {
    const out = explainExclusions(towns, withMin(50));
    expect(out.total).toBe(1);
    expect(out.soleCause['factor:school_quality']).toBe(1);
    expect(out.soleCause.minPopulation).toBe(0);
  });

  it('agrees with rankTowns once a cutoff is in force', () => {
    const config = withMin(50);
    expect(explainExclusions(towns, config).total + rankTowns(towns, config).length).toBe(
      towns.length,
    );
  });

  it('scores the survivors against each other, not against the excluded', () => {
    // Percentile rank is relative to the peer set, so removing the weak towns
    // must re-spread the survivors rather than leave a gap at the bottom.
    const wide = [
      town('a', { school_quality: 90 }),
      town('b', { school_quality: 80 }),
      town('c', { school_quality: 10 }),
    ];
    const cut = rankTowns(wide, withMin(50));
    expect(cut).toHaveLength(2);
    expect(cut[cut.length - 1]!.normalized.school_quality).toBe(5); // 1 of 2, not 3.33
  });
});

describe('place exclusions', () => {
  const town = (name: string, state: 'NJ' | 'NY', county: string | null): Town => ({
    geoid: `geoid-${name}`, town: name, state, county, lat: null, lon: null,
    values: { population: 10_000, commute_minutes: 30, median_home_price: 500_000, school_quality: 80 },
  });

  const withExclusions = (patch: Partial<AppConfig['search']>): AppConfig => ({
    ...CONFIG,
    search: { ...CONFIG.search, ...patch },
  });

  it('drops a town by GEOID, keeping its same-named twin', () => {
    // NJ has six Washington townships; excluding one must not take the others.
    const a = town('Washington', 'NJ', 'Warren County');
    const b = { ...town('Washington', 'NJ', 'Morris County'), geoid: 'geoid-Washington-2' };
    const kept = rankTowns([a, b], withExclusions({ excludedGeoids: [a.geoid] })).map((t) => t.geoid);
    expect(kept).toEqual(['geoid-Washington-2']);
  });

  it('excludes a county only in the state named, since names recur', () => {
    // Essex County exists in both NJ and NY; the state|county key must not
    // sweep out the wrong state's towns.
    const njEssex = town('Montclair', 'NJ', 'Essex County');
    const nyEssex = town('Elizabethtown', 'NY', 'Essex County');
    const kept = rankTowns(
      [njEssex, nyEssex],
      withExclusions({ excludedCounties: ['NJ|Essex County'] }),
    ).map((t) => t.town);
    expect(kept).toEqual(['Elizabethtown']);
  });

  it('keeps a town whose county is unknown, since it cannot match one', () => {
    const noCounty = town('Nowhere', 'NY', null);
    const kept = rankTowns([noCounty], withExclusions({ excludedCounties: ['NY|Somewhere County'] }));
    expect(kept).toHaveLength(1);
  });

  it('attributes an excluded town to the exclusion, and agrees with rankTowns', () => {
    const a = town('drop', 'NJ', 'Bergen County');
    const b = town('keep', 'NJ', 'Bergen County');
    const config = withExclusions({ excludedGeoids: [a.geoid] });
    const out = explainExclusions([a, b], config);
    expect(out.total).toBe(1);
    expect(out.soleCause.excludedGeoids).toBe(1);
    expect(out.total + rankTowns([a, b], config).length).toBe(2);
  });
});

describe('explainScore: where a score comes from', () => {
  // The ground-truth set scores every town at full coverage, so it exercises
  // the all-present case; a hand-built town covers the missing-data case.
  const ranked = rankTowns(GROUND_TRUTH, CONFIG);

  it('contributions sum to the score, for every town', () => {
    for (const t of ranked) {
      const { contributions } = explainScore(t, CONFIG.factors);
      const sum = contributions.reduce((s, c) => s + c.contribution, 0);
      expect(Math.round(sum * 100) / 100, t.town).toBe(t.score);
    }
  });

  it('the shown points sum to the shown score exactly, for every town', () => {
    // Rounding each contribution independently drifts a cent or two from the
    // score; apportionment must make the visible column add up to the total.
    for (const t of ranked) {
      const { contributions } = explainScore(t, CONFIG.factors);
      const shown = contributions.reduce((s, c) => s + c.points, 0);
      expect(Math.round(shown * 100) / 100, t.town).toBe(t.score);
    }
  });

  it('keeps each shown point within a cent of the true contribution', () => {
    for (const c of explainScore(ranked[0]!, CONFIG.factors).contributions) {
      expect(Math.abs(c.points - c.contribution)).toBeLessThanOrEqual(0.01 + 1e-9);
    }
  });

  it('shares sum to 1 and are the renormalized weights', () => {
    const t = ranked[0]!;
    const { contributions } = explainScore(t, CONFIG.factors);
    const shareSum = contributions.reduce((s, c) => s + c.share, 0);
    expect(shareSum).toBeCloseTo(1, 10);
    // Full coverage here, so each share is the nominal weight over the total.
    const total = Object.values(CONFIG.factors).reduce((s, f) => s + f.weight, 0);
    for (const c of contributions) expect(c.share).toBeCloseTo(c.weight / total, 10);
  });

  it('orders factors by contribution, largest first', () => {
    const { contributions } = explainScore(ranked[0]!, CONFIG.factors);
    const points = contributions.map((c) => c.contribution);
    expect(points).toEqual([...points].sort((a, b) => b - a));
  });

  it('lists a missing factor rather than scoring it, and rescales the rest', () => {
    // One town with no home-price value: its weight (2) leaves the denominator,
    // so the surviving factors' shares rise to fill it.
    const towns: Town[] = [
      { geoid: 'a', town: 'A', state: 'NJ', county: null, lat: null, lon: null,
        values: { school_quality: 90, jewish_community: 80, commute_minutes: 30,
                  median_home_price: null, healthcare_index: 7, household_income: 90_000 } },
      { geoid: 'b', town: 'B', state: 'NJ', county: null, lat: null, lon: null,
        values: { school_quality: 50, jewish_community: 40, commute_minutes: 50,
                  median_home_price: 900_000, healthcare_index: 5, household_income: 70_000 } },
    ];
    const [a] = rankTowns(towns, { ...CONFIG, search: { ...CONFIG.search, minCoverage: 0 } });
    const { contributions, missing } = explainScore(a!, CONFIG.factors);
    expect(missing).toContain('median_home_price');
    expect(contributions.some((c) => c.key === 'median_home_price')).toBe(false);
    // Shares still sum to 1 across the surviving factors. Total weight is 11.5;
    // home price (2) drops out, so schools' share rises to 3/9.5.
    expect(contributions.find((c) => c.key === 'school_quality')!.share).toBeCloseTo(3 / 9.5, 6);
    expect(contributions.reduce((s, c) => s + c.share, 0)).toBeCloseTo(1, 10);
    const sum = contributions.reduce((s, c) => s + c.contribution, 0);
    expect(Math.round(sum * 100) / 100).toBe(a!.score);
  });

  it('returns nothing to explain for an unscored town', () => {
    const t: ScoredTown = {
      geoid: 'x', town: 'X', state: 'NJ', county: null, lat: null, lon: null,
      values: {}, score: null, coverage: 0, ranked: false, normalized: {},
    };
    const { contributions, missing } = explainScore(t, CONFIG.factors);
    expect(contributions).toEqual([]);
    expect(missing).toEqual(Object.keys(CONFIG.factors));
  });
});

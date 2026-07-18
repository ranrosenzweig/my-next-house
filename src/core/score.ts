/**
 * Composite scoring for candidate towns.
 *
 * Port of the validated Python implementation; `tests/score.test.ts` pins the
 * output to the same rankings and the same scores to two decimals.
 *
 * Each factor is normalized to 0-10 by percentile rank within the peer set,
 * then combined as a weighted mean. Percentile rank rather than min-max: one
 * $4M outlier town should not compress every other town into the bottom of the
 * scale. Scores are therefore relative to the towns under consideration.
 */
import type { AppConfig, FactorKey, Factors, Measure, ScoredTown, Town } from './types';

export const SCALE = 10;

/**
 * pandas `Series.rank(pct=True)` semantics: 1-based rank averaged across ties,
 * divided by the count of non-null values. Nulls stay null.
 */
export function percentileRank(values: readonly Measure[]): Measure[] {
  const present = values
    .map((v, i) => ({ v, i }))
    .filter((e): e is { v: number; i: number } => e.v !== null && Number.isFinite(e.v));

  const n = present.length;
  const out: Measure[] = values.map(() => null);
  if (n === 0) return out;

  present.sort((a, b) => a.v - b.v);

  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && present[j + 1]!.v === present[i]!.v) j++;
    // Ties share the average of the ranks they span (1-based).
    const averageRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k++) out[present[k]!.i] = averageRank / n;
    i = j + 1;
  }
  return out;
}

/** Map raw factor values onto 0-10 according to the factor's mode. */
export function normalize(values: readonly Measure[], spec: Factors[string]): Measure[] {
  let series: Measure[] = [...values];
  let invert = spec.mode === 'lower_better';

  if (spec.mode === 'target') {
    // Closeness to the target becomes a lower-is-better distance.
    series = series.map((v) => (v === null ? null : Math.abs(v - spec.target)));
    invert = true;
  }

  return percentileRank(series).map((p) => (p === null ? null : (invert ? 1 - p : p) * SCALE));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Weighted mean of normalized factors, renormalizing around missing data.
 *
 * A town missing a factor has that factor's weight removed and the remainder
 * rescaled, so a gap is never scored as a zero. Coverage is reported so a town
 * scored on half its factors is not mistaken for a confident result.
 */
export function composite(towns: readonly Town[], factors: Factors, minCoverage: number): ScoredTown[] {
  const keys = Object.keys(factors);
  const totalWeight = keys.reduce((sum, k) => sum + factors[k]!.weight, 0);

  const normalized: Record<FactorKey, Measure[]> = {};
  for (const key of keys) {
    normalized[key] = normalize(towns.map((t) => t.values[key] ?? null), factors[key]!);
  }

  return towns.map((town, i) => {
    let weighted = 0;
    let appliedWeight = 0;
    const perFactor: Record<FactorKey, Measure> = {};

    for (const key of keys) {
      const value = normalized[key]![i]!;
      perFactor[key] = value;
      if (value === null) continue;
      const { weight } = factors[key]!;
      weighted += value * weight;
      appliedWeight += weight;
    }

    const coverage = totalWeight > 0 ? appliedWeight / totalWeight : 0;
    return {
      ...town,
      score: appliedWeight > 0 ? round2(weighted / appliedWeight) : null,
      coverage: round2(coverage),
      ranked: coverage >= minCoverage,
      normalized: perFactor,
    };
  });
}

/**
 * Filter, treating an unknown value as "not yet excluded".
 *
 * A town with no commute estimate has not failed the commute test -- it simply
 * has not been measured. Dropping it would hide towns behind gaps in the data
 * rather than behind the buyer's actual criteria; low coverage flags them instead.
 */
function within(value: Measure, limit: number, op: 'min' | 'max'): boolean {
  if (value === null) return true;
  return op === 'max' ? value <= limit : value >= limit;
}

/** Apply search filters, then score and sort the surviving towns. */
export function rankTowns(towns: readonly Town[], config: AppConfig): ScoredTown[] {
  const { search } = config;

  const survivors = towns.filter(
    (t) =>
      within(t.values.population ?? null, search.minPopulation, 'min') &&
      within(t.values.commute_minutes ?? null, search.maxCommuteMinutes, 'max') &&
      within(t.values.median_home_price ?? null, search.maxHomePrice, 'max'),
  );

  return composite(survivors, config.factors, search.minCoverage).sort((a, b) => {
    if (a.ranked !== b.ranked) return a.ranked ? -1 : 1;
    return (b.score ?? -Infinity) - (a.score ?? -Infinity);
  });
}

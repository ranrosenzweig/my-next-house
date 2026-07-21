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
import type {
  AppConfig,
  CommuteMode,
  FactorKey,
  Factors,
  Measure,
  ScoredTown,
  Town,
} from './types';
import { COMMUTE_KEY, countyKey } from './types';

export const SCALE = 10;

/**
 * Collapse the per-mode commute figures into the single value the factor scores.
 *
 * The best of the selected modes wins: if you would take either the train or
 * the car, your commute is whichever is faster. Modes with no data for a town
 * are skipped rather than counted as zero -- NJ Transit is the only bus feed
 * with public GTFS, so NY towns have no bus figure at all and must not be
 * treated as having an instant one.
 */
export function applyCommuteModes(towns: readonly Town[], modes: readonly CommuteMode[]): Town[] {
  return towns.map((town) => {
    const candidates = modes
      .map((m) => town.values[COMMUTE_KEY[m]] ?? null)
      .filter((v): v is number => v !== null);

    return {
      ...town,
      values: {
        ...town.values,
        commute_minutes: candidates.length > 0 ? Math.min(...candidates) : null,
      },
    };
  });
}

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

export interface FactorContribution {
  key: FactorKey;
  /** This factor's 0-10 rank strength for the town. */
  normalized: number;
  weight: number;
  /** Weight as a fraction of the weight actually applied; the shares sum to 1. */
  share: number;
  /** `share * normalized`: the exact points this factor puts into the score. */
  contribution: number;
  /**
   * `contribution` rounded to two decimals, apportioned so the shown points sum
   * exactly to the shown score. Rounding each independently lost a cent or two
   * against the score, which reads as the breakdown contradicting the total.
   */
  points: number;
}

/**
 * Round each contribution to a cent, distributing the leftover so the rounded
 * points sum to the rounded score -- largest-remainder apportionment, the same
 * reason the filter breakdown makes its parts sum to the whole.
 */
function apportionPoints(contributions: readonly { contribution: number }[], score: number): number[] {
  const target = Math.round(score * 100);
  const cents = contributions.map((c) => c.contribution * 100);
  const floors = cents.map(Math.floor);
  let residual = target - floors.reduce((s, n) => s + n, 0);

  // Hand the spare cents to the largest fractional remainders first.
  const order = cents
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  const out = [...floors];
  for (let k = 0; k < residual && k < order.length; k++) out[order[k]!.i]!++;
  return out.map((n) => n / 100);
}

export interface ScoreExplanation {
  /** Present factors, largest contribution first -- the answer to "why here". */
  contributions: FactorContribution[];
  /** Factors with no value for this town: dropped from the mean, not scored zero. */
  missing: FactorKey[];
}

/**
 * Decompose a town's score into what each factor put into it.
 *
 * The score is a weighted mean over the factors the town actually has, so a
 * factor's contribution is its rank times its *renormalized* share -- the
 * nominal weight divided by the weight applied, not the weight over all
 * factors. A town missing home price has every other factor's share rise to
 * fill the gap, and this is where that becomes visible. The contributions sum
 * to the score by construction; `explainScore` in the tests pins that.
 */
export function explainScore(town: ScoredTown, factors: Factors): ScoreExplanation {
  const keys = Object.keys(factors);
  const missing: FactorKey[] = [];
  let appliedWeight = 0;

  for (const key of keys) {
    const v = town.normalized[key] ?? null;
    if (v === null) missing.push(key);
    else appliedWeight += factors[key]!.weight;
  }

  if (appliedWeight === 0) return { contributions: [], missing };

  const raw = keys
    .filter((k) => (town.normalized[k] ?? null) !== null)
    .map((key) => {
      const normalized = town.normalized[key]!;
      const weight = factors[key]!.weight;
      const share = weight / appliedWeight;
      return { key, normalized, weight, share, contribution: share * normalized };
    })
    .sort((a, b) => b.contribution - a.contribution);

  const points = apportionPoints(raw, town.score ?? 0);
  const contributions = raw.map((c, i) => ({ ...c, points: points[i]! }));
  return { contributions, missing };
}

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

/** Prefix marking an exclusion as caused by a factor cutoff rather than a search limit. */
export const FACTOR_FILTER = 'factor:';

/**
 * Every filter currently in force, keyed by the setting that drives each one.
 *
 * Built from the config rather than inlined, so an exclusion can be attributed
 * to the setting responsible and a factor cutoff joins the list simply by being
 * set. `explainExclusions` and `rankTowns` both read this -- a breakdown that
 * drifted from the real filters would misreport where the towns went.
 */
function activeFilters(config: AppConfig): { key: string; passes: (t: Town) => boolean }[] {
  const { search, factors } = config;

  const filters = [
    { key: 'minPopulation', passes: (t: Town) => within(t.values.population ?? null, search.minPopulation, 'min') },
    { key: 'maxCommuteMinutes', passes: (t: Town) => within(t.values.commute_minutes ?? null, search.maxCommuteMinutes, 'max') },
    { key: 'maxHomePrice', passes: (t: Town) => within(t.values.median_home_price ?? null, search.maxHomePrice, 'max') },
  ];

  // Explicit exclusions are definite, not "unknown is not yet excluded": the
  // buyer named these outright. Added only when non-empty so an empty list does
  // not become an always-passing filter cluttering the exclusion breakdown.
  if (search.excludedGeoids.length > 0) {
    const set = new Set(search.excludedGeoids);
    filters.push({ key: 'excludedGeoids', passes: (t: Town) => !set.has(t.geoid) });
  }
  if (search.excludedCounties.length > 0) {
    const set = new Set(search.excludedCounties);
    // A town with no county cannot match an excluded one, so it is kept.
    filters.push({
      key: 'excludedCounties',
      passes: (t: Town) => t.county === null || !set.has(countyKey(t.state, t.county)),
    });
  }

  for (const [key, spec] of Object.entries(factors)) {
    // Only higher_better carries a cutoff, and only when one is actually set.
    if (spec.mode !== 'higher_better' || spec.min === undefined) continue;
    const min = spec.min;
    filters.push({
      key: `${FACTOR_FILTER}${key}`,
      // `within` keeps the repo rule: an unmeasured factor has not failed the
      // cutoff, it simply has not been measured. Low coverage flags it instead.
      passes: (t: Town) => within(t.values[key] ?? null, min, 'min'),
    });
  }

  return filters;
}

export interface Exclusions {
  /** Towns removed by at least one filter. */
  total: number;
  /**
   * Per setting, how many towns *only* that filter excludes -- so relaxing it
   * alone would return exactly this many.
   *
   * Not the count failing each filter: on the default settings those overlap
   * heavily (1,410 fail commute, 1,118 fail population, but only 1,538 are
   * excluded in total), and presenting them as a breakdown would imply the
   * exclusions are additive when two thirds of them are not.
   */
  soleCause: Record<string, number>;
}

/** Where the filtered-out towns went, attributed to the setting responsible. */
export function explainExclusions(towns: readonly Town[], config: AppConfig): Exclusions {
  const filters = activeFilters(config);
  const soleCause: Record<string, number> = {};
  for (const { key } of filters) soleCause[key] = 0;
  let total = 0;

  for (const town of towns) {
    const failed = filters.filter((f) => !f.passes(town));
    if (failed.length === 0) continue;
    total++;
    if (failed.length === 1) soleCause[failed[0]!.key]!++;
  }
  return { total, soleCause };
}

/** Apply search filters, then score and sort the surviving towns. */
export function rankTowns(towns: readonly Town[], config: AppConfig): ScoredTown[] {
  const { search } = config;
  const filters = activeFilters(config);

  const survivors = towns.filter((t) => filters.every((f) => f.passes(t)));

  return composite(survivors, config.factors, search.minCoverage).sort((a, b) => {
    if (a.ranked !== b.ranked) return a.ranked ? -1 : 1;
    return (b.score ?? -Infinity) - (a.score ?? -Infinity);
  });
}

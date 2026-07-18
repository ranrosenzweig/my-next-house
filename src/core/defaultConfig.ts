import type { AppConfig } from './types';

/**
 * Default weights and search limits.
 *
 * `source` is shown in the settings UI so it is always visible which factors
 * rest on real measurements and which are still hand-seeded.
 */
export const DEFAULT_CONFIG: AppConfig = {
  search: {
    maxCommuteMinutes: 75,
    minPopulation: 5_000,
    maxHomePrice: 1_500_000,
    minCoverage: 0.6,
  },
  factors: {
    school_quality: {
      mode: 'higher_better', weight: 3,
      label: 'Schools', source: 'curated — NJ DOE / NYSED pending',
    },
    jewish_community: {
      mode: 'higher_better', weight: 3,
      label: 'Jewish community', source: 'curated — no API exists',
    },
    commute_minutes: {
      mode: 'lower_better', weight: 2,
      label: 'NYC commute', source: 'curated — GTFS pending',
    },
    median_home_price: {
      mode: 'target', target: 1_000_000, weight: 2,
      label: 'Home price', source: 'curated — Zillow ZHVI pending',
    },
    healthcare_index: {
      mode: 'higher_better', weight: 1,
      label: 'Healthcare', source: 'curated — CMS Care Compare pending',
    },
    household_income: {
      mode: 'higher_better', weight: 0.5,
      label: 'Household income', source: 'Census ACS B19013 — measured',
    },
    insured_rate: {
      mode: 'higher_better', weight: 0.5,
      label: 'Insured rate', source: 'Census ACS S2701 — measured',
    },
  },
};

/** Factor units, for display formatting only. */
export const FACTOR_FORMAT: Record<string, (v: number) => string> = {
  school_quality: (v) => v.toFixed(1),
  jewish_community: (v) => `${v.toFixed(0)}%`,
  commute_minutes: (v) => `${v.toFixed(0)} min`,
  median_home_price: (v) => `$${(v / 1000).toFixed(0)}k`,
  healthcare_index: (v) => v.toFixed(1),
  household_income: (v) => `$${(v / 1000).toFixed(0)}k`,
  insured_rate: (v) => `${v.toFixed(1)}%`,
  population: (v) => v.toLocaleString(),
};

export const formatFactor = (key: string, v: number | null): string =>
  v === null ? '—' : (FACTOR_FORMAT[key] ?? ((n: number) => String(n)))(v);

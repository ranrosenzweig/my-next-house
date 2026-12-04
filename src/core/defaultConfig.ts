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
    /**
     * 0.5, not 0.6. Income, insured rate, home price, and schools together come
     * to exactly half the total weight, so a 0.6 floor hides every town that is
     * not hand-seeded -- which is every town discovery finds. Raise it once
     * commute and healthcare are connected.
     */
    minCoverage: 0.5,
    /** Train only by default — it is the mode with real, validated schedule data. */
    commuteModes: ['train'],
    /** No towns or counties excluded by default; the buyer adds them in Settings. */
    excludedGeoids: [],
    excludedCounties: [],
  },
  ui: {
    // Open by default: a table below a collapsed panel invites reading the
    // ranking without knowing what shaped it.
    weightsOpen: true,
    showUnranked: false,
    rowsPerPage: 50,
    page: 1,
    sortKey: 'score',
    sortDesc: true,
    query: '',
    hoverSyncMap: true,
  },
  factors: {
    school_quality: {
      mode: 'higher_better', weight: 3,
      label: 'Schools', short: 'Schools',
      description:
        'The share of students scoring proficient on state tests — the closest public read on how good the local schools are.',
      source: 'EDFacts SY2017-18 — measured (% proficient)', verified: '2026-07-18',
    },
    jewish_community: {
      mode: 'higher_better', weight: 3,
      label: 'Jewish community', short: 'Jewish',
      description:
        'How established the local Jewish community is — synagogues, day schools, and kosher amenities — compiled by hand where no dataset exists.',
      source: 'curated — no API exists',
    },
    commute_minutes: {
      mode: 'lower_better', weight: 2,
      label: 'NYC commute', short: 'Commute',
      description:
        'How long the trip into Manhattan takes on your selected modes — the daily cost of living outside the city.',
      source: 'best of the selected modes',
    },
    median_home_price: {
      mode: 'target', target: 1_000_000, weight: 2,
      label: 'Home price', short: 'Price',
      description:
        "The typical home value in the town, from Zillow's home-value index — the price of getting in.",
      source: 'Zillow ZHVI — measured', verified: '2026-07-18',
    },
    effective_tax_rate: {
      mode: 'lower_better', weight: 1.5,
      label: 'Property tax rate', short: 'Tax',
      description:
        'Yearly property tax as a percentage of home value — the recurring cost of owning, on top of the price.',
      source: 'NJ Div. of Taxation 2024 (exact); NY from Census ACS, validated ±0.18 pts',
      verified: '2026-07-22',
    },
    amenity_count: {
      mode: 'higher_better', weight: 1,
      label: 'Walkable amenities', short: 'Walkable',
      description:
        'How many shops, restaurants, and services sit within a short walk of the town centre — a proxy for walkable daily life.',
      source: 'OpenStreetMap — places within 1.5 km of the centre',
    },
    park_hectares: {
      mode: 'higher_better', weight: 1,
      label: 'Green space', short: 'Parks',
      description:
        'How much park and nature reserve lies within a few kilometres of the centre — room to walk, play, and get outside.',
      source: 'OpenStreetMap — hectares of park within 3 km of the centre',
    },
    healthcare_index: {
      mode: 'higher_better', weight: 1,
      label: 'Healthcare', short: 'Health',
      description:
        'How reachable and well-rated nearby hospitals and medical care are.',
      source: 'curated — CMS Care Compare pending',
    },
    household_income: {
      mode: 'higher_better', weight: 0.5,
      label: 'Household income', short: 'Income',
      description:
        "Median household income — a proxy for the area's affluence and economic stability.",
      source: 'Census ACS B19013 — measured', verified: '2026-07-18',
    },
    insured_rate: {
      mode: 'higher_better', weight: 0.5,
      label: 'Insured rate', short: 'Insured',
      description:
        'The share of residents with health insurance — a proxy for economic security and access to care.',
      source: 'Census ACS S2701 — measured', verified: '2026-07-18',
    },
  },
};

/** Factor units, for display formatting only. */
/** Per-mode provenance, shown next to the mode toggles so confidence is visible. */
export const COMMUTE_SOURCE: Record<
  string,
  { label: string; source: string; verified?: string }
> = {
  train: { label: 'Train', source: 'GTFS schedules — validated ±7 min', verified: '2026-07-18' },
  bus: { label: 'Bus', source: 'GTFS schedules — NJ Transit only, no NY feed' },
  car: { label: 'Car', source: 'estimated from distance, not routed' },
};

export const FACTOR_FORMAT: Record<string, (v: number) => string> = {
  school_quality: (v) => `${v.toFixed(0)}%`,
  amenity_count: (v) => v.toFixed(0),
  park_hectares: (v) => `${v.toFixed(0)} ha`,
  jewish_community: (v) => `${v.toFixed(0)}%`,
  commute_minutes: (v) => `${v.toFixed(0)} min`,
  // Grouped, so a $1M town reads "$1,000k" rather than "$1000k" -- with the
  // default $1.5M ceiling a good share of towns land in four figures here.
  median_home_price: (v) => `$${Math.round(v / 1000).toLocaleString()}k`,
  effective_tax_rate: (v) => `${v.toFixed(2)}%`,
  healthcare_index: (v) => v.toFixed(1),
  household_income: (v) => `$${(v / 1000).toFixed(0)}k`,
  insured_rate: (v) => `${v.toFixed(1)}%`,
  population: (v) => v.toLocaleString(),
};

/**
 * How a factor's cutoff is entered: the suffix shown, the step, and the scale
 * between what is typed and what is stored. Money is typed in thousands, as it
 * is everywhere else in this app -- "75K", not "75000".
 *
 * Suffixes are terse because the control sits inline beside the slider. The
 * unit is already spelled out in the factor's label and source line above it.
 */
export const FACTOR_CUTOFF: Record<string, { suffix: string; step: number; scale: number }> = {
  school_quality: { suffix: '%', step: 5, scale: 1 },
  jewish_community: { suffix: '%', step: 5, scale: 1 },
  amenity_count: { suffix: '', step: 10, scale: 1 },
  park_hectares: { suffix: 'ha', step: 25, scale: 1 },
  healthcare_index: { suffix: '', step: 0.5, scale: 1 },
  household_income: { suffix: 'K', step: 10, scale: 1000 },
  insured_rate: { suffix: '%', step: 1, scale: 1 },
};

export const formatFactor = (key: string, v: number | null): string =>
  v === null ? '—' : (FACTOR_FORMAT[key] ?? ((n: number) => String(n)))(v);

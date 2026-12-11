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
     * 0.5. The one hand-seeded factor (Jewish community) carries 3 of the 15
     * weight and exists for 11 towns, so a fully measured discovered town tops
     * out at 0.8 -- and one without a Zillow price at about 0.67. A higher floor
     * would hide much of what discovery finds.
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
      source: 'NJSLA and NYSED 2024-25, grades 3-8 — measured (% proficient); NY opt-outs read some districts ~4 pts low', verified: '2026-12-11',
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
        "The typical home value in the town, from Zillow's home-value index — the price of getting in. Where Zillow has no figure, a ≈ marks an estimate from what owners report to the Census, scaled to Zillow's level.",
      source: 'Zillow ZHVI — measured; ≈ Census ACS B25077 rescaled, validated ±11% median (p90 ±29%)',
      verified: '2026-12-05',
    },
    effective_tax_rate: {
      mode: 'lower_better', weight: 1.5,
      label: 'Property tax rate', short: 'Tax',
      description:
        "Yearly property tax as a percentage of home value — the recurring cost of owning, on top of the price. NJ figures are the state's official rates; NY figures are estimated from what owners report to the Census, and read low where co-ops are common.",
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
    hospital_stars: {
      mode: 'higher_better', weight: 1,
      label: 'Hospital quality', short: 'Hospital',
      description:
        "The best Medicare star rating (1–5★) among emergency hospitals within 10 km — a measure of safety and outcomes, not of a hospital's reputation. About half of commutable towns have a 5★ hospital nearby, so this mostly flags the under-served ones.",
      source: 'CMS Medicare stars (1–5) — best ER hospital within 10 km; correlates ~0.7 with researched scores',
    },
    household_income: {
      mode: 'higher_better', weight: 0.5,
      label: 'Household income', short: 'Income',
      description:
        "Median household income — a proxy for the area's affluence and economic stability.",
      source: 'Census ACS B19013 — measured', verified: '2026-07-18',
    },
    // Weight 0: only a Rent profile turns it on, so default rankings are unchanged.
    median_rent: {
      mode: 'lower_better', weight: 0,
      label: 'Median rent', short: 'Rent',
      description:
        "The typical monthly rent a newcomer would pay — Zillow's current asking rents where available, otherwise the Census median rescaled to the same level.",
      source: 'Zillow ZORI where Census confirms it; else Census ACS B25064 rescaled, ±10% median',
      verified: '2026-12-05',
    },
  },
  profiles: { active: 'Default', saved: { Default: { weights: {} } } },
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

// One formatter, built once. `toLocaleString()` builds a fresh one per call, and
// these run for every table cell on every re-rank: ~1ms of a ~13ms slider move.
const grouped = new Intl.NumberFormat();

/**
 * ACS rent sits below Zillow's: it counts sitting tenants, rent-stabilized
 * units included, over a 5-year window. The median ACS/ZORI ratio over 320
 * NJ/NY towns puts it on Zillow's level. Shared by the pipeline, which
 * rescales, and the formatter, which must recognise the rescaled cap.
 */
export const ACS_TO_ZORI = 0.673;

/** ACS reports any median rent over $3,500 as 3501; this is that, rescaled. */
export const RENT_CAP = Math.round(3501 / ACS_TO_ZORI);

export const FACTOR_FORMAT: Record<string, (v: number) => string> = {
  school_quality: (v) => `${v.toFixed(0)}%`,
  amenity_count: (v) => v.toFixed(0),
  park_hectares: (v) => `${v.toFixed(0)} ha`,
  jewish_community: (v) => `${v.toFixed(0)}%`,
  commute_minutes: (v) => `${v.toFixed(0)} min`,
  // Grouped, so a $1M town reads "$1,000k" rather than "$1000k" -- with the
  // default $1.5M ceiling a good share of towns land in four figures here.
  median_home_price: (v) => `$${grouped.format(Math.round(v / 1000))}k`,
  effective_tax_rate: (v) => `${v.toFixed(2)}%`,
  hospital_stars: (v) => (v === 0 ? 'none' : `${v.toFixed(0)}★`),
  household_income: (v) => `$${(v / 1000).toFixed(0)}k`,
  // The Census cap: 3501 means "over $3,500", not a measured $3,501.
  // RENT_CAP is a floor, not a measurement. ponytail: matched by equality --
  // a Zillow value is only ever this exact integer by coincidence; carry a
  // per-town source flag if that ever matters.
  median_rent: (v) => `$${grouped.format(v)}${v === RENT_CAP ? '+' : ''}`,
  population: (v) => grouped.format(v),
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
  hospital_stars: { suffix: '★', step: 1, scale: 1 },
  household_income: { suffix: 'K', step: 10, scale: 1000 },
};

export const formatFactor = (key: string, v: number | null): string =>
  v === null ? '—' : (FACTOR_FORMAT[key] ?? ((n: number) => String(n)))(v);

/** Domain types for town scoring. */

/** A missing measurement. Distinct from 0 -- it is never scored as one. */
export type Measure = number | null;

/**
 * How a raw factor value maps onto "better".
 *
 * `target` carries its own target, so a target-mode factor without one cannot
 * be constructed. In the Python original this was a runtime ValueError.
 */
interface FactorBase {
  weight: number;
  /** Full name, for settings and prose. */
  label: string;
  /** Table-header form. Falls back to `label`. Kept short to avoid a wide table. */
  short?: string;
  /**
   * One sentence on what the factor measures and why it is in the ranking,
   * shown in the Glossary. Describes the factor, not the scoring, so it cannot
   * drift from `composite()` the way a mechanics claim could.
   */
  description?: string;
  source: string;
  /**
   * ISO date (YYYY-MM-DD) the source was last checked against `towns.csv`
   * ground truth via `/verify-source`. Held here next to `source` so the claim
   * is explicit, not inferred from the prose. Absent means not (yet) verified.
   */
  verified?: string;
}

export type FactorSpec =
  | (FactorBase & {
      mode: 'higher_better';
      /**
       * Hard cutoff: towns below this are excluded before scoring. Undefined
       * means no cutoff, which is the default -- a seeded one would silently
       * change everyone's results.
       *
       * Only `higher_better` carries it. A floor is meaningless on a commute
       * (you want a ceiling) and on a price target (you want a range), and both
       * of those already have their own limit in `SearchConfig`; a second
       * competing filter on the same value is how towns disappear twice over.
       */
      min?: number;
    })
  | (FactorBase & { mode: 'lower_better' })
  | (FactorBase & { mode: 'target'; target: number });

export type FactorKey = string;
export type Factors = Record<FactorKey, FactorSpec>;

export interface Town {
  /**
   * Census GEOID -- the only safe identity key. NJ has six distinct townships
   * named "Washington"; keying by name would merge them.
   */
  geoid: string;
  town: string;
  state: 'NJ' | 'NY';
  /** Orientation only, never scored. Null where no source supplies it. */
  county: string | null;
  /** Centroid, when a TIGERweb match was found. Null hides the town from the map. */
  lat: number | null;
  lon: number | null;
  /** Raw factor values, keyed to match `Factors`. Absent or null means unknown. */
  values: Record<FactorKey, Measure>;
  /** Where `values.median_home_price` came from; absent when there is none. */
  price_source?: 'zhvi' | 'curated' | 'acs';
  notes?: string;
}

export interface ScoredTown extends Town {
  score: number | null;
  /** Share of total factor weight actually measured for this town, 0-1. */
  coverage: number;
  /** False when coverage is too thin to treat the score as meaningful. */
  ranked: boolean;
  /** Per-factor normalized 0-10 values, for the results table. */
  normalized: Record<FactorKey, Measure>;
}

/** How you would actually travel to Manhattan. */
export type CommuteMode = 'train' | 'bus' | 'car';

export const COMMUTE_MODES: readonly CommuteMode[] = ['train', 'bus', 'car'];

/** The per-mode value key each mode is stored under on a town. */
export const COMMUTE_KEY: Record<CommuteMode, string> = {
  train: 'commute_train',
  bus: 'commute_bus',
  car: 'commute_car',
};

export interface SearchConfig {
  maxCommuteMinutes: number;
  minPopulation: number;
  maxHomePrice: number;
  minCoverage: number;
  /** Modes you would consider. The commute factor scores the best of them. */
  commuteModes: CommuteMode[];
  /**
   * Towns excluded outright, by Census GEOID. Keyed by GEOID, never name -- NJ
   * has six distinct townships called "Washington" and excluding by name would
   * drop all six.
   */
  excludedGeoids: string[];
  /**
   * Counties excluded outright, keyed `STATE|County` (e.g. `NY|Essex County`).
   * The state prefix is required: Essex, Warren, and Washington are county names
   * in both NJ and NY, so a bare name would exclude the wrong state's towns too.
   */
  excludedCounties: string[];
}

/** The `STATE|County` key an excluded county is stored under. */
export const countyKey = (state: string, county: string): string => `${state}|${county}`;

/**
 * How the user has arranged the results view.
 *
 * Held here rather than in `Results` because switching tabs unmounts that
 * component and takes its local state with it -- collapse the weights panel,
 * visit Settings, come back, and it was open again. Stored alongside the rest
 * of the config, so it also survives a reload.
 *
 * `page` is included so paging survives a tab switch too. A stale page is
 * harmless: `Results` clamps it against the current row count on read.
 */
export interface UiState {
  /** Whether the factor weights panel is expanded. */
  weightsOpen: boolean;
  /** Whether towns below the coverage floor are listed. */
  showUnranked: boolean;
  rowsPerPage: number;
  page: number;
  sortKey: string;
  sortDesc: boolean;
  /** Town or county search text. */
  query: string;
  /** Whether hovering a results row opens that town's marker on the map. */
  hoverSyncMap: boolean;
}

/**
 * A config as it arrives to be merged over the defaults: `search` and `ui` may
 * be partial -- a share link carries only the fields the sender changed --
 * while `factors` holds whole specs for the factors it mentions.
 */
export interface StoredConfig {
  search?: Partial<SearchConfig>;
  factors?: Factors;
  ui?: Partial<UiState>;
  profiles?: Partial<Profiles>;
}

/**
 * One named setup. The price limit travels with it because a renter's search
 * should not drop towns for what they would cost to buy. Absent means "keep
 * whatever limit is in force" -- profiles saved before it moved here.
 */
export interface Profile {
  weights: Record<FactorKey, number>;
  maxHomePrice?: number;
}

/**
 * Named profiles ("Rent", "Buy"). The active profile's settings are the live
 * ones in `factors` and `search` -- the source of truth; `saved[active]` is only
 * refreshed on a switch. Local only: never encoded into a share link.
 */
export interface Profiles {
  active: string;
  saved: Record<string, Profile>;
}

export interface AppConfig {
  search: SearchConfig;
  factors: Factors;
  ui: UiState;
  profiles: Profiles;
}

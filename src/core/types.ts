/** Domain types for town scoring. */

/** A missing measurement. Distinct from 0 -- it is never scored as one. */
export type Measure = number | null;

/**
 * How a raw factor value maps onto "better".
 *
 * `target` carries its own target, so a target-mode factor without one cannot
 * be constructed. In the Python original this was a runtime ValueError.
 */
export type FactorSpec =
  | { mode: 'higher_better' | 'lower_better'; weight: number; label: string; source: string }
  | { mode: 'target'; target: number; weight: number; label: string; source: string };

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
  /** Centroid, when a TIGERweb match was found. Null hides the town from the map. */
  lat: number | null;
  lon: number | null;
  /** Raw factor values, keyed to match `Factors`. Absent or null means unknown. */
  values: Record<FactorKey, Measure>;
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

export interface SearchConfig {
  maxCommuteMinutes: number;
  minPopulation: number;
  maxHomePrice: number;
  minCoverage: number;
}

export interface AppConfig {
  search: SearchConfig;
  factors: Factors;
}

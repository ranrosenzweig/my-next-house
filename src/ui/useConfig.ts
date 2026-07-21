import { useCallback, useEffect, useState } from 'react';

import { DEFAULT_CONFIG } from '../core/defaultConfig';
import type { AppConfig, CommuteMode } from '../core/types';
import { COMMUTE_MODES } from '../core/types';

const STORAGE_KEY = 'my-next-house/config/v1';

/**
 * Merge stored settings over the defaults rather than replacing them, so a
 * factor added in a later version still appears for someone with saved config.
 *
 * Exported so tests can run the real merge rather than a stand-in for it.
 */
export function hydrate(stored: string | null): AppConfig {
  if (!stored) return DEFAULT_CONFIG;
  try {
    const saved = JSON.parse(stored) as Partial<AppConfig>;
    const factors = { ...DEFAULT_CONFIG.factors };
    for (const [key, spec] of Object.entries(saved.factors ?? {})) {
      const base = factors[key];
      if (!base) continue; // drop factors that no longer exist
      factors[key] = { ...base, weight: spec.weight };
      if (base.mode === 'target' && spec.mode === 'target') {
        factors[key] = { ...base, weight: spec.weight, target: spec.target };
      }
      // A cutoff saved against a factor whose mode has since changed is dropped
      // rather than carried over -- a floor means nothing on a commute.
      if (base.mode === 'higher_better' && spec.mode === 'higher_better') {
        factors[key] = { ...base, weight: spec.weight, min: spec.min };
      }
    }
    const ui = { ...DEFAULT_CONFIG.ui, ...saved.ui };
    const search = { ...DEFAULT_CONFIG.search, ...saved.search };
    // Stored modes could be stale or empty; fall back rather than leave the
    // commute factor unscoreable.
    const modes = (search.commuteModes ?? []).filter((m) => COMMUTE_MODES.includes(m));
    search.commuteModes = modes.length > 0 ? modes : DEFAULT_CONFIG.search.commuteModes;
    // New array fields: guard against malformed storage, since both are fed to
    // Set() and .length in the filters.
    search.excludedGeoids = Array.isArray(search.excludedGeoids) ? search.excludedGeoids : [];
    search.excludedCounties = Array.isArray(search.excludedCounties) ? search.excludedCounties : [];
    return { search, factors, ui };
  } catch {
    return DEFAULT_CONFIG;
  }
}

/** The ui fields that change which rows the table lists, and in what order. */
const ROW_KEYS = ['query', 'showUnranked', 'rowsPerPage', 'sortKey', 'sortDesc'] as const;

/**
 * Whether a ui change should send the table back to page 1.
 *
 * A change to what is listed must, or a filter strands you on a page that no
 * longer exists. A change that does not touch the table -- the map limit, the
 * weights panel -- must not, or adjusting the map yanks you off the row you
 * were reading. Exported so the rule is tested directly rather than through the
 * hook.
 */
export function resetsPage(patch: Partial<AppConfig['ui']>): boolean {
  return Object.keys(patch).some((k) => (ROW_KEYS as readonly string[]).includes(k));
}

export function useConfig() {
  const [config, setConfig] = useState<AppConfig>(() =>
    hydrate(typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)),
  );

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  }, [config]);

  const setWeight = useCallback((key: string, weight: number) => {
    setConfig((c) => {
      const spec = c.factors[key];
      if (!spec) return c;
      return { ...c, factors: { ...c.factors, [key]: { ...spec, weight } } };
    });
  }, []);

  /** Undefined clears the cutoff, which is not the same as a cutoff of zero. */
  const setMin = useCallback((key: string, min: number | undefined) => {
    setConfig((c) => {
      const spec = c.factors[key];
      if (!spec || spec.mode !== 'higher_better') return c;
      return { ...c, factors: { ...c.factors, [key]: { ...spec, min } } };
    });
  }, []);

  const setTarget = useCallback((key: string, target: number) => {
    setConfig((c) => {
      const spec = c.factors[key];
      if (!spec || spec.mode !== 'target') return c;
      return { ...c, factors: { ...c.factors, [key]: { ...spec, target } } };
    });
  }, []);

  const setSearch = useCallback((patch: Partial<AppConfig['search']>) => {
    setConfig((c) => ({ ...c, search: { ...c.search, ...patch } }));
  }, []);

  const setUi = useCallback((patch: Partial<AppConfig['ui']>) => {
    setConfig((c) => ({
      ...c,
      ui: { ...c.ui, ...patch, ...(resetsPage(patch) ? { page: 1 } : {}) },
    }));
  }, []);

  const setCommuteModes = useCallback((commuteModes: CommuteMode[]) => {
    setConfig((c) => ({ ...c, search: { ...c.search, commuteModes } }));
  }, []);

  const reset = useCallback(() => setConfig(DEFAULT_CONFIG), []);

  return { config, setWeight, setMin, setTarget, setSearch, setUi, setCommuteModes, reset };
}

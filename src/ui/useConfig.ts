import { useCallback, useEffect, useState } from 'react';

import { DEFAULT_CONFIG } from '../core/defaultConfig';
import type { AppConfig } from '../core/types';

const STORAGE_KEY = 'my-next-house/config/v1';

/**
 * Merge stored settings over the defaults rather than replacing them, so a
 * factor added in a later version still appears for someone with saved config.
 */
function hydrate(stored: string | null): AppConfig {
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
    }
    return { search: { ...DEFAULT_CONFIG.search, ...saved.search }, factors };
  } catch {
    return DEFAULT_CONFIG;
  }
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

  const reset = useCallback(() => setConfig(DEFAULT_CONFIG), []);

  return { config, setWeight, setTarget, setSearch, reset };
}

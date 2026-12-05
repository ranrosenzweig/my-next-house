import { useCallback, useEffect, useMemo, useState } from 'react';

import { DEFAULT_CONFIG } from '../core/defaultConfig';
import { decodeConfig, encodeConfig } from '../core/shareUrl';
import type { AppConfig, CommuteMode, Factors, Profile, Profiles, StoredConfig } from '../core/types';
import { COMMUTE_MODES } from '../core/types';

export const STORAGE_KEY = 'my-next-house/config/v1';

/**
 * Merge stored settings over the defaults rather than replacing them, so a
 * factor added in a later version still appears for someone with saved config.
 *
 * Exported so tests can run the real merge rather than a stand-in for it.
 */
export function hydrate(stored: string | null): AppConfig {
  if (!stored) return DEFAULT_CONFIG;
  try {
    return hydratePartial(JSON.parse(stored) as StoredConfig);
  } catch {
    return DEFAULT_CONFIG;
  }
}

/**
 * Merge a partial config over the defaults. Shared by the localStorage and the
 * share-link paths, so a link and a stored config are hydrated identically.
 */
/**
 * A stored or shared number, or the default when it is anything else.
 *
 * Types are a compile-time claim about this data and nothing more: it arrives
 * as JSON from a URL someone else wrote, or from storage a previous version
 * may have poisoned. A string here does not throw where it is read -- it
 * throws later, at `spec.weight.toFixed(1)` in the middle of a render, which
 * unmounts the app.
 */
const finite = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

export function hydratePartial(saved: StoredConfig): AppConfig {
  {
    const factors = { ...DEFAULT_CONFIG.factors };
    for (const [key, spec] of Object.entries(saved.factors ?? {})) {
      const base = factors[key];
      if (!base) continue; // drop factors that no longer exist
      const weight = finite(spec?.weight, base.weight);
      factors[key] = { ...base, weight };
      if (base.mode === 'target' && spec.mode === 'target') {
        factors[key] = { ...base, weight, target: finite(spec.target, base.target) };
      }
      // A cutoff saved against a factor whose mode has since changed is dropped
      // rather than carried over -- a floor means nothing on a commute.
      if (base.mode === 'higher_better' && spec.mode === 'higher_better') {
        // undefined is meaningful here (no cutoff), so a bad value clears it
        // rather than falling back to some number the user never chose.
        const min = typeof spec.min === 'number' && Number.isFinite(spec.min) ? spec.min : undefined;
        factors[key] = { ...base, weight, min };
      }
    }
    const ui = { ...DEFAULT_CONFIG.ui, ...saved.ui };
    // `query` is the one ui field a string method is called on
    // (`query.trim()` in Results), so a stale or hand-edited value of the wrong
    // type throws mid-render. The rest are numbers used in arithmetic, which
    // degrade to NaN and an empty page rather than a crash.
    if (typeof ui.query !== 'string') ui.query = DEFAULT_CONFIG.ui.query;
    const search = { ...DEFAULT_CONFIG.search, ...saved.search };
    // Stored modes could be stale or empty; fall back rather than leave the
    // commute factor unscoreable. Array-checked, not just null-checked: a share
    // link controls this field, and hydratePartial runs outside any try/catch,
    // so a non-array here throws where React cannot mount and the page is blank.
    const stored = search.commuteModes;
    const modes = Array.isArray(stored) ? stored.filter((m) => COMMUTE_MODES.includes(m)) : [];
    search.commuteModes = modes.length > 0 ? modes : DEFAULT_CONFIG.search.commuteModes;
    // Both are fed to Set() and .length in the filters, and rendered directly
    // as chips in Settings. Array.isArray only vouches for the container: an
    // object *inside* the array reaches React as a child and throws "Objects
    // are not valid as a React child", so the elements are typed too.
    const strings = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    search.excludedGeoids = strings(search.excludedGeoids);
    search.excludedCounties = strings(search.excludedCounties);
    return { search, factors, ui, profiles: hydrateProfiles(saved.profiles) };
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Stored profiles, keeping only finite numbers; the active one always exists. */
function hydrateProfiles(p: unknown): Profiles {
  if (!isObject(p) || !isObject(p.saved)) return DEFAULT_CONFIG.profiles;
  const saved: Profiles['saved'] = {};
  for (const [name, entry] of Object.entries(p.saved)) {
    if (!isObject(entry)) continue;
    // Profiles saved before the price limit moved into them were a bare
    // weights map; read that as weights with no limit of their own.
    const raw = isObject(entry.weights) ? entry.weights : entry;
    const weights: Record<string, number> = {};
    for (const [key, w] of Object.entries(raw)) if (isFiniteNumber(w)) weights[key] = w;
    saved[name] = isFiniteNumber(entry.maxHomePrice)
      ? { weights, maxHomePrice: entry.maxHomePrice }
      : { weights };
  }
  const active = typeof p.active === 'string' && p.active.trim() ? p.active : 'Default';
  saved[active] ??= { weights: {} };
  return { active, saved };
}

/** What a profile captures from the live config. */
const snapshot = (c: AppConfig): Profile => ({
  weights: Object.fromEntries(Object.entries(c.factors).map(([k, spec]) => [k, spec.weight])),
  maxHomePrice: c.search.maxHomePrice,
});

/** A profile with no limit of its own leaves the current one in place. */
const load = (c: AppConfig, p: Profile): Pick<AppConfig, 'factors' | 'search'> => ({
  factors: applyWeights(c.factors, p.weights),
  search: { ...c.search, maxHomePrice: p.maxHomePrice ?? c.search.maxHomePrice },
});

/** A factor the profile predates takes its default weight, not zero. */
function applyWeights(factors: Factors, weights: Record<string, number>): Factors {
  const out: Factors = {};
  for (const [key, spec] of Object.entries(factors)) {
    out[key] = { ...spec, weight: weights[key] ?? DEFAULT_CONFIG.factors[key]?.weight ?? spec.weight };
  }
  return out;
}

/** Save the live weights and price limit under the active profile, then load `name`'s. */
export function switchProfile(c: AppConfig, name: string): AppConfig {
  const { active, saved } = c.profiles;
  const target = saved[name];
  if (name === active || !target) return c;
  return {
    ...c,
    ...load(c, target),
    profiles: { active: name, saved: { ...saved, [active]: snapshot(c) } },
  };
}

/** A new profile starts as a copy of the current weights and price limit. */
export function addProfile(c: AppConfig, rawName: string): AppConfig {
  const name = rawName.trim();
  if (!name || name in c.profiles.saved) return c;
  const current = snapshot(c);
  return {
    ...c,
    profiles: { active: name, saved: { ...c.profiles.saved, [c.profiles.active]: current, [name]: current } },
  };
}

/** Rename the active profile in place, keeping its position in the list. */
export function renameProfile(c: AppConfig, rawName: string): AppConfig {
  const name = rawName.trim();
  if (!name || name in c.profiles.saved) return c;
  const saved = Object.fromEntries(
    Object.entries(c.profiles.saved).map(([k, w]) => [k === c.profiles.active ? name : k, w]),
  );
  return { ...c, profiles: { active: name, saved } };
}

/** Delete the active profile and load the first remaining one; the last cannot go. */
export function deleteProfile(c: AppConfig): AppConfig {
  const { [c.profiles.active]: _gone, ...rest } = c.profiles.saved;
  const next = Object.keys(rest)[0];
  if (next === undefined) return c;
  return { ...c, ...load(c, rest[next]!), profiles: { active: next, saved: rest } };
}

/** The ui fields that change which rows the table lists, and in what order. */
const ROW_KEYS = ['query', 'showUnranked', 'rowsPerPage', 'sortKey', 'sortDesc'] as const;

/**
 * Whether a ui change should send the table back to page 1.
 *
 * A change to what is listed must, or a filter strands you on a page that no
 * longer exists. A change that does not touch the table -- the weights panel,
 * the page itself -- must not, or it yanks you off the row you were reading.
 * Exported so the rule is tested directly rather than through the hook.
 */
export function resetsPage(patch: Partial<AppConfig['ui']>): boolean {
  return Object.keys(patch).some((k) => (ROW_KEYS as readonly string[]).includes(k));
}

const SHARE_PARAM = 's';

/**
 * Reading or writing `localStorage` can *throw* rather than return null, where
 * storage is blocked: Safari with "Block All Cookies", enterprise policy, a
 * partitioned third-party frame. Unguarded, that throw lands in the `useState`
 * initializer below and the visitor gets an error screen with no way out --
 * the reload it offers re-enters the same failure. Losing persistence is the
 * right degradation; losing the app is not.
 */
function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeStored(config: AppConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* the search still works this session, it just will not be remembered */
  }
}

/**
 * A first visit on a phone starts at 10 rows rather than 50.
 *
 * The table is what a re-rank costs: measured on a mid-range phone, one weight
 * change takes 145ms at 50 rows and 44ms at 10, the same 1,850 towns scored
 * either way. The work is the browser laying out and painting 50 rows x 14
 * columns, so the only lever that moves it is rendering fewer of them.
 *
 * It is a starting point, not a cap -- the "Show" control still offers 50 and
 * 100, and a stored config or a share link wins over it, so nobody's choice is
 * overridden. Keyed on the pointer, like the touch sizing in the stylesheet.
 */
const PHONE_ROWS = 10;

function initialRowsPerPage(): number {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return coarse ? PHONE_ROWS : DEFAULT_CONFIG.ui.rowsPerPage;
}

/**
 * A first visit on a narrow screen starts with the weights panel closed.
 *
 * Stacked below 640px, the open panel is three screens tall and the ranking it
 * explains sits below all of it. Its summary line ("Default · 9 of 10 weighted")
 * still shows what shapes the ranking. Keyed on width, not pointer: it is the
 * stacked layout, not the finger, that makes it tall. Like the row count, a
 * stored config or a share link wins.
 */
function initialWeightsOpen(): boolean {
  return !(window.matchMedia?.('(max-width: 640px)').matches ?? false);
}

/**
 * The initial config: a share link in the URL wins over stored config.
 *
 * The share path is caught the same way `hydrate` catches the stored one. This
 * runs in a `useState` initializer, so anything thrown here escapes render and
 * the page is blank rather than merely mis-configured -- and unlike storage,
 * the URL is written by whoever sent the link. A hostile or truncated `?s=`
 * falls back to stored config instead of taking the app down.
 */
export function initialConfig(): AppConfig {
  if (typeof window === 'undefined') return DEFAULT_CONFIG;
  try {
    const shared = decodeConfig(new URLSearchParams(window.location.search).get(SHARE_PARAM));
    // Profiles are local and never in a link, so keep the stored ones rather
    // than let opening someone's link wipe them on the next save.
    if (shared) return { ...hydratePartial(shared), profiles: hydrate(readStored()).profiles };
  } catch {
    /* fall through to stored config */
  }
  const stored = readStored();
  if (stored) return hydrate(stored);
  return {
    ...DEFAULT_CONFIG,
    ui: { ...DEFAULT_CONFIG.ui, rowsPerPage: initialRowsPerPage(), weightsOpen: initialWeightsOpen() },
  };
}

export function useConfig() {
  const [config, setConfig] = useState<AppConfig>(initialConfig);

  useEffect(() => {
    writeStored(config);
  }, [config]);

  // Keep the URL a shareable snapshot of the search. Only the scoring config
  // affects the link, so browsing (sort, page, rows shown) never rewrites it;
  // replaceState, not push, so dragging a slider does not fill the history.
  //
  // Debounced: a slider drag fires an input event per frame, and replaceState
  // alone was ~2.6ms of a ~13ms move. Browsers also rate-limit it (Safari
  // throws past 100 calls in a short window), which a drag reaches in seconds.
  // 100ms collapses a drag into one write and is shorter than a hand can move
  // from the slider to the share button.
  useEffect(() => {
    const timer = setTimeout(() => {
      const encoded = encodeConfig(config);
      const url = new URL(window.location.href);
      if (encoded) url.searchParams.set(SHARE_PARAM, encoded);
      else url.searchParams.delete(SHARE_PARAM);
      window.history.replaceState(null, '', url);
    }, 100);
    return () => clearTimeout(timer);
  }, [config.search, config.factors]);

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

  // Restores default weights and limits but keeps the named profiles: a reset
  // is not a reason to lose "Rent" and "Buy".
  const reset = useCallback(() => setConfig((c) => ({ ...DEFAULT_CONFIG, profiles: c.profiles })), []);

  const profileActions = useMemo(
    () => ({
      onSwitch: (name: string) => setConfig((c) => switchProfile(c, name)),
      onAdd: (name: string) => setConfig((c) => addProfile(c, name)),
      onRename: (name: string) => setConfig((c) => renameProfile(c, name)),
      onDelete: () => setConfig(deleteProfile),
    }),
    [],
  );

  return {
    config, setWeight, setMin, setTarget, setSearch, setUi, setCommuteModes, reset, profileActions,
  };
}

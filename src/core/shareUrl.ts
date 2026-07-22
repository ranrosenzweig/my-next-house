/**
 * Encode a search into a URL, so a tuned config can be sent as a link.
 *
 * Only the scoring config travels -- search limits, factor weights, cutoffs,
 * targets, commute modes, and the town/county exclusions. The `ui` slice (page,
 * sort, rows shown, panel state) is how *you* are browsing, not the search
 * itself, so it stays local; leaving it out also keeps the link short and stops
 * a slider drag from rewriting it.
 *
 * Encoded as a diff against the defaults, so a link carries only what the sender
 * changed. A factor added in a later version is absent from an old link and
 * takes its default -- the same forward-compatibility `hydrate` gives stored
 * config.
 */
import { DEFAULT_CONFIG } from './defaultConfig';
import type { AppConfig, Factors, SearchConfig, StoredConfig } from './types';

/** Compact per-factor diff: w(eight), m(in cutoff), t(arget). */
interface FactorDiff {
  w?: number;
  m?: number;
  t?: number;
}
interface Payload {
  s?: Partial<SearchConfig>;
  f?: Record<string, FactorDiff>;
}

const sameArray = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Search fields that differ from the defaults. */
function searchDiff(search: SearchConfig): Partial<SearchConfig> {
  const def = DEFAULT_CONFIG.search;
  const out: Partial<SearchConfig> = {};
  for (const key of Object.keys(def) as (keyof SearchConfig)[]) {
    const v = search[key];
    const d = def[key];
    const changed = Array.isArray(v) && Array.isArray(d) ? !sameArray(v, d) : v !== d;
    if (changed) (out as Record<string, unknown>)[key] = v;
  }
  return out;
}

/** Per-factor diff, keyed by factor; omits factors left at their defaults. */
function factorsDiff(factors: AppConfig['factors']): Record<string, FactorDiff> {
  const out: Record<string, FactorDiff> = {};
  for (const [key, spec] of Object.entries(factors)) {
    const def = DEFAULT_CONFIG.factors[key];
    if (!def) continue; // a factor not in defaults cannot be diffed against them
    const d: FactorDiff = {};
    if (spec.weight !== def.weight) d.w = spec.weight;
    if (spec.mode === 'higher_better' && def.mode === 'higher_better' && spec.min !== def.min) {
      d.m = spec.min;
    }
    if (spec.mode === 'target' && def.mode === 'target' && spec.target !== def.target) {
      d.t = spec.target;
    }
    if (Object.keys(d).length > 0) out[key] = d;
  }
  return out;
}

const toBase64Url = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const fromBase64Url = (s: string) => {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

/**
 * Encode a config to a URL-safe string, or '' when it is all defaults -- an
 * empty result means "no share param", so a default search has a clean URL.
 */
export function encodeConfig(config: AppConfig): string {
  const payload: Payload = {};
  const s = searchDiff(config.search);
  const f = factorsDiff(config.factors);
  if (Object.keys(s).length > 0) payload.s = s;
  if (Object.keys(f).length > 0) payload.f = f;
  if (payload.s === undefined && payload.f === undefined) return '';
  return toBase64Url(JSON.stringify(payload));
}

/**
 * Decode a share string into a partial config to merge over the defaults, or
 * null if it is empty or malformed -- the caller then falls back to stored or
 * default config rather than throwing.
 *
 * The factor `mode` is not encoded (a user cannot change it); it is restored
 * from the default so the merge in `hydratePartial` reads a well-formed spec.
 */
export function decodeConfig(encoded: string | null | undefined): StoredConfig | null {
  if (!encoded) return null;
  try {
    const payload = JSON.parse(fromBase64Url(encoded)) as Payload;
    const out: StoredConfig = {};
    if (payload.s && typeof payload.s === 'object') out.search = payload.s;
    if (payload.f && typeof payload.f === 'object') {
      const factors: Factors = {};
      for (const [key, d] of Object.entries(payload.f)) {
        const def = DEFAULT_CONFIG.factors[key];
        if (!def) continue; // an unknown factor key is ignored, not guessed at
        if (def.mode === 'target') {
          factors[key] = {
            ...def,
            weight: d.w ?? def.weight,
            target: d.t ?? def.target,
          };
        } else if (def.mode === 'higher_better') {
          factors[key] = { ...def, weight: d.w ?? def.weight, min: d.m };
        } else {
          factors[key] = { ...def, weight: d.w ?? def.weight };
        }
      }
      out.factors = factors;
    }
    return out.search || out.factors ? out : null;
  } catch {
    return null;
  }
}

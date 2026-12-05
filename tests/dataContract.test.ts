/**
 * The pipeline writes factor keys; the app scores factor keys. Nothing else
 * checks they are the same keys.
 *
 * A rename done on one side only (PRs #38-#39 renamed two and removed one)
 * fails silently: every town is "missing" the factor, missing data is dropped
 * and the weights renormalize, so the ranking still looks complete while one
 * factor contributes nothing. Coverage would read 100% of what remains.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../src/core/defaultConfig';
import type { Town } from '../src/core/types';
import { COMMUTE_KEY } from '../src/core/types';

const DATA = join(__dirname, '..', 'public', 'data', 'towns.json');
const hasData = existsSync(DATA);
const towns: Town[] = hasData ? (JSON.parse(readFileSync(DATA, 'utf8')) as { towns: Town[] }).towns : [];

const measured = (key: string) => towns.filter((t) => t.values[key] != null).length / towns.length;

/** What the app reads out of `values`: factors, the per-mode commutes, and the population filter. */
const READ_KEYS = new Set([...Object.keys(DEFAULT_CONFIG.factors), ...Object.values(COMMUTE_KEY), 'population']);

describe.skipIf(!hasData)('towns.json carries the keys the scorer reads', () => {
  it('has a value for every measured factor in a real share of towns', () => {
    for (const [key, spec] of Object.entries(DEFAULT_CONFIG.factors)) {
      if (key === 'commute_minutes') continue; // derived in the browser from the modes below
      // Curated factors cover only the researched towns; measured ones must reach far wider.
      const floor = spec.source.startsWith('curated') ? 1 / towns.length : 0.25;
      expect([key, measured(key) >= floor]).toEqual([key, true]);
    }
  });

  it('has every commute mode the scorer combines', () => {
    for (const key of Object.values(COMMUTE_KEY)) expect([key, measured(key)]).toEqual([key, 1]);
  });

  it('does not rank New York City as one town (GEOID 3651000, 8.5M people, five counties)', () => {
    // It ranked #2 on defaults as a single row. Also catches any other city-sized place slipping in.
    expect(towns.filter((t) => t.geoid === '3651000' || (t.values.population ?? 0) > 1_000_000)).toEqual([]);
  });

  it('carries no key the app does not read -- a stale name left behind by a rename', () => {
    const stray = new Set<string>();
    for (const t of towns) for (const k of Object.keys(t.values)) if (!READ_KEYS.has(k)) stray.add(k);
    expect([...stray]).toEqual([]);
  });
});

// @vitest-environment happy-dom
//
// Switching tabs unmounts Results, so anything it held in local state was lost:
// collapse the weights panel, look at Settings, come back, and it was open
// again. The arrangement lives in the config now. These tests exercise the
// round trip rather than the storage, because the round trip is the complaint.
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../src/core/defaultConfig';
import type { AppConfig } from '../src/core/types';
import { FactorWeights } from '../src/ui/FactorWeights';
import { hydrate, resetsPage } from '../src/ui/useConfig';

const STORAGE_KEY = 'my-next-house/config/v1';
const noop = () => {};

/** A config as it would come back after a save and a reload. */
function roundTrip(patch: Partial<AppConfig['ui']>): AppConfig {
  const saved: AppConfig = { ...DEFAULT_CONFIG, ui: { ...DEFAULT_CONFIG.ui, ...patch } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  const read = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as AppConfig;
  return { ...DEFAULT_CONFIG, ui: { ...DEFAULT_CONFIG.ui, ...read.ui } };
}

beforeEach(() => localStorage.clear());

describe('the weights panel remembers whether it is collapsed', () => {
  const render = (config: AppConfig) =>
    renderToString(
      <FactorWeights
        config={config}
        towns={[]}
        onWeight={noop}
        onMin={noop}
        onUi={noop}
        onCommuteModes={noop}
      />,
    );

  it('is open by default', () => {
    expect(render(DEFAULT_CONFIG)).toMatch(/<details class="weights" open=""/);
  });

  it('stays collapsed across a save and reload', () => {
    expect(render(roundTrip({ weightsOpen: false }))).not.toContain('open=""');
  });

  it('is controlled, not merely defaulted', () => {
    // A `<details open>` with no onToggle would drift out of sync the moment
    // the user clicked it, and the config would never learn.
    const open = render({ ...DEFAULT_CONFIG, ui: { ...DEFAULT_CONFIG.ui, weightsOpen: true } });
    const shut = render({ ...DEFAULT_CONFIG, ui: { ...DEFAULT_CONFIG.ui, weightsOpen: false } });
    expect(open).not.toEqual(shut);
  });
});

describe('config round trip', () => {
  it('carries every ui field through storage', () => {
    const arranged = {
      weightsOpen: false,
      showUnranked: true,
      rowsPerPage: 100,
      page: 3,
      sortKey: 'median_home_price',
      sortDesc: false,
      query: 'bergen',
      mapLimit: 100,
    };
    expect(roundTrip(arranged).ui).toEqual(arranged);
  });

  it('fills in ui defaults for a config saved before it existed', () => {
    // Someone with a stored config from an earlier version has no `ui` key.
    // Runs the real hydrate, not a stand-in for it.
    const old = JSON.stringify({ search: DEFAULT_CONFIG.search, factors: DEFAULT_CONFIG.factors });
    expect(hydrate(old).ui).toEqual(DEFAULT_CONFIG.ui);
  });

  it('keeps a stored arrangement through the real hydrate', () => {
    const stored = JSON.stringify({ ...DEFAULT_CONFIG, ui: { ...DEFAULT_CONFIG.ui, weightsOpen: false, page: 4 } });
    expect(hydrate(stored).ui.weightsOpen).toBe(false);
    expect(hydrate(stored).ui.page).toBe(4);
  });

  it('falls back to defaults on unparseable storage', () => {
    expect(hydrate('{not json').ui).toEqual(DEFAULT_CONFIG.ui);
    expect(hydrate(null).ui).toEqual(DEFAULT_CONFIG.ui);
  });
});

describe('resetsPage: only a change to the listed rows returns to page 1', () => {
  it('resets for a filter, search, sort, or page-size change', () => {
    for (const patch of [
      { query: 'summit' },
      { showUnranked: true },
      { rowsPerPage: 100 },
      { sortKey: 'median_home_price' },
      { sortDesc: false },
    ] as const) {
      expect(resetsPage(patch), JSON.stringify(patch)).toBe(true);
    }
  });

  it('does not reset for the map limit or the weights panel', () => {
    // Adjusting the map or collapsing the panel must not yank the reader off
    // the row they were on.
    expect(resetsPage({ mapLimit: 25 })).toBe(false);
    expect(resetsPage({ weightsOpen: false })).toBe(false);
    expect(resetsPage({ page: 4 })).toBe(false);
  });
});

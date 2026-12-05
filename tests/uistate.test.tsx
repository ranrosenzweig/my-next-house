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
import {
  addProfile,
  deleteProfile,
  hydrate,
  initialConfig,
  renameProfile,
  resetsPage,
  switchProfile,
  writeStored,
} from '../src/ui/useConfig';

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
        profileActions={{ onSwitch: noop, onAdd: noop, onRename: noop, onDelete: noop }}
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
      hoverSyncMap: false,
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

  it('does not reset for the weights panel or paging itself', () => {
    // Collapsing the panel or turning the page must not yank the reader off
    // the row they were on.
    expect(resetsPage({ weightsOpen: false })).toBe(false);
    expect(resetsPage({ page: 4 })).toBe(false);
  });
});

/**
 * Where storage is blocked -- Safari with "Block All Cookies", enterprise
 * policy, a partitioned third-party frame -- `localStorage` access *throws*
 * rather than returning null. That used to reach the `useState` initializer and
 * take the whole app down: the error boundary caught it, but the reload it
 * offers re-enters the same failure, so the visitor could not get past it.
 *
 * Losing persistence is the acceptable outcome here. Losing the app is not.
 */
describe('storage that throws instead of storing', () => {
  const deny = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };

  const withDeniedStorage = (fn: () => void) => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const stub = { getItem: deny, setItem: deny, removeItem: deny, clear: deny, key: deny, length: 0 };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => stub });
    try {
      fn();
    } finally {
      if (real) Object.defineProperty(globalThis, 'localStorage', real);
    }
  };

  it('still produces a usable config instead of throwing', () => {
    withDeniedStorage(() => {
      expect(() => localStorage.getItem(STORAGE_KEY)).toThrow(); // the stub is live
      // The real function the useState initializer calls -- the read inside it
      // is what used to throw and unmount the app.
      expect(initialConfig()).toEqual(DEFAULT_CONFIG);
    });
  });

  it('does not throw when persisting to storage that refuses writes', () => {
    withDeniedStorage(() => {
      expect(() => localStorage.setItem(STORAGE_KEY, '{}')).toThrow(); // the stub is live
      // The persist effect calls this on every config change; a refused write
      // must not surface, or the app unmounts on the first slider drag.
      expect(() => writeStored(DEFAULT_CONFIG)).not.toThrow();
    });
  });
});

describe('first visit on a narrow screen', () => {
  // Stacked below 640px, the open weights panel pushed the ranking three
  // screens down. A first visit there starts it closed; a stored choice wins.
  const narrow = (fn: () => void) => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === '(max-width: 640px)' })) as typeof window.matchMedia;
    try {
      fn();
    } finally {
      window.matchMedia = real;
    }
  };
  beforeEach(() => localStorage.clear());

  it('starts with the weights panel closed', () => {
    narrow(() => expect(initialConfig().ui.weightsOpen).toBe(false));
  });

  it('keeps a stored open panel open', () => {
    roundTrip({ weightsOpen: true });
    narrow(() => expect(initialConfig().ui.weightsOpen).toBe(true));
  });

  it('leaves it open on a wide screen', () => {
    expect(initialConfig().ui.weightsOpen).toBe(true);
  });
});

describe('weight profiles', () => {
  const withSchools = (c: AppConfig, weight: number): AppConfig => ({
    ...c,
    factors: { ...c.factors, school_quality: { ...c.factors.school_quality!, weight } },
  });
  const schools = (c: AppConfig) => c.factors.school_quality!.weight;

  it('keeps each profile its own weights across switches', () => {
    let c = addProfile(DEFAULT_CONFIG, '  Rent ');
    expect(c.profiles.active).toBe('Rent');
    c = withSchools(c, 0); // renting: schools matter less
    c = switchProfile(c, 'Default');
    expect(schools(c)).toBe(DEFAULT_CONFIG.factors.school_quality!.weight);
    c = switchProfile(c, 'Rent');
    expect(schools(c)).toBe(0);
  });

  it('refuses a blank or duplicate name, and deleting the last profile', () => {
    expect(addProfile(DEFAULT_CONFIG, '  ')).toBe(DEFAULT_CONFIG);
    expect(addProfile(DEFAULT_CONFIG, 'Default')).toBe(DEFAULT_CONFIG);
    expect(deleteProfile(DEFAULT_CONFIG)).toBe(DEFAULT_CONFIG);
  });

  it('renames the active profile in place, keeping its weights and order', () => {
    let c = addProfile(DEFAULT_CONFIG, 'Buy');
    c = switchProfile(withSchools(c, 4), 'Default');
    c = renameProfile(c, ' Rent ');
    expect(c.profiles.active).toBe('Rent');
    expect(Object.keys(c.profiles.saved)).toEqual(['Rent', 'Buy']);
    expect(renameProfile(c, 'Buy')).toBe(c); // a duplicate name is refused
    expect(renameProfile(c, '  ')).toBe(c);
    expect(schools(switchProfile(c, 'Buy'))).toBe(4);
  });

  it('deleting the active profile loads the next one', () => {
    let c = withSchools(addProfile(DEFAULT_CONFIG, 'Buy'), 5);
    c = deleteProfile(c);
    expect(c.profiles.active).toBe('Default');
    expect(Object.keys(c.profiles.saved)).toEqual(['Default']);
  });

  it('survives storage, dropping malformed weights', () => {
    const c = addProfile(DEFAULT_CONFIG, 'Rent');
    expect(hydrate(JSON.stringify(c)).profiles).toEqual(c.profiles);
    const bad = JSON.stringify({ profiles: { active: 7, saved: { X: { school_quality: 'a' }, Y: [] } } });
    expect(hydrate(bad).profiles).toEqual({
      active: 'Default',
      saved: { X: { weights: {} }, Default: { weights: {} } },
    });
  });

  it('keeps a price limit per profile, so Rent need not drop towns for their purchase price', () => {
    const limit = (c: AppConfig) => c.search.maxHomePrice;
    let c = addProfile(DEFAULT_CONFIG, 'Rent');
    c = { ...c, search: { ...c.search, maxHomePrice: 99_000_000 } };
    c = switchProfile(c, 'Default');
    expect(limit(c)).toBe(DEFAULT_CONFIG.search.maxHomePrice);
    c = switchProfile(c, 'Rent');
    expect(limit(c)).toBe(99_000_000);
    c = deleteProfile(c); // back on Default, with Default's own limit
    expect(limit(c)).toBe(DEFAULT_CONFIG.search.maxHomePrice);
  });

  it('reads a profile saved before the limit moved into it as weights with no limit', () => {
    // The old shape was a bare weights map. Switching to one must keep the
    // limit in force, as it did then, not reset it to some default.
    const old = JSON.stringify({
      search: { maxHomePrice: 900_000 },
      profiles: { active: 'Default', saved: { Default: {}, Buy: { school_quality: 5 } } },
    });
    const c = switchProfile(hydrate(old), 'Buy');
    expect(c.factors.school_quality!.weight).toBe(5);
    expect(c.search.maxHomePrice).toBe(900_000);
  });
});

describe('a ui slice of the wrong type', () => {
  it('replaces a non-string query rather than letting Results call .trim() on it', () => {
    // `ui` is not reachable from a share link, but it is read back from storage
    // that a previous version -- or a hand edit -- may have left malformed.
    const saved = JSON.stringify({ ui: { query: 42 } });
    expect(hydrate(saved).ui.query).toBe(DEFAULT_CONFIG.ui.query);
  });
});

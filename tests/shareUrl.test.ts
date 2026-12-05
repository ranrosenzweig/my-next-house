import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../src/core/defaultConfig';
import { decodeConfig, encodeConfig } from '../src/core/shareUrl';
import type { AppConfig, FactorSpec } from '../src/core/types';
import { hydrate, hydratePartial } from '../src/ui/useConfig';

/** Apply a share string the way the app does: decode, then merge over defaults. */
const applyLink = (encoded: string): AppConfig => hydratePartial(decodeConfig(encoded)!);

/** A config with a spread of non-default scoring changes. */
function tuned(): AppConfig {
  return {
    ...DEFAULT_CONFIG,
    search: {
      ...DEFAULT_CONFIG.search,
      maxCommuteMinutes: 50,
      commuteModes: ['train', 'car'],
      excludedCounties: ['NJ|Ocean County'],
    },
    factors: {
      ...DEFAULT_CONFIG.factors,
      school_quality: { ...DEFAULT_CONFIG.factors.school_quality!, weight: 5, min: 60 } as FactorSpec,
      median_home_price: { ...DEFAULT_CONFIG.factors.median_home_price!, target: 750_000 } as FactorSpec,
      jewish_community: { ...DEFAULT_CONFIG.factors.jewish_community!, weight: 0 } as FactorSpec,
    },
  };
}

describe('share URL round trip', () => {
  it('restores the scoring config a link carries', () => {
    const restored = applyLink(encodeConfig(tuned()));
    expect(restored.search).toEqual(tuned().search);
    expect(restored.factors).toEqual(tuned().factors);
  });

  it('leaves the default config with an empty string, so the URL stays clean', () => {
    expect(encodeConfig(DEFAULT_CONFIG)).toBe('');
    expect(decodeConfig('')).toBeNull();
  });

  it('does not carry the ui slice -- browsing is local, not shared', () => {
    const browsing = {
      ...DEFAULT_CONFIG,
      ui: { ...DEFAULT_CONFIG.ui, page: 4, sortKey: 'median_home_price', rowsPerPage: 100 },
    };
    // Only ui changed, so there is nothing to share.
    expect(encodeConfig(browsing)).toBe('');
  });

  it('encodes only what changed, so a small tweak makes a short link', () => {
    const oneChange = {
      ...DEFAULT_CONFIG,
      factors: {
        ...DEFAULT_CONFIG.factors,
        school_quality: { ...DEFAULT_CONFIG.factors.school_quality!, weight: 4 } as FactorSpec,
      },
    };
    const payload = JSON.parse(
      Buffer.from(
        encodeConfig(oneChange).replace(/-/g, '+').replace(/_/g, '/'),
        'base64',
      ).toString(),
    );
    expect(payload).toEqual({ f: { school_quality: { w: 4 } } });
  });

  it('carries a cutoff of zero, which is distinct from no cutoff', () => {
    const withZero = {
      ...DEFAULT_CONFIG,
      factors: {
        ...DEFAULT_CONFIG.factors,
        school_quality: { ...DEFAULT_CONFIG.factors.school_quality!, min: 0 } as FactorSpec,
      },
    };
    const restored = applyLink(encodeConfig(withZero));
    const spec = restored.factors.school_quality!;
    expect(spec.mode === 'higher_better' && spec.min).toBe(0);
  });

  it('fills defaults for a factor a newer version added but the link omits', () => {
    // A link made before some factor existed cannot mention it; the merge must
    // still produce that factor at its default rather than dropping it.
    const restored = applyLink(encodeConfig(tuned()));
    expect(restored.factors.hospital_stars).toEqual(DEFAULT_CONFIG.factors.hospital_stars);
    expect(restored.ui).toEqual(DEFAULT_CONFIG.ui);
  });

  it('returns null on malformed input rather than throwing', () => {
    // 'e30' is base64 for "{}", a valid-but-empty payload -> null too.
    for (const bad of ['not-base64!!', 'AAAA', '@@@@', 'e30']) {
      expect(decodeConfig(bad)).toBeNull();
    }
  });

  it('ignores an unknown factor key rather than inventing a factor', () => {
    const encoded = Buffer.from(JSON.stringify({ f: { ghost: { w: 9 } } }))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const decoded = decodeConfig(encoded);
    expect(decoded?.factors && Object.keys(decoded.factors)).toEqual([]);
  });
});

/**
 * A share link is written by whoever sent it, and `initialConfig` hydrates it
 * from a `useState` initializer -- so anything thrown here escapes render and
 * the visitor gets a blank page, not a mis-configured one.
 *
 * `commuteModes` shipped as a live instance of this: it was `.filter()`ed
 * straight off the payload, so `{"s":{"commuteModes":"nope"}}` in a link threw
 * `TypeError: ... .filter is not a function` and took the app down.
 */
describe('hostile share link', () => {
  const link = (payload: unknown) =>
    Buffer.from(JSON.stringify(payload))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

  const hydrateLink = (payload: unknown) => {
    const decoded = decodeConfig(link(payload));
    return decoded ? hydratePartial(decoded) : DEFAULT_CONFIG;
  };

  it('survives wrong-typed fields where an array is expected', () => {
    const config = hydrateLink({
      s: { commuteModes: 'nope', excludedGeoids: 'no', excludedCounties: 42 },
    });
    expect(config.search.commuteModes).toEqual(DEFAULT_CONFIG.search.commuteModes);
    expect(config.search.excludedGeoids).toEqual([]);
    expect(config.search.excludedCounties).toEqual([]);
  });

  it('coerces wrong-typed numbers instead of carrying them into a render', () => {
    // A string weight does not throw here -- it throws two components later at
    // spec.weight.toFixed(1), which is why the previous version of this test
    // passed while the app went blank. Assert the value, not the absence of a
    // throw.
    const config = hydrateLink({
      f: {
        school_quality: { w: '9', m: {} },
        median_home_price: { w: [1], t: 'cheap' },
      },
    });
    const school = config.factors.school_quality!;
    const price = config.factors.median_home_price!;
    expect(typeof school.weight).toBe('number');
    expect(typeof price.weight).toBe('number');
    expect(school.mode === 'higher_better' && school.min).toBeUndefined();
    expect(price.mode === 'target' && typeof price.target).toBe('number');
  });

  it('drops non-string members of the exclusion arrays', () => {
    // Array.isArray vouches for the container only; an object inside reaches
    // React as a child and throws "Objects are not valid as a React child".
    const config = hydrateLink({
      s: { excludedGeoids: [{}, '3400112345', 7], excludedCounties: [null, 'NJ|Essex County'] },
    });
    expect(config.search.excludedGeoids).toEqual(['3400112345']);
    expect(config.search.excludedCounties).toEqual(['NJ|Essex County']);
  });

  it('heals a config already poisoned in storage, not just a fresh link', () => {
    // Anyone who opened a hostile link before this fix has the bad value saved,
    // and it reloads on a clean URL. The merge must repair it or they stay
    // broken forever.
    const poisoned = JSON.stringify({
      factors: { school_quality: { weight: '9', mode: 'higher_better' } },
    });
    expect(typeof hydrate(poisoned).factors.school_quality!.weight).toBe('number');
  });

  it('never throws, whatever the payload shape', () => {
    const payloads: unknown[] = [
      { s: null },
      { s: 'string' },
      { s: [1, 2, 3] },
      { f: 'string' },
      { f: [1, 2, 3] },
      { f: { school_quality: null } },
      { f: { school_quality: 'string' } },
      { f: { school_quality: { w: 'heavy' } } },
      { f: { school_quality: { w: Number.NaN } } },
      [1, 2, 3],
      'bare string',
      42,
    ];
    for (const payload of payloads) {
      expect(() => hydrateLink(payload), JSON.stringify(payload) ?? 'undefined').not.toThrow();
    }
  });

  it('does not pollute Object.prototype through a __proto__ factor key', () => {
    // The `if (!def) continue` guard lets `__proto__` past, because
    // DEFAULT_CONFIG.factors.__proto__ is Object.prototype and truthy. The
    // assignment then retargets a local object's prototype rather than adding a
    // key -- contained, but only by accident, so pin it.
    const raw = '{"f":{"__proto__":{"w":9},"pwned":{"w":9}},"s":{"__proto__":{"x":9}}}';
    const encoded = Buffer.from(raw)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const decoded = decodeConfig(encoded);
    if (decoded) hydratePartial(decoded);

    const probe = {} as Record<string, unknown>;
    expect(probe.w).toBeUndefined();
    expect(probe.x).toBeUndefined();
    expect(probe.pwned).toBeUndefined();
  });
});

/**
 * PRs #38-#39 renamed `recreation_count` -> `park_hectares` and
 * `healthcare_index` -> `hospital_stars`, and removed `insured_rate`. Configs
 * saved and links sent before that still carry the old keys. They must be
 * dropped -- not resurrected as a factor every town is missing, and not carried
 * as a cutoff the filters would enforce against a value no town has.
 */
describe('factor keys from before a rename', () => {
  const OLD = ['recreation_count', 'healthcare_index', 'insured_rate'];
  const legacy = {
    factors: {
      recreation_count: { mode: 'higher_better', weight: 9, min: 5 },
      healthcare_index: { mode: 'higher_better', weight: 7, min: 3 },
      insured_rate: { mode: 'higher_better', weight: 4, min: 95 },
      school_quality: { mode: 'higher_better', weight: 5 },
    },
  };
  const b64url = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const check = (config: AppConfig) => {
    for (const key of OLD) expect(config.factors[key]).toBeUndefined();
    expect(Object.keys(config.factors).sort()).toEqual(Object.keys(DEFAULT_CONFIG.factors).sort());
    // The successors start at their defaults: the old weight measured something else.
    expect(config.factors.park_hectares).toEqual(DEFAULT_CONFIG.factors.park_hectares);
    expect(config.factors.hospital_stars).toEqual(DEFAULT_CONFIG.factors.hospital_stars);
    // The rest of the saved config survives the stale keys around it.
    expect(config.factors.school_quality!.weight).toBe(5);
  };

  it('drops them from stored config, keeping the rest', () => {
    check(hydrate(JSON.stringify(legacy)));
  });

  it('drops them from an old share link, keeping the rest', () => {
    const link = b64url({ f: { recreation_count: { w: 9, m: 5 }, healthcare_index: { w: 7 }, insured_rate: { m: 95 }, school_quality: { w: 5 } } });
    check(applyLink(link));
  });

  it('never encodes one into a new link', () => {
    const config = hydrate(JSON.stringify(legacy));
    const decoded = JSON.parse(Buffer.from(encodeConfig(config), 'base64url').toString()) as { f?: object };
    for (const key of OLD) expect(Object.keys(decoded.f ?? {})).not.toContain(key);
  });
});

import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../src/core/defaultConfig';
import { decodeConfig, encodeConfig } from '../src/core/shareUrl';
import type { AppConfig, FactorSpec } from '../src/core/types';
import { hydratePartial } from '../src/ui/useConfig';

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
    expect(restored.factors.healthcare_index).toEqual(DEFAULT_CONFIG.factors.healthcare_index);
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

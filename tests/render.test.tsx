// @vitest-environment happy-dom
//
// Leaflet reads `window` at import time, so TownMap -- and therefore Results --
// cannot be imported in a bare Node environment. Effects never run under
// renderToString, so no map is actually constructed here; the DOM only needs to
// exist for the import to succeed.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../src/core/defaultConfig';
import { rankTowns } from '../src/core/score';
import type { Town } from '../src/core/types';
import { FactorWeights } from '../src/ui/FactorWeights';
import { Results } from '../src/ui/Results';
import { Settings } from '../src/ui/Settings';

/**
 * Renders against the real pipeline output, not a fixture. That file is
 * generated and gitignored, so on a fresh clone these skip with a clear reason
 * instead of failing for a missing artifact.
 */
const DATA = join(__dirname, '..', 'public', 'data', 'towns.json');
const hasData = existsSync(DATA);

const ranked = hasData
  ? rankTowns((JSON.parse(readFileSync(DATA, 'utf8')) as { towns: Town[] }).towns, DEFAULT_CONFIG)
  : [];

const describeWithData = hasData
  ? describe
  : describe.skip; // run `npm run pipeline` first

describeWithData('Results', () => {
  const html = renderToString(
    <Results towns={ranked} config={DEFAULT_CONFIG} onWeight={() => {}} />,
  );

  it('renders the curated towns that have enough data to rank', () => {
    for (const town of ['Tenafly', 'Livingston', 'Ridgewood', 'Summit']) {
      expect(html).toContain(town);
    }
  });

  it('renders score meters with a width proportional to the score', () => {
    expect(html).toMatch(/class="meter-fill" style="width:\s*[\d.]+%/);
  });

  it('formats factor values with units rather than raw numbers', () => {
    expect(html).toContain('min'); // commute
    expect(html).toContain('$');   // price / income
    expect(html).toContain('%');   // jewish community / insured
  });

  it('labels coverage with a glyph and a number, never color alone', () => {
    expect(html).toMatch(/coverage (full|partial)/);
    expect(html).toMatch(/[●◐]/);
  });

  it('hides low-coverage towns by default', () => {
    // ~1,850 towns exist, but only the 11 curated ones clear the coverage floor;
    // the rest know only income and insured rate. +1 row for the header.
    const rows = (html.match(/<tr[ >]/g) ?? []).length;
    expect(rows).toBe(ranked.filter((t) => t.ranked).length + 1);
    expect(rows).toBeLessThan(60);
  });
});

describe('FactorWeights', () => {
  const html = renderToString(
    <FactorWeights config={DEFAULT_CONFIG} onWeight={() => {}} />,
  );

  it('renders a weight slider for every factor', () => {
    const sliders = (html.match(/type="range"/g) ?? []).length;
    expect(sliders).toBe(Object.keys(DEFAULT_CONFIG.factors).length);
  });

  it('shows each factor its data source, so curated vs measured is visible', () => {
    expect(html).toContain('no API exists');
    expect(html).toContain('measured');
  });

  it('is collapsible', () => {
    expect(html).toContain('<details');
    expect(html).toContain('<summary');
  });
});

describe('Settings', () => {
  const html = renderToString(
    <Settings
      config={DEFAULT_CONFIG}
      onTarget={() => {}}
      onSearch={() => {}}
      onReset={() => {}}
    />,
  );

  it('exposes the home-price target, since it drives the target-mode ranking', () => {
    expect(html).toContain('target-median_home_price');
  });

  it('shows money in thousands, not raw dollars', () => {
    // $1,000,000 target and $1,500,000 cap must render as 1000 and 1500.
    expect(html).toContain('value="1000"');
    expect(html).toContain('value="1500"');
    expect(html).not.toContain('value="1000000"');
    expect(html).toContain('K USD');
  });

  it('no longer carries the weight sliders — they live on the results page', () => {
    expect(html).not.toContain('type="range"');
  });
});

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
import { applyCommuteModes, rankTowns } from '../src/core/score';
import type { Town } from '../src/core/types';
import { FactorWeights } from '../src/ui/FactorWeights';
import { Results } from '../src/ui/Results';
import { Settings } from '../src/ui/Settings';
import { TownMap } from '../src/ui/TownMap';

/**
 * Renders against the real pipeline output, not a fixture. That file is
 * generated and gitignored, so on a fresh clone these skip with a clear reason
 * instead of failing for a missing artifact.
 */
const DATA = join(__dirname, '..', 'public', 'data', 'towns.json');
const hasData = existsSync(DATA);

const ranked = hasData
  ? rankTowns(
      applyCommuteModes(
        (JSON.parse(readFileSync(DATA, 'utf8')) as { towns: Town[] }).towns,
        DEFAULT_CONFIG.search.commuteModes,
      ),
      DEFAULT_CONFIG,
    )
  : [];

const describeWithData = hasData
  ? describe
  : describe.skip; // run `npm run pipeline` first

const noop = () => {};

describeWithData('Results', () => {
  const html = renderToString(
    <Results towns={ranked} config={DEFAULT_CONFIG} onWeight={noop} onCommuteModes={noop} />,
  );

  it('renders the highest-scoring towns first', () => {
    for (const town of ranked.filter((t) => t.ranked).slice(0, 5)) {
      expect(html).toContain(town.town);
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
    expect(html).toMatch(/[●◐]/); // filled / half circle
  });

  it('draws a strength bar from the normalized score, not the raw value', () => {
    // Raw values share no units; the bar must read the 0-10 normalized figure.
    expect(html).toMatch(/class="factor-bar-fill" style="width:\s*[\d.]+%/);
  });

  it('marks column headers as sortable and shows the active sort direction', () => {
    expect(html).toContain('aria-sort="descending"'); // score, by default
    expect((html.match(/aria-sort="none"/g) ?? []).length).toBeGreaterThan(3);
  });

  it('surfaces curated research notes on the towns that have them', () => {
    // The seeded towns no longer land on page 1, so render just those.
    const seeded = ranked.filter((t) => t.values.jewish_community !== null);
    const seededHtml = renderToString(
      <Results towns={seeded} config={DEFAULT_CONFIG} onWeight={noop} onCommuteModes={noop} />,
    );
    expect(seededHtml).toContain('note-pop');
    expect(seededHtml).toContain('Cooperman Barnabas'); // Livingston's note
  });

  it('shows the county for orientation', () => {
    expect(html).toContain('county-cell');
    expect(html).toContain('Essex');
  });

  it('offers 10, 50, and 100 rows per page', () => {
    expect(html).toContain('aria-label="Results per page"');
    for (const n of [10, 50, 100]) expect(html).toContain(`value="${n}"`);
  });

  it('reports the visible range against the total', () => {
    expect(html).toMatch(/1–\d+ of \d+/); // en dash
  });

  it('never renders more rows than the page size', () => {
    const rows = (html.match(/<tr[ >]/g) ?? []).length - 1; // minus header
    expect(rows).toBeLessThanOrEqual(50); // default page size
  });

  it('says how many towns are hidden rather than silently omitting them', () => {
    // Glen Rock and hundreds like it sit below the floor; the count must be shown.
    expect(html).toContain('hidden-note');
    expect(html).toMatch(/towns? (is|are) hidden — thinner data than the \d+% coverage floor/);
  });

  it('gives every column an explicit width so the table need not scroll', () => {
    expect(html).toContain('<colgroup>');
    const cols = (html.match(/<col /g) ?? []).length;
    // rank, town, county, score + one per factor + coverage
    expect(cols).toBe(Object.keys(DEFAULT_CONFIG.factors).length + 5);
  });
});

describeWithData('FactorWeights', () => {
  const html = renderToString(
    <FactorWeights config={DEFAULT_CONFIG} towns={ranked} onWeight={noop} onCommuteModes={noop} />,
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

  it('offers a toggle for each commute mode, with the selected ones pressed', () => {
    for (const label of ['Train', 'Bus', 'Car']) expect(html).toContain(label);
    expect(html).toContain('aria-pressed="true"');  // train, by default
    expect(html).toContain('aria-pressed="false"'); // bus and car
  });

  it('states each mode’s provenance rather than implying equal confidence', () => {
    expect(html).toContain('NJ Transit only'); // bus has no NY feed
    expect(html).toContain('estimated from distance'); // car is not routed
  });

  it('says how much of the candidate set each factor actually covers', () => {
    const total = ranked.length.toLocaleString();
    // Insured rate is measured everywhere; the count must equal the whole set.
    expect(html).toContain(`measured for ${total} of ${total} towns`);
  });

  it('flags a weighted factor measured for almost none of the candidates', () => {
    // jewish_community carries weight 3 -- joint-highest -- on ~11 of 312 towns.
    const seeded = ranked.filter((t) => t.values.jewish_community !== null).length;
    expect(seeded / ranked.length).toBeLessThan(0.25);
    expect(html).toContain(
      `measured for only ${seeded.toLocaleString()} of ${ranked.length.toLocaleString()} towns`,
    );
    expect(html).toContain('factor-measured thin');
  });

  it('warns in words, not colour alone', () => {
    // The class is reinforcement; strip it and the sentence must still warn.
    expect(html.replace(/factor-measured thin/g, '')).toContain('measured for only');
  });

  it('does not flag a thin factor that carries no weight', () => {
    const zeroed = {
      ...DEFAULT_CONFIG,
      factors: {
        ...DEFAULT_CONFIG.factors,
        jewish_community: { ...DEFAULT_CONFIG.factors.jewish_community!, weight: 0 },
        healthcare_index: { ...DEFAULT_CONFIG.factors.healthcare_index!, weight: 0 },
      },
    };
    const off = renderToString(
      <FactorWeights config={zeroed} towns={ranked} onWeight={noop} onCommuteModes={noop} />,
    );
    expect(off).not.toContain('factor-measured thin');
    expect(off).toContain('measured for'); // the count is still stated
  });
});

describeWithData('TownMap legend', () => {
  // Effects never run under renderToString, so no Leaflet map is built here --
  // but the legend is plain markup and renders, which is what regressed.
  const html = renderToString(<TownMap towns={ranked} />);

  it('brackets the colour ramp with its endpoints, in order', () => {
    const label = html.indexOf('legend-label');
    const zero = html.indexOf('>0<');
    const scale = html.indexOf('legend-scale');
    const ten = html.indexOf('>10<');
    expect(label).toBeGreaterThan(-1);
    // 0 must precede the ramp and 10 must follow it, or the scale reads wrong.
    expect(zero).toBeGreaterThan(label);
    expect(scale).toBeGreaterThan(zero);
    expect(ten).toBeGreaterThan(scale);
  });

  it('renders one swatch per ramp step', () => {
    const swatches = (html.match(/background:\s*#[0-9a-f]{6}/gi) ?? []).length;
    expect(swatches).toBe(5);
  });

  it('says how many towns are actually plotted', () => {
    expect(html).toMatch(/\d+ of \d+ shown/);
  });
});

describe('Settings', () => {
  const html = renderToString(
    <Settings config={DEFAULT_CONFIG} onTarget={noop} onSearch={noop} onReset={noop} />,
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

  it('no longer carries the weight sliders', () => {
    expect(html).not.toContain('type="range"');
  });
});

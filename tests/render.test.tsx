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

import { COMMUTE_SOURCE, DEFAULT_CONFIG } from '../src/core/defaultConfig';
import { applyCommuteModes, explainExclusions, rankTowns } from '../src/core/score';
import { decodeConfig } from '../src/core/shareUrl';
import type { Town } from '../src/core/types';
import { hydratePartial } from '../src/ui/useConfig';
import { App } from '../src/ui/App';
import { Glossary } from '../src/ui/Glossary';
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

const allTowns = hasData
  ? applyCommuteModes(
      (JSON.parse(readFileSync(DATA, 'utf8')) as { towns: Town[] }).towns,
      DEFAULT_CONFIG.search.commuteModes,
    )
  : [];

const ranked = hasData ? rankTowns(allTowns, DEFAULT_CONFIG) : [];
const exclusions = hasData ? explainExclusions(allTowns, DEFAULT_CONFIG) : null;

// The ACS fallback prices ~97% of towns, so the default first page may hold
// no priceless town at all. Strip the price from three of the top towns to
// keep the "no price" flag exercised.
const stripped = new Set(ranked.filter((t) => t.ranked).slice(0, 3).map((t) => t.geoid));
const townsWithGaps = allTowns.map((t) =>
  stripped.has(t.geoid) ? { ...t, values: { ...t.values, median_home_price: null } } : t,
);

// Every weighted factor covers most default candidates, so thin one out -- kept
// only on the 11 researched towns -- to keep the thin-factor warnings exercised.
const thinned = allTowns.map((t) =>
  t.notes ? t : { ...t, values: { ...t.values, amenity_count: null } },
);
const thinRanked = hasData ? rankTowns(thinned, DEFAULT_CONFIG) : [];

const describeWithData = hasData
  ? describe
  : describe.skip; // run `npm run pipeline` first

const noop = () => {};

describeWithData('Results', () => {
  const html = renderToString(
    <Results
      towns={ranked}
      config={DEFAULT_CONFIG}
      exclusions={exclusions}
      totalTowns={allTowns.length}
      onUi={noop}
      onOpenSettings={noop}
    />,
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
    expect(html).toContain('%');   // schools / tax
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
    const seeded = ranked.filter((t) => t.notes);
    const seededHtml = renderToString(
      <Results
        towns={seeded}
        config={DEFAULT_CONFIG}
        exclusions={exclusions}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    expect(seededHtml).toContain('note-pop');
    expect(seededHtml).toContain('Cooperman Barnabas'); // Livingston's note
  });

  it('puts research notes in a focusable control, not a hover-only span', () => {
    const seeded = ranked.filter((t) => t.notes);
    const seededHtml = renderToString(
      <Results
        towns={seeded}
        config={DEFAULT_CONFIG}
        exclusions={exclusions}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    // A <span class="has-note"> cannot be reached by keyboard or touch.
    expect(seededHtml).toMatch(/<button[^>]*class="has-note"/);
    expect(seededHtml).not.toMatch(/<span[^>]*class="has-note"/);
  });

  it('makes column sorting reachable by keyboard', () => {
    // Sorting hung off a click handler on the <th>, so it was mouse-only.
    expect(html).toMatch(/<button[^>]*class="sort-button"/);
  });

  it('makes each town a toggle for its score breakdown', () => {
    // Collapsed on first render, but announced as expandable and wired to the
    // row it controls, so a screen reader knows it opens something.
    expect(html).toMatch(/<button[^>]*class="town-toggle"[^>]*aria-expanded="false"/);
    expect(html).toMatch(/aria-controls="why-\d+"/);
  });

  it('disables the breakdown toggle on an unscored town', () => {
    // Nothing to explain when there is no score, so the control is inert. No
    // real town is unscored -- every one has at least income and schools --
    // so this uses a synthetic town to reach the branch.
    const unscored = {
      geoid: '9999999999', town: 'Nowhere', state: 'NJ' as const, county: null,
      lat: null, lon: null, values: {},
      score: null, coverage: 0, ranked: false, normalized: {},
    };
    const withUnranked = { ...DEFAULT_CONFIG, ui: { ...DEFAULT_CONFIG.ui, showUnranked: true } };
    const withGap = renderToString(
      <Results
        towns={[unscored]}
        config={withUnranked}
        exclusions={exclusions}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    expect(withGap).toMatch(/<button[^>]*class="town-toggle"[^>]*disabled/);
  });

  it('shows the county for orientation', () => {
    expect(html).toContain('county-cell');
    expect(html).toContain('Essex');
  });

  it('offers 10, 25, 50, and 100 for how many to show', () => {
    // Starts with the visible "Show" (WCAG 2.5.3), so speech input can find it.
    expect(html).toContain('aria-label="Show how many towns on the map and per table page"');
    for (const n of [10, 25, 50, 100]) expect(html).toContain(`value="${n}"`);
  });

  it('reports the visible range against the total', () => {
    expect(html).toMatch(/1–\d+ of \d+/); // en dash
  });

  it('never renders more rows than the page size', () => {
    const rows = (html.match(/<tr[ >]/g) ?? []).length - 1; // minus header
    expect(rows).toBeLessThanOrEqual(50); // default page size
  });

  it('says how many towns the search filters removed, not just the survivors', () => {
    // 1,538 of 1,850 vanish before scoring; the masthead still says 1,850.
    expect(html).toContain('filter-note');
    expect(html).toContain(
      `${exclusions!.total.toLocaleString()}</strong> of ${allTowns.length.toLocaleString()} towns are excluded`,
    );
  });

  it('names the setting behind each exclusion and offers a way to it', () => {
    expect(html).toMatch(/max commute|min population|max home price/);
    expect(html).toContain('Adjust filters');
  });

  it('keeps the exclusion sentence unfragmented by the server renderer', () => {
    // Adjacent JSX expressions get split with <!-- --> mid-clause; this note is
    // built as one template literal so the prose survives intact.
    const note = html.match(/<p class="filter-note">.*?<\/p>/s)?.[0] ?? '';
    expect(note).not.toContain('<!-- -->');
    expect(note).toContain('filters. Relaxing one alone');
  });

  it('accounts for every excluded town, so the parts sum to the whole', () => {
    // Sole-cause counts plus the multi-filter remainder must equal the total,
    // or the breakdown quietly loses towns.
    const sole = Object.values(exclusions!.soleCause).reduce((a, b) => a + b, 0);
    const stated = html.match(/The other ([\d,]+) fail more than one/);
    const multiple = Number((stated?.[1] ?? '0').replace(/,/g, ''));
    expect(sole + multiple).toBe(exclusions!.total);
  });

  it('reconciles the exclusion total against the towns actually shown', () => {
    expect(exclusions!.total + ranked.length).toBe(allTowns.length);
  });

  it('names a factor cutoff by its factor, not by an opaque key', () => {
    const withMin = {
      ...DEFAULT_CONFIG,
      factors: {
        ...DEFAULT_CONFIG.factors,
        school_quality: { ...DEFAULT_CONFIG.factors.school_quality!, min: 50 },
      },
    };
    const cut = renderToString(
      <Results
        towns={rankTowns(allTowns, withMin)}
        config={withMin}
        exclusions={explainExclusions(allTowns, withMin)}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    expect(cut).toContain('(min schools)');
    expect(cut).not.toContain('factor:school_quality');
  });

  it('says a score is a rank within the current set, not an absolute rating', () => {
    // Percentile rank is relative to the peer set, so tightening a filter moves
    // every score. Presenting "8.53" bare reads as a property of the town.
    expect(html).toContain('score-note');
    expect(html).toContain(`ranked against the ${ranked.length.toLocaleString()} that match`);
    expect(html).toContain('not an absolute rating');
  });

  it('explains the coverage line and the flags in visible text, not only in titles', () => {
    // A `title` never shows on a touch screen or to a keyboard user.
    const note = html.match(/<p class="score-note">.*?<\/p>/s)?.[0] ?? '';
    expect(note).toContain('how much of your weighting was measured');
    expect(note).toContain('is not excluded by those filters');
  });

  it('keeps the score caveat unfragmented by the server renderer', () => {
    const note = html.match(/<p class="score-note">.*?<\/p>/s)?.[0] ?? '';
    expect(note).not.toContain('<!-- -->');
  });

  it('does not call the score an absolute mark to a screen reader', () => {
    expect(html).toContain('ranked against the matching towns');
    expect(html).not.toContain('out of 10');
  });

  it('says how many towns are hidden rather than silently omitting them', () => {
    // Rendered against a coverage floor high enough that some towns fall below
    // it, so the branch is exercised no matter how complete the live data is --
    // a universally-present factor can otherwise lift the last town over a low
    // floor and leave nothing hidden.
    const strict = { ...DEFAULT_CONFIG, search: { ...DEFAULT_CONFIG.search, minCoverage: 0.99 } };
    const strictHtml = renderToString(
      <Results
        towns={rankTowns(allTowns, strict)}
        config={strict}
        exclusions={exclusions}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    expect(strictHtml).toContain('hidden-note');
    expect(strictHtml).toMatch(/towns? (is|are) hidden — thinner data than the \d+% coverage floor/);
  });

  it('gives every column an explicit width so the table need not scroll', () => {
    expect(html).toContain('<colgroup>');
    const cols = (html.match(/<col /g) ?? []).length;
    // rank, town, county, score (coverage rides under it) + one per factor
    expect(cols).toBe(Object.keys(DEFAULT_CONFIG.factors).length + 4);
  });

  it('flags exactly the shown towns ranked without a home price', () => {
    // The #1 town once ranked with no price at all, its gap visible only in a
    // last column a phone never scrolled to.
    const gapped = rankTowns(townsWithGaps, DEFAULT_CONFIG);
    const gappedHtml = renderToString(
      <Results
        towns={gapped}
        config={DEFAULT_CONFIG}
        exclusions={exclusions}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    const shown = gapped.filter((t) => t.ranked).slice(0, DEFAULT_CONFIG.ui.rowsPerPage);
    const missing = shown.filter((t) => !Number.isFinite(t.values.median_home_price ?? null));
    expect(missing.length).toBeGreaterThan(0);
    expect((gappedHtml.match(/class="flag"[^>]*>no price</g) ?? []).length).toBe(missing.length);
  });

  it('turns coverage amber only for a row whose gap it names', () => {
    // With a thin factor, "partial" was amber on ~95% of rows and stopped
    // reading as a warning. Amber is kept for a gap in a factor most towns
    // have, and a flag beside it names that gap.
    const thinHtml = renderToString(
      <Results
        towns={thinRanked}
        config={DEFAULT_CONFIG}
        exclusions={exclusions}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    const subs = thinHtml.match(/<div class="score-sub">.*?<\/div>/g) ?? [];
    expect(subs.length).toBeGreaterThan(0);
    for (const sub of subs) {
      expect(sub.includes(' warn"')).toBe(sub.includes('class="flag"'));
    }
    // And the quiet state exists: partial coverage with nothing worth flagging.
    expect(subs.some((sub) => sub.includes('coverage partial"'))).toBe(true);
  });

  it('does not flag a missing price that carries no weight', () => {
    const config = {
      ...DEFAULT_CONFIG,
      factors: {
        ...DEFAULT_CONFIG.factors,
        median_home_price: { ...DEFAULT_CONFIG.factors.median_home_price!, weight: 0 },
      },
    };
    const unweighted = renderToString(
      <Results
        towns={rankTowns(townsWithGaps, config)}
        config={config}
        exclusions={exclusions}
        totalTowns={allTowns.length}
        onUi={noop}
        onOpenSettings={noop}
      />,
    );
    expect(unweighted).not.toMatch(/class="flag"[^>]*>no price</);
  });
});

describeWithData('FactorWeights', () => {
  const thinHtml = renderToString(
    <FactorWeights
      config={DEFAULT_CONFIG}
      towns={thinRanked}
      onWeight={noop}
      onMin={noop}
      onUi={noop}
      onCommuteModes={noop}
      profileActions={{ onSwitch: noop, onAdd: noop, onRename: noop, onDelete: noop }}
    />,
  );
  const html = renderToString(
    <FactorWeights
      config={DEFAULT_CONFIG}
      towns={ranked}
      onWeight={noop}
      onMin={noop}
      onUi={noop}
      onCommuteModes={noop}
      profileActions={{ onSwitch: noop, onAdd: noop, onRename: noop, onDelete: noop }}
    />,
  );

  it('renders a weight slider for every factor', () => {
    const sliders = (html.match(/type="range"/g) ?? []).length;
    expect(sliders).toBe(Object.keys(DEFAULT_CONFIG.factors).length);
  });

  it('shows each factor its data source', () => {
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
    expect(html).toContain(`${total} of ${total} towns`);
  });

  it('flags a weighted factor measured for almost none of the candidates', () => {
    const seeded = thinRanked.filter((t) => t.values.amenity_count !== null).length;
    expect(seeded / thinRanked.length).toBeLessThan(0.25);
    expect(thinHtml).toContain(
      `only ${seeded.toLocaleString()} of ${thinRanked.length.toLocaleString()} towns`,
    );
    // The count alone leaves the consequence to be inferred.
    expect(thinHtml).toContain('too few to move the ranking');
    expect(thinHtml).toContain('factor-measured thin');
  });

  it('warns in words, not colour alone', () => {
    // The class is reinforcement; strip it and the sentence must still warn.
    expect(thinHtml.replace(/factor-measured thin/g, '')).toMatch(/only [\d,]+ of [\d,]+ towns/);
  });

  it('counts cutoffs in the summary, not just weights', () => {
    // A cutoff fires regardless of weight, so a factor at weight 0 with a
    // cutoff still deletes towns. Counting only weight called that "inactive"
    // and hid the strongest effect in this panel behind a collapsed triangle.
    const zeroWeightCutoff = {
      ...DEFAULT_CONFIG,
      factors: {
        ...DEFAULT_CONFIG.factors,
        school_quality: { ...DEFAULT_CONFIG.factors.school_quality!, weight: 0, min: 70 },
      },
    };
    const out = renderToString(
      <FactorWeights
        config={zeroWeightCutoff}
        towns={rankTowns(allTowns, zeroWeightCutoff)}
        onWeight={noop}
        onMin={noop}
        onUi={noop}
        onCommuteModes={noop}
        profileActions={{ onSwitch: noop, onAdd: noop, onRename: noop, onDelete: noop }}
      />,
    );
    expect(out).toContain('1 cutoff excluding towns');
    // And it really does exclude, at weight 0.
    expect(rankTowns(allTowns, zeroWeightCutoff).length).toBeLessThan(ranked.length);
  });

  it('says nothing about cutoffs when none are set', () => {
    expect(html).toContain(`of ${Object.keys(DEFAULT_CONFIG.factors).length} weighted`);
    expect(html).not.toContain('excluding towns');
    expect(html).not.toContain('active'); // the word conflated two mechanisms
  });

  it('keeps the summary unfragmented by the server renderer', () => {
    const summary = html.match(/<span class="summary-meta">.*?<\/span>/s)?.[0] ?? '';
    expect(summary).not.toContain('<!-- -->');
  });

  it('groups source and coverage as one line, with the name above', () => {
    // Structural rather than left to flex-wrap: the two-line shape is the
    // point, and no test here can evaluate CSS.
    const groups = (html.match(/class="provenance"/g) ?? []).length;
    expect(groups).toBe(Object.keys(DEFAULT_CONFIG.factors).length);
    expect(html).toMatch(/<div class="provenance"><span class="source">/);
    // The name -- its colour swatch followed by the label -- is a sibling of the
    // group, not inside it.
    expect(html).toMatch(
      /<span class="name"><span class="factor-swatch"[^>]*><\/span>[^<]*<\/span><div class="provenance">/,
    );
  });

  it('separates the two facts with a real node, not generated content', () => {
    // A CSS ::before is absent from copied text and unevenly announced, so the
    // line would read "(% proficient)311 of 312 towns" wherever CSS does not run.
    expect(html).toMatch(/<span class="sep" aria-hidden="true">·<\/span>/);
  });

  it('does not say "measured" twice in the same row', () => {
    // The source strings already carry the word; the merged line repeating it
    // read as though the second qualified the first.
    const row = html.match(/<div class="provenance">.*?<\/div>/s)?.[0] ?? '';
    expect(row).toContain('measured'); // from the source string
    expect(row).not.toContain('measured for');
  });

  it('offers a cutoff on higher-better factors only', () => {
    // A floor is meaningless on a commute (you want a ceiling) and on a price
    // target (you want a range); both already have their own limit in Settings.
    const higherBetter = Object.entries(DEFAULT_CONFIG.factors).filter(
      ([, s]) => s.mode === 'higher_better',
    );
    expect(higherBetter.length).toBeGreaterThan(0);
    for (const [key] of higherBetter) expect(html).toContain(`id="min-${key}"`);
    expect(html).not.toContain('id="min-commute_minutes"');
    expect(html).not.toContain('id="min-median_home_price"');
  });

  it('shows an unset cutoff as empty, not as zero', () => {
    // A cutoff of 0 is a real cutoff; blank is the absence of one.
    expect(html).toMatch(/id="min-school_quality"[^>]*placeholder="none"/);
    expect(html).not.toMatch(/id="min-school_quality"[^>]*value="0"/);
  });

  it('states that an unmeasured town survives a cutoff', () => {
    // Said once for all factors rather than repeated per row -- the cutoffs sit
    // inline beside the sliders and have no room for a per-factor hint.
    expect(html).toContain('towns with no figure for that factor are kept, not excluded');
  });

  it('puts the weight and its share on one line, not stacked', () => {
    // Two elements, not an expression followed by a <div>: the share is a gloss
    // on the number, and adjacent expressions would be split by <!-- --> here.
    const out = html.match(/<div class="weight-out">.*?<\/div>/s)?.[0] ?? '';
    expect(out).toMatch(/^<div class="weight-out"><span>[\d.]+<\/span><span class="share">/);
    expect(out).not.toContain('<!-- -->');
    expect(out).not.toContain('<div class="share">');
  });

  it('keeps every cutoff in one column by holding the empty cells open', () => {
    // Commute and price carry no cutoff; without a placeholder cell the grid
    // would pull their weight readouts into the cutoff column.
    const cells = (html.match(/class="cutoff( cutoff-empty)?"/g) ?? []).length;
    expect(cells).toBe(Object.keys(DEFAULT_CONFIG.factors).length);
    expect(html).toContain('class="cutoff cutoff-empty"');
    // `.cutoff.empty` collided with the `.empty` empty-state padding rule.
    expect(html).not.toContain('class="cutoff empty"');
  });

  it('does not flag a thin factor that carries no weight', () => {
    const zeroed = {
      ...DEFAULT_CONFIG,
      factors: {
        ...DEFAULT_CONFIG.factors,
        amenity_count: { ...DEFAULT_CONFIG.factors.amenity_count!, weight: 0 },
      },
    };
    const off = renderToString(
      <FactorWeights
        config={zeroed}
        towns={thinRanked}
        onWeight={noop}
        onMin={noop}
        onUi={noop}
        onCommuteModes={noop}
        profileActions={{ onSwitch: noop, onAdd: noop, onRename: noop, onDelete: noop }}
      />,
    );
    expect(off).not.toContain('factor-measured thin');
    expect(off).toMatch(/[\d,]+ of [\d,]+ towns/); // the count is still stated
  });
});

describeWithData('TownMap legend', () => {
  // Effects never run under renderToString, so no Leaflet map is built here --
  // but the legend is plain markup and renders, which is what regressed.
  // A limit past the town count plots them all, so the count reads "N of M".
  const html = renderToString(<TownMap towns={ranked} limit={9999} />);

  it('brackets the colour ramp with the lowest and highest score mapped, in order', () => {
    // The ramp spans the plotted scores, so the ends must be those scores: a
    // stretched scale labelled 0-10 would overstate every difference on it.
    const top = ranked.filter((t) => t.lat !== null && t.score !== null).slice(0, 50);
    const scores = top.map((t) => t.score!);
    const lo = Math.min(...scores).toFixed(2);
    const hi = Math.max(...scores).toFixed(2);
    expect(Number(hi)).toBeGreaterThan(Number(lo));
    const limited = renderToString(<TownMap towns={ranked} limit={50} />);
    const label = limited.indexOf('legend-label');
    const low = limited.indexOf(`>${lo}<`);
    const scale = limited.indexOf('legend-scale');
    const high = limited.indexOf(`>${hi}<`);
    expect(label).toBeGreaterThan(-1);
    // Low must precede the ramp and high must follow it, or the scale reads wrong.
    expect(low).toBeGreaterThan(label);
    expect(scale).toBeGreaterThan(low);
    expect(high).toBeGreaterThan(scale);
  });

  it('renders one swatch per ramp step', () => {
    const swatches = (html.match(/background:\s*#[0-9a-f]{6}/gi) ?? []).length;
    expect(swatches).toBe(5);
  });

  it('says how many towns are actually plotted', () => {
    // All plotted, so the count reads "N of M mapped", not a "Top N of M".
    expect(html).toMatch(/\d+ of \d+ mapped/);
  });

  it('says "Top N of M" when the map is limited below what it could plot', () => {
    const limited = renderToString(<TownMap towns={ranked} limit={50} />);
    const scored = ranked.filter((t) => t.lat !== null && t.score !== null).length;
    // Only meaningful if there are more scored towns than the cap.
    expect(scored).toBeGreaterThan(50);
    expect(limited).toContain(`Top 50 of ${scored.toLocaleString()} mapped — the rest are in the table`);
  });
});

describe('Settings', () => {
  const html = renderToString(
    <Settings config={DEFAULT_CONFIG} towns={allTowns} onTarget={noop} onSearch={noop} onUi={noop} onReset={noop} />,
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

describeWithData('Glossary', () => {
  const withCutoff = {
    ...DEFAULT_CONFIG,
    factors: {
      ...DEFAULT_CONFIG.factors,
      school_quality: { ...DEFAULT_CONFIG.factors.school_quality!, min: 50 },
    },
  };
  const scored = rankTowns(allTowns, withCutoff);
  const html = renderToString(<Glossary config={withCutoff} towns={scored} />);

  it('opens on the factor reference, with the method below it', () => {
    // The tab is called Glossary, so it must lead with the thing you look up.
    // Order is the whole reason the name is honest.
    expect(html.indexOf('The factors')).toBeLessThan(html.indexOf('How a score is calculated'));
  });

  it('documents every factor, none omitted', () => {
    const docs = (html.match(/class="factor-doc"/g) ?? []).length;
    expect(docs).toBe(Object.keys(DEFAULT_CONFIG.factors).length);
    for (const spec of Object.values(DEFAULT_CONFIG.factors)) expect(html).toContain(spec.label);
  });

  it('states each factor’s source verbatim, not a paraphrase', () => {
    for (const spec of Object.values(DEFAULT_CONFIG.factors)) expect(html).toContain(spec.source);
  });

  it('marks a verified source with the date it was last checked, shown on hover', () => {
    const verified = Object.values(DEFAULT_CONFIG.factors).filter((s) => s.verified);
    // Guards the badge itself: if none render, the assertion below is vacuous.
    expect(verified.length).toBeGreaterThan(0);
    for (const spec of verified) {
      expect(html).toContain(`Last verified against ground truth on ${spec.verified}`);
    }
    // The commute factor carries its verified date on the mode, not the factor.
    expect(html).toContain(`Last verified against ground truth on ${COMMUTE_SOURCE.train!.verified}`);
  });

  it('shows no verified badge for a source that has not been checked', () => {
    // Amenity counts were never checked against a researched column.
    expect(DEFAULT_CONFIG.factors.amenity_count!.verified).toBeUndefined();
  });

  it('derives the direction from the mode rather than hand-writing it', () => {
    expect(html).toContain('Higher is better.');
    expect(html).toContain('Lower is better.'); // commute
    // Target mode names its own target, in its own units.
    expect(html).toContain('Closest to $1,000k scores highest');
  });

  it('reports coverage against the same peer set the scorer used', () => {
    const n = scored.filter((t) => Number.isFinite(t.values.median_home_price ?? null)).length;
    expect(html).toContain(
      `${n.toLocaleString()} of ${scored.length.toLocaleString()} towns have a figure`,
    );
  });

  it('says what happens to a town missing a factor, where any are missing', () => {
    expect(html).toContain('dropped and the remaining weights rescaled');
  });

  it('shows a cutoff only where one is set', () => {
    expect(html).toContain('Towns below 50 % are excluded before scoring.');
    expect((html.match(/are excluded before scoring/g) ?? []).length).toBe(1);
  });

  it('lists every commute mode with its provenance, selected or not', () => {
    // Knowing bus is NJ-only matters whether or not it is currently scored.
    expect(html).toContain('estimated from distance, not routed');
    expect(html).toContain('NJ Transit only, no NY feed');
    expect(html).toContain('(not selected)'); // bus and car, by default
  });

  it('explains that a score is relative, with the live peer count', () => {
    expect(html).toContain(
      `a position within the ${scored.length.toLocaleString()} towns currently matching your filters`,
    );
    expect(html).toContain('not an absolute rating');
  });

  it('keeps its derived sentences unfragmented by the server renderer', () => {
    expect(html).not.toContain('<!-- -->');
  });
});

describe('App tabs', () => {
  // Effects never run under renderToString, so the fetch does not fire and the
  // app renders its loading state -- enough to see the tab bar.
  const html = renderToString(<App />);

  it('offers exactly three tabs, in order', () => {
    const labels = [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((m) => m[1]!.trim());
    expect(labels).toEqual(['Results', 'Glossary', 'Settings']);
  });

  it('opens on Results', () => {
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*>Results/);
    expect((html.match(/aria-selected="true"/g) ?? []).length).toBe(1);
  });
  it('wires each tab to its panel, with only the selected tab in the Tab order', () => {
    // The panel needs the data, so check the tab half here and the panel ids
    // against the source: role="tab" with no tabpanel left a screen reader
    // announcing tabs that controlled nothing.
    for (const id of ['results', 'glossary', 'settings']) {
      expect(html).toContain(`id="tab-${id}" aria-controls="panel-${id}"`);
    }
    expect((html.match(/role="tab"[^>]*tabindex="0"/g) ?? []).length).toBe(1);
    const src = readFileSync(join(__dirname, '..', 'src', 'ui', 'App.tsx'), 'utf8');
    expect((src.match(/role="tabpanel"/g) ?? []).length).toBe(3);
    for (const id of ['results', 'glossary', 'settings']) {
      expect(src).toContain(`id="panel-${id}"`);
      expect(src).toContain(`aria-labelledby="tab-${id}"`);
    }
  });
});

describeWithData('accessible names and descriptions', () => {
  const results = renderToString(
    <Results
      towns={ranked}
      config={DEFAULT_CONFIG}
      exclusions={exclusions}
      totalTowns={allTowns.length}
      onUi={noop}
      onOpenSettings={noop}
    />,
  );

  it('reads a research note to a screen reader, not just its label', () => {
    // aria-label replaces the button's content as its name, so the note inside
    // was never announced; it has to come back as the description.
    const m = results.match(/class="has-note"[^>]*aria-describedby="(note-\d+)"/);
    expect(m).not.toBeNull();
    expect(results).toContain(`role="tooltip" id="${m![1]}"`);
  });

  it('announces the result count as it changes', () => {
    expect(results).toContain('class="count" role="status"');
  });

  it('names each cutoff with its visible label and its unit', () => {
    const weights = renderToString(
      <FactorWeights
        config={DEFAULT_CONFIG}
        towns={ranked}
        onWeight={noop}
        onMin={noop}
        onUi={noop}
        onCommuteModes={noop}
        profileActions={{ onSwitch: noop, onAdd: noop, onRename: noop, onDelete: noop }}
      />,
    );
    expect(weights).toMatch(/aria-label="Exclude below, [^"]+"/);
    expect(weights).not.toMatch(/aria-label="[^"]+ minimum"/);
    const unit = weights.match(/aria-describedby="(min-[\w]+-unit)"/);
    expect(unit).not.toBeNull();
    expect(weights).toContain(`id="${unit![1]}"`);
  });

  it('ties every Settings number field to its unit', () => {
    const settings = renderToString(
      <Settings
        config={DEFAULT_CONFIG}
        towns={allTowns}
        onTarget={noop}
        onSearch={noop}
        onUi={noop}
        onReset={noop}
      />,
    );
    const fields = settings.match(/<input[^>]*type="number"[^>]*>/g) ?? [];
    expect(fields.length).toBeGreaterThan(0);
    for (const f of fields) {
      const ref = f.match(/aria-describedby="([^"]+)"/);
      expect(ref, f).not.toBeNull();
      expect(settings).toContain(`id="${ref![1]}"`);
    }
  });
});

/**
 * Every tab, rendered with a config hydrated from a hostile share link.
 *
 * The tests in `shareUrl.test.ts` assert that hydration does not throw, and
 * that was not enough: a string weight passes hydration intact and throws at
 * `spec.weight.toFixed(1)`, two components away, unmounting the app. A value
 * is only safe once something has rendered it, so this drives the real
 * components rather than inspecting the config.
 */
describeWithData('hostile share link, rendered', () => {
  const hostile: unknown[] = [
    { f: { school_quality: { w: '9' } } },
    { f: { school_quality: { w: {} } } },
    { f: { school_quality: { w: [1] } } },
    { f: { school_quality: { w: true } } },
    { f: { school_quality: { m: 'high' } } },
    { f: { median_home_price: { t: 'cheap' } } },
    { s: { excludedGeoids: [{}] } },
    { s: { excludedCounties: [{}] } },
    { s: { commuteModes: 'nope' } },
    { s: { maxHomePrice: {}, minPopulation: 'lots', minCoverage: [] } },
  ];

  for (const payload of hostile) {
    const label = JSON.stringify(payload);
    it(`renders all three tabs for ${label}`, () => {
      const encoded = Buffer.from(label)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      const decoded = decodeConfig(encoded);
      const config = decoded ? hydratePartial(decoded) : DEFAULT_CONFIG;
      const towns = rankTowns(applyCommuteModes(allTowns, config.search.commuteModes), config);

      expect(() =>
        renderToString(
          <Results
            towns={towns}
            config={config}
            exclusions={explainExclusions(allTowns, config)}
            totalTowns={allTowns.length}
            onUi={noop}
            onOpenSettings={noop}
          />,
        ),
      ).not.toThrow();
      expect(() => renderToString(<Glossary config={config} towns={towns} />)).not.toThrow();
      expect(() =>
        renderToString(
          <Settings
            config={config}
            towns={allTowns}
            onTarget={noop}
            onSearch={noop}
            onUi={noop}
            onReset={noop}
          />,
        ),
      ).not.toThrow();
    });
  }
});

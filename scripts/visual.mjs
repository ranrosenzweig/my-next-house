/**
 * Drive the real app in a real browser and assert what only a browser knows.
 *
 * This exists because a class collision shipped: the cutoff placeholder used
 * `.cutoff.empty`, `.empty` was already the empty-state rule carrying 40px of
 * padding, and two factor rows rendered at twice the height of the rest. The
 * DOM was correct, the class was present, tsc and the build passed, and 108
 * tests passed before and after. jsdom and happy-dom do no layout, so nothing
 * in the suite could see it.
 *
 * Deliberately *not* screenshot diffing against golden images: antialiasing
 * and font rendering differ per machine, so it produces failures nobody can
 * act on. Geometry assertions catch real breakage; the screenshots are for a
 * human to look at.
 *
 * Not part of `npm test` -- it needs a browser and a server, and a check that
 * fails for the wrong reason gets deleted within a week. Run it before
 * shipping UI work.
 */
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const OUT = process.env.VISUAL_OUT ?? 'visual';
/** Installed browsers, preferred first. Nothing is downloaded. */
const CHANNELS = ['msedge', 'chrome', 'chromium'];

async function launch() {
  for (const channel of CHANNELS) {
    try {
      return await chromium.launch(channel === 'chromium' ? {} : { channel });
    } catch {
      /* try the next one */
    }
  }
  return null;
}

const failures = [];
const check = (ok, label, detail = '') => {
  if (!ok) failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const browser = await launch();
if (!browser) {
  // Skip rather than fail: this machine simply has no browser, which is not a
  // defect in the app. Same shape as the render tests skipping without data.
  console.log('no installed browser found (tried ' + CHANNELS.join(', ') + ') — skipping');
  process.exit(0);
}

// Vite's own server, so the check is self-contained and picks its own port.
const server = await createServer({ server: { port: 0 } });
await server.listen();
const url = server.resolvedUrls.local[0];
console.log(`serving ${url}\n`);

// A context, not a bare page, so the share-link copy has clipboard permission.
const context = await browser.newContext({
  viewport: { width: 1400, height: 1000 },
  deviceScaleFactor: 2,
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
const consoleErrors = [];
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  // A missing favicon is noise; anything from the app is not. The URL is on
  // the location, not in the message -- the message is only "Failed to load
  // resource: ... 404".
  const from = m.location()?.url ?? '';
  if (from.endsWith('/favicon.ico')) return;
  consoleErrors.push(`${m.text()}${from ? ` (${from})` : ''}`);
});

await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForSelector('.factor-row', { timeout: 20_000 });

console.log('Results');
// Measured on the cutoff cells, not on `.factor-row`: the row is
// `display: contents` so it has no box and reports 0, which made this check
// pass vacuously. The cells are what the collision inflated -- `.cutoff.empty`
// picked up 40px of padding from the unrelated `.empty` rule and went to 80px
// against 26px for the rest.
const cutoff = await page.evaluate(() => {
  const h = (sel) =>
    [...document.querySelectorAll(sel)].map((e) => Math.round(e.getBoundingClientRect().height));
  return { empty: h('.cutoff-empty'), filled: h('.cutoff:not(.cutoff-empty)') };
});
const px = (a) => (a.length === 0 ? 'none found' : `${[...new Set(a)].join('/')}px`);
check(
  cutoff.empty.length > 0 && Math.max(...cutoff.empty) <= Math.min(...cutoff.filled),
  'the cutoff placeholder adds no height',
  `placeholder ${px(cutoff.empty)}, real ${px(cutoff.filled)}`,
);

const metaHeights = await page.$$eval('.factor-row .meta', (els) =>
  els.map((e) => Math.round(e.getBoundingClientRect().height)),
);
check(
  new Set(metaHeights).size === 1,
  'factor labels share one height',
  `saw ${[...new Set(metaHeights)].join(', ')}px`,
);

// The label column is content-sized and shared across rows via subgrid. If
// that breaks -- or subgrid is unsupported -- each row sizes its own column
// and the sliders stagger, which is the defect this replaced.
const sliderLefts = await page.$$eval(".factor-row input[type='range']", (els) =>
  els.map((e) => Math.round(e.getBoundingClientRect().left)),
);
check(
  new Set(sliderLefts).size === 1,
  'sliders share one column',
  `starts at ${[...new Set(sliderLefts)].join(', ')}px`,
);

// The share reserves its width so the weight beside it holds position. Without
// that, "1.0 8%" sits 7px right of "3.0 23%" and the numbers only line up when
// the percentages happen to be equally wide.
const weightLefts = await page.$$eval('.weight-out', (els) =>
  els.map((e) => Math.round(e.children[0].getBoundingClientRect().left)),
);
check(
  new Set(weightLefts).size === 1,
  'weight numbers share one column',
  `starts at ${[...new Set(weightLefts)].join(', ')}px`,
);

const overflow = await page.evaluate(() => ({
  scroll: document.documentElement.scrollWidth,
  client: document.documentElement.clientWidth,
}));
check(overflow.scroll <= overflow.client, 'page does not scroll sideways', `${overflow.scroll} vs ${overflow.client}`);

check((await page.$$('tbody tr')).length > 0, 'the results table has rows');

// The map plots only the top N, so the default view must show that many marks,
// not the ~300 towns that overlapped into a blob before.
await page.waitForSelector('.leaflet-container');
const defaultMarks = await page.$$eval('.leaflet-interactive', (e) => e.length);
check(defaultMarks === 50, 'the map plots the top 50 by default', `${defaultMarks} marks`);

await page.selectOption('.map-limit select', '25');
await page.waitForTimeout(400);
const after25 = await page.$$eval('.leaflet-interactive', (e) => e.length);
check(after25 === 25, 'the map-limit control changes how many are plotted', `${after25} marks`);
await page.selectOption('.map-limit select', '50');

// Score breakdown: expanding a town must show a decomposition whose points add
// up to the score on screen -- rounding each independently drifted off the
// total, which reads as the breakdown contradicting the score.
console.log('Score breakdown');
await page.locator('tbody .town-toggle').first().click();
await page.waitForSelector('.why');
const why = await page.evaluate(() => {
  const parts = [...document.querySelectorAll('.why-list li:not(.why-total) .why-points')].map((e) =>
    parseFloat(e.textContent),
  );
  const total = parseFloat(document.querySelector('.why-total .why-points')?.textContent ?? 'NaN');
  return { sum: Math.round(parts.reduce((a, b) => a + b, 0) * 100) / 100, total, rows: parts.length };
});
check(why.rows > 0 && why.sum === why.total, 'breakdown points sum to the score', `${why.sum} vs ${why.total}`);
await page.locator('tbody .town-toggle').first().click(); // collapse again

for (const [tab, landmark] of [
  ['Glossary', '.factor-doc'],
  ['Settings', '#maxCommute'],
  ['Results', 'table'],
]) {
  console.log(tab);
  await page.getByRole('tab', { name: tab }).click();
  check(await page.locator(landmark).first().isVisible(), `${tab} renders its content`);
}

// The arrangement must survive leaving the tab and coming back.
console.log('State across tabs');
await page.locator('.weights > summary').click();
check(!(await page.locator('.weights').first().evaluate((e) => e.open)), 'weights panel collapses');
await page.getByRole('tab', { name: 'Settings' }).click();
await page.getByRole('tab', { name: 'Results' }).click();
check(
  !(await page.locator('.weights').first().evaluate((e) => e.open)),
  'weights panel is still collapsed after a round trip',
);
await page.locator('.weights > summary').click();

// Narrow: the factor grid collapses to one column at 640px. Overflow here is
// the failure that `overflow-x` on the table quietly hides on a phone.
console.log('Narrow viewport (390px)');
await page.getByRole('tab', { name: 'Results' }).click();
await page.setViewportSize({ width: 390, height: 900 });
const narrow = await page.evaluate(() => ({
  scroll: document.documentElement.scrollWidth,
  client: document.documentElement.clientWidth,
}));
check(narrow.scroll <= narrow.client, 'no sideways scroll at 390px', `${narrow.scroll} vs ${narrow.client}`);
await page.screenshot({ path: `${OUT}/narrow.png`, fullPage: true });
await page.setViewportSize({ width: 1400, height: 1000 });

// Share link: the copy button must put the current URL on the clipboard, and
// that URL must carry the tuned search so a fresh session restores it.
console.log('Share link');
await page.getByRole('tab', { name: 'Results' }).click();
const slider = page.locator('.factor-row input[type=range]').first();
await slider.focus();
for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
await page.waitForTimeout(150);
const urlHasShare = new URL(page.url()).searchParams.has('s');
check(urlHasShare, 'editing the search writes a share param to the URL');
await page.locator('.share-link').click();
await page.waitForTimeout(120);
const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
const label = await page.locator('.share-link').textContent();
// The label flips only when writeText resolves; the clipboard read confirms it
// is the current URL that landed there.
check(
  label?.includes('copied') && clip === page.url(),
  'the copy button copies the current URL',
  `label "${label}", clip ${clip === page.url() ? 'matches' : 'differs'}`,
);

console.log('Console');
check(consoleErrors.length === 0, 'no console or page errors', consoleErrors.join(' | '));

await page.screenshot({ path: `${OUT}/results.png`, fullPage: true });
await page.getByRole('tab', { name: 'Glossary' }).click();
await page.screenshot({ path: `${OUT}/glossary.png`, fullPage: true });
console.log(`\nscreenshots in ${OUT}/`);

await browser.close();
await server.close();

if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nall checks passed');

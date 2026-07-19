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

const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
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
const rowHeights = await page.$$eval('.factor-row', (rows) =>
  rows.map((r) => Math.round(r.getBoundingClientRect().height)),
);
check(
  new Set(rowHeights).size === 1,
  'factor rows share one height',
  `saw ${[...new Set(rowHeights)].join(', ')}px`,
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

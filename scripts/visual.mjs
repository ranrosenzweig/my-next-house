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

// One "Show" control now drives both the map pins and the table page size.
await page.selectOption('.page-size select', '25');
await page.waitForTimeout(400);
const after25 = await page.$$eval('.leaflet-interactive', (e) => e.length);
check(after25 === 25, 'the Show control changes how many pins are plotted', `${after25} marks`);
const rows25 = (await page.$$('tbody tr:not(.why-row)')).length;
check(rows25 === 25, 'the same Show control sets the table page size', `${rows25} rows`);
await page.selectOption('.page-size select', '50');

// Clicking a pin highlights that town's row in the table, paging to it if it
// sits elsewhere. Nothing but a browser fires the Leaflet click, so the suite
// cannot see this at all.
const beforeClick = await page.$$eval('tbody tr.selected', (r) => r.length);
// The last pin is painted on top, so no neighbouring pin can cover it.
await page.locator('.leaflet-interactive').last().click();
await page.waitForTimeout(300);
const afterClick = await page.$$eval('tbody tr.selected', (r) => r.length);
check(
  beforeClick === 0 && afterClick === 1,
  'clicking a map pin selects its table row',
  `${beforeClick} → ${afterClick} selected`,
);

// The highlight is momentary: it clears itself 3s after the click.
await page.waitForTimeout(3300);
const afterTimeout = await page.$$eval('tbody tr.selected', (r) => r.length);
check(afterTimeout === 0, 'the highlight clears after 3s', `${afterTimeout} still selected`);

// Keyboard. Leaflet puts every pin in the Tab order; Enter on one did nothing,
// and once it did, the re-render rebuilt every pin and dropped focus to <body>.
console.log('Keyboard');
const pin = page.locator('.leaflet-interactive').nth(3);
await pin.focus();
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
const pinKeys = await page.evaluate(() => ({
  selected: document.querySelectorAll('tbody tr.selected').length,
  focusedPin: document.activeElement?.getAttribute('role') === 'button' &&
    document.activeElement.classList.contains('leaflet-interactive'),
  name: document.activeElement?.getAttribute('aria-label') ?? '',
}));
check(
  pinKeys.selected === 1 && pinKeys.focusedPin && pinKeys.name.length > 0,
  'Enter on a named map pin selects its row and keeps focus',
  JSON.stringify(pinKeys),
);
await page.waitForTimeout(3300); // let the highlight clear

// Arrow keys move between tabs, and only the selected tab is a Tab stop.
await page.getByRole('tab', { name: 'Results' }).focus();
await page.keyboard.press('ArrowRight');
const arrowed = await page.evaluate(() => ({
  focused: document.activeElement?.textContent,
  selected: document.querySelector('[role=tab][aria-selected=true]')?.textContent,
  stops: document.querySelectorAll('[role=tab][tabindex="0"]').length,
  panel: !!document.querySelector('[role=tabpanel]#panel-glossary'),
}));
check(
  arrowed.focused === 'Glossary' && arrowed.selected === 'Glossary' && arrowed.stops === 1 && arrowed.panel,
  'arrow keys move between tabs and show the panel',
  JSON.stringify(arrowed),
);
await page.keyboard.press('ArrowLeft');

// Deleting the last extra weight profile removes the Delete button itself,
// which dropped keyboard focus to <body>. Playwright dismisses native dialogs
// by default, so this one answers the prompt and the confirm.
const answer = (d) => d.accept(d.type() === 'prompt' ? 'Rent' : undefined);
page.on('dialog', answer);
await page.getByRole('button', { name: 'New profile' }).click();
const del = page.getByRole('button', { name: 'Delete profile Rent' });
await del.focus();
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
page.off('dialog', answer);
const afterDelete = await page.evaluate(() => ({
  focus: document.activeElement?.id || document.activeElement?.tagName,
  profiles: document.querySelectorAll('#weight-profile option').length,
}));
check(
  afterDelete.focus === 'weight-profile' && afterDelete.profiles === 1,
  'deleting a profile by keyboard leaves focus on the profile picker',
  JSON.stringify(afterDelete),
);

// Paging to the end by keyboard disables the focused button; a real `disabled`
// dropped focus to <body>.
await page.getByRole('button', { name: 'Last page' }).focus();
await page.keyboard.press('Enter');
await page.waitForTimeout(100);
const atEnd = await page.evaluate(() => ({
  focus: document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName,
  disabled: document.activeElement?.getAttribute('aria-disabled'),
}));
check(
  atEnd.focus === 'Last page' && atEnd.disabled === 'true',
  'paging to the end by keyboard keeps focus on the pager',
  JSON.stringify(atEnd),
);
await page.getByRole('button', { name: 'First page' }).click();

// Hovering a results row previews its town on the map by opening the marker's
// tooltip. Leaflet tooltips are opened imperatively here, so only a browser
// shows them -- the suite renders no map at all.
// The waits clear Leaflet's ~200ms opacity fade, so a tooltip on its way out is
// not miscounted as still open.
await page.locator('tbody tr').first().hover();
await page.waitForTimeout(400);
const onHover = await page.$$eval('.leaflet-tooltip', (t) => t.length);
check(onHover === 1, 'hovering a row opens its town tooltip on the map', `${onHover} tooltips`);
// Moving to another row swaps the preview rather than stacking a second one.
await page.locator('tbody tr').nth(3).hover();
await page.waitForTimeout(400);
const swap = await page.$$eval('.leaflet-tooltip', (t) => t.length);
check(swap === 1, 'moving between rows keeps a single tooltip', `${swap} tooltips`);
// Leaving the table entirely closes it.
await page.getByRole('heading', { name: 'my-next-house' }).hover();
await page.waitForTimeout(400);
const offHover = await page.$$eval('.leaflet-tooltip', (t) => t.length);
check(offHover === 0, 'leaving the row closes the tooltip', `${offHover} tooltips`);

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
  // Each panel sits in the one <main>, and the masthead and tabs stay out of it.
  const inMain = await page.evaluate(() => ({
    mains: document.querySelectorAll('main').length,
    panel: !!document.querySelector('main [role=tabpanel]:not([hidden])'),
    outside: !document.querySelector('main header, main [role=tablist]'),
  }));
  check(
    inMain.mains === 1 && inMain.panel && inMain.outside,
    `${tab} panel is inside the main landmark`,
    JSON.stringify(inMain),
  );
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

// Narrow: the factor grid collapses to one column at 640px, and the results
// table scrolls inside its wrapper rather than compressing its columns.
//
// The check here used to assert only that the page does not scroll sideways --
// which is exactly what compressing the columns achieves. It passed at 390px
// while every one of the 500 values on screen was clipped to zero width, and
// passed at 1024 while "$1,141k" rendered as "141k". A value is measured
// against its own box now, so the failure is the clipping itself and the page
// width it happens at is beside the point.
console.log('Narrow viewports');
await page.getByRole('tab', { name: 'Results' }).click();
for (const width of [1400, 1024, 768, 390]) {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(250);
  const fit = await page.evaluate(() => {
    // A Range over the text, not the span's own box: the span is a flex item
    // clamped to its parent, so its rect reports the space it was given rather
    // than the space its text needs, and the overflow is invisible to it.
    const textWidth = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    };
    let clipped = 0;
    let worst = '';
    for (const value of document.querySelectorAll('.factor-value')) {
      const have = value.parentElement.getBoundingClientRect().width;
      const need = textWidth(value);
      if (need <= have + 0.5) continue;
      clipped++;
      if (!worst)
        worst = `"${value.textContent.trim()}" needs ${Math.round(need)}px, has ${Math.round(have)}px`;
    }
    const de = document.documentElement;
    return { clipped, worst, scroll: de.scrollWidth, client: de.clientWidth };
  });
  check(fit.clipped === 0, `no clipped values at ${width}px`, fit.worst || `${fit.clipped} clipped`);
  // Still worth asserting: the table scrolls within `.table-wrap`, so it must
  // not drag the page sideways with it.
  check(
    fit.scroll <= fit.client,
    `page does not scroll sideways at ${width}px`,
    `${fit.scroll} vs ${fit.client}`,
  );
}
await page.setViewportSize({ width: 390, height: 900 });
await page.waitForTimeout(250);
// The score is the table's point; at 390px it once sat wholly off-screen behind
// County, reachable only by scrolling the table sideways.
const scoreRight = await page.evaluate(
  () => document.querySelector('tbody .meter-value')?.getBoundingClientRect().right ?? Infinity,
);
check(scoreRight <= 390, 'the score is on screen at 390px', `right edge ${Math.round(scoreRight)}px`);
// County gives way at 390px, so it must reappear somewhere: a county search
// otherwise returns rows with no visible reason for matching (WCAG 1.4.10).
const countyShown = await page.evaluate(() => {
  const el = document.querySelector('tbody .town-county');
  const r = el?.getBoundingClientRect();
  return !!r && r.height > 0 && r.right <= 390;
});
check(countyShown, 'the county is shown under the town at 390px');
await page.screenshot({ path: `${OUT}/narrow.png`, fullPage: true });
await page.setViewportSize({ width: 1400, height: 1000 });

// The curated research note is a positioned popover under its cell. With
// `overflow: hidden` on every cell it was clipped away outright -- present in
// the DOM, 320px wide, and not one pixel of it on screen at any viewport, on a
// hover the tests could fire and a human could not see the result of.
console.log('Research note');
/** Width and height of the popover that survives every clipping ancestor. */
const openNote = async (locator) => {
  await locator.scrollIntoViewIfNeeded();
  await locator.hover();
  await page.waitForTimeout(250);
  return locator.evaluate((el) => {
    const pop = el.querySelector('.note-pop');
    if (!pop) return { w: 0, h: 0 };
    const r = pop.getBoundingClientRect();
    // Intersect with every clipping ancestor, which is what "visible" means
    // here -- the popover's own rect said 320x51 the whole time it was hidden.
    let clip = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const b = a.getBoundingClientRect();
      clip = {
        left: Math.max(clip.left, b.left),
        top: Math.max(clip.top, b.top),
        right: Math.min(clip.right, b.right),
        bottom: Math.min(clip.bottom, b.bottom),
      };
    }
    return {
      w: Math.round(Math.max(0, Math.min(r.right, clip.right) - Math.max(r.left, clip.left))),
      h: Math.round(Math.max(0, Math.min(r.bottom, clip.bottom) - Math.max(r.top, clip.top))),
    };
  });
};

const noteButton = page.locator('.has-note').first();
if ((await noteButton.count()) > 0) {
  const mid = await openNote(noteButton);
  check(
    mid.w > 100 && mid.h > 40,
    'the research note is visible when opened',
    `${mid.w}x${mid.h}px survives its clipping ancestors`,
  );
}

// The same note on the last row, where `.table-wrap` clips it from below
// instead. Filtering to one town is the shortest way to make a noted town the
// bottom row; unfiltered it showed 4px of 51px and this passed on the row above.
await page.fill(".controls input[type='search']", 'Livingston');
await page.waitForTimeout(500);
const lastNote = page.locator('.has-note').first();
if ((await lastNote.count()) > 0) {
  const last = await openNote(lastNote);
  check(
    last.w > 100 && last.h > 40,
    'the research note is visible on the last row',
    `${last.w}x${last.h}px survives its clipping ancestors`,
  );
}
await page.fill(".controls input[type='search']", '');
await page.waitForTimeout(300);

// Escape dismisses hover and focus content without moving pointer or focus
// (WCAG 1.4.13). Neither the note nor Leaflet's tooltips had any way to close.
console.log('Escape dismisses');
const noteShown = (loc) =>
  loc.evaluate((el) => getComputedStyle(el.querySelector('.note-pop')).display !== 'none');
const escNote = page.locator('.has-note').first();
if ((await escNote.count()) > 0) {
  await escNote.hover();
  await page.waitForTimeout(150);
  const before = await noteShown(escNote);
  await page.keyboard.press('Escape');
  const after = await noteShown(escNote);
  check(before && !after, 'Escape closes a hovered research note', `${before} -> ${after}`);
  await page.mouse.move(0, 0);
  await escNote.focus();
  await page.keyboard.press('Escape');
  const focused = await escNote.evaluate((el) => el === document.activeElement);
  check(focused && !(await noteShown(escNote)), 'Escape closes a focused note and keeps focus');
  await escNote.blur();
}
const tipPin = page.locator('.leaflet-interactive').first();
await tipPin.focus();
await page.waitForTimeout(400);
const tipsOpen = await page.$$eval('.leaflet-tooltip', (t) => t.length);
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
const tipsAfter = await page.$$eval('.leaflet-tooltip', (t) => t.length);
check(tipsOpen === 1 && tipsAfter === 0, 'Escape closes a focused pin tooltip', `${tipsOpen} -> ${tipsAfter}`);
await tipPin.blur();

// Share link: the copy button must put the current URL on the clipboard, and
// that URL must carry the tuned search so a fresh session restores it.
console.log('Share link');
await page.getByRole('tab', { name: 'Results' }).click();
const slider = page.locator('.factor-row input[type=range]').first();
await slider.focus();
for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
// Waits on the condition: the URL write is debounced 100ms, and a fixed 150ms
// sleep raced it.
const urlHasShare = await page
  .waitForFunction(() => new URL(location.href).searchParams.has('s'), null, { timeout: 2000 })
  .then(() => true, () => false);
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

// Touch, in its own context: a one-finger drag over the map has to scroll the
// page, not pan the map. Measured before the fix, the same swipe moved the page
// 0px and the map pane 200px. Nothing about this is visible without emulated
// touch -- a mouse drag over the map is unambiguous and always was.
console.log('Touch');
const touch = await browser.newContext({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});
const touchPage = await touch.newPage();
await touchPage.goto(url, { waitUntil: 'networkidle' });
await touchPage.waitForSelector('.leaflet-container');
await touchPage.waitForTimeout(600);
// A fresh context is a first visit: stacked at 390px, the open weights panel
// pushed the ranking three screens down, so it starts closed here.
check(
  !(await touchPage.locator('.weights').first().evaluate((e) => e.open)),
  'a first visit at 390px starts with the weights panel closed',
);
await touchPage.screenshot({ path: `${OUT}/phone-first-visit.png` });
// Raw CDP: Playwright's touchscreen taps but does not drag.
const cdp = await touch.newCDPSession(touchPage);
const swipe = async (x, y, dy) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y + (dy * i) / 8 }],
    });
    await touchPage.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await touchPage.waitForTimeout(400);
};
await touchPage.locator('.map').scrollIntoViewIfNeeded();
await touchPage.waitForTimeout(300);
const mapBox = await touchPage.locator('.map').boundingBox();
const scrollBefore = await touchPage.evaluate(() => window.scrollY);
await swipe(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2, -200);
const scrollAfter = await touchPage.evaluate(() => window.scrollY);
check(
  scrollAfter - scrollBefore > 100,
  'a swipe over the map scrolls the page',
  `moved ${Math.round(scrollAfter - scrollBefore)}px`,
);

// The table scrolls sideways on a phone, and a row scrolled away from its name
// is a row of anonymous numbers. Rank and town are sticky; this is the assertion
// that they actually stayed.
await touchPage.getByRole('tab', { name: 'Results' }).click();
await touchPage.locator('.table-wrap').scrollIntoViewIfNeeded();
await touchPage.waitForTimeout(300);
const sticky = await touchPage.evaluate(async () => {
  const cell = () => Math.round(document.querySelector('tbody td.town-cell').getBoundingClientRect().left);
  const wrap = document.querySelector('.table-wrap');
  const before = cell();
  wrap.scrollLeft = 400;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { before, after: cell(), scrolled: wrap.scrollLeft };
});
check(
  sticky.scrolled > 0 && sticky.before === sticky.after,
  'the town column holds its place when the table scrolls',
  `left ${sticky.before} -> ${sticky.after} after scrolling ${sticky.scrolled}px`,
);

// Tabbing back across the sort headers scrolled each one straight under the
// sticky town column, hiding the focused control completely (WCAG 2.4.11).
const lastHeader = touchPage.locator('.sort-button').last();
await lastHeader.focus();
const hiddenHeaders = [];
for (let i = 0; i < 11; i++) {
  await touchPage.keyboard.press('Shift+Tab');
  await touchPage.waitForTimeout(150);
  const h = await touchPage.evaluate(() => {
    const el = document.activeElement;
    const edge = document.querySelector('thead th:nth-child(2)').getBoundingClientRect().right;
    // The sticky headers themselves cannot be under the sticky column. Reached
    // here on a phone, where County is collapsed and its header takes no focus.
    const th = el.closest('th');
    return th && !th.matches(':nth-child(-n+2)') && el.getBoundingClientRect().left < edge - 1
      ? el.textContent
      : null;
  });
  if (h) hiddenHeaders.push(h);
}
check(hiddenHeaders.length === 0, 'a focused sort header is never under the sticky column', hiddenHeaders.join(', '));

// Sorting is reachable by tapping a header, but the caret that says so rested
// at zero opacity and only appeared on hover -- which a touch screen never
// sends. Read without hovering anything, as a phone does.
const carets = await touchPage.$$eval('.sort-caret:not(.on)', (els) =>
  els.map((e) => Number(getComputedStyle(e).opacity)),
);
check(
  carets.length > 0 && Math.min(...carets) > 0,
  'unsorted columns show they can be sorted',
  `${carets.length} carets, faintest ${Math.min(...carets)}`,
);

// Targets and field sizes under a coarse pointer. 44px is the size a finger
// hits reliably; a field under 16px makes iOS Safari zoom the page in on focus
// and not come back out. Both tabs, since Settings is nearly all fields.
for (const tab of ['Results', 'Settings']) {
  await touchPage.getByRole('tab', { name: tab }).click();
  await touchPage.waitForTimeout(350);
  const sizes = await touchPage.evaluate(() => {
    const small = new Set();
    const controls =
      'button, input, select, summary, [role=tab], a.leaflet-control-zoom-in, a.leaflet-control-zoom-out';
    for (const el of document.querySelectorAll(controls)) {
      const b = el.getBoundingClientRect();
      // Sliders and checkboxes are dragged and toggled, not aimed at, and the
      // map attribution links are Leaflet's own furniture.
      if (b.width === 0 || ['range', 'checkbox'].includes(el.type)) continue;
      if (el.closest('.leaflet-control-attribution')) continue;
      if (b.height < 43.5) small.add(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${Math.round(b.height)}px`);
    }
    const fields = [...document.querySelectorAll('input, select, textarea')].filter(
      (e) => !['range', 'checkbox'].includes(e.type),
    );
    return {
      small: [...small],
      minField: fields.length
        ? Math.min(...fields.map((e) => parseFloat(getComputedStyle(e).fontSize)))
        : 16,
    };
  });
  check(sizes.small.length === 0, `${tab}: every control is 44px or taller`, sizes.small.join(', '));
  check(sizes.minField >= 16, `${tab}: no field under 16px`, `smallest ${sizes.minField}px`);
}
await touch.close();

// Pin outlines against the basemap, in both themes (WCAG 1.4.11). The fill
// cannot carry this: the colour ramp spans the plotted range, so its palest
// step holds the most pins, at 1.4-1.6:1 on land. Tiles are cross-origin and
// cannot be read back, so land and water are the colours sampled from Esri's
// gray canvas screenshots; re-sample them if the basemap changes.
console.log('Map pins');
const BASEMAP = { light: ['#efefef', '#d0cfd4'], dark: ['#474749', '#232227'] };
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.waitForSelector('path.leaflet-interactive');
  const strokes = await p.$$eval('path.leaflet-interactive', (ps) => [
    ...new Set(ps.map((x) => x.getAttribute('stroke'))),
  ]);
  const worst = Math.min(...strokes.flatMap((st) => BASEMAP[scheme].map((bg) => ratio(st, bg))));
  check(
    strokes.length > 0 && worst >= 3,
    `${scheme}: every pin outline clears 3:1 on the basemap`,
    `${strokes.join(',')} worst ${worst.toFixed(2)}:1`,
  );
  await ctx.close();
}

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

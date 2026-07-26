/**
 * Fail the build when the town dataset is missing.
 *
 * This exists because the deployed site once served a working shell over no
 * data: `public/data/` was gitignored, the deploy build runs only `tsc -b &&
 * vite build`, and so towns.json was present on every developer machine and in
 * no deployment. Nothing went red -- the first signal was a user seeing
 * "Could not load /data/towns.json" in the browser.
 *
 * The file is committed now, so the gap is closed. This keeps it closed: a
 * re-ignore, a stray `git clean -X`, or a fresh clone that skips the pipeline
 * breaks the build here instead of shipping a blank app.
 *
 * Parsing rather than stat-ing, because a truncated or half-written file is
 * the same outage with a more confusing error.
 *
 * It checks the shape as well as the presence, because committing the dataset
 * moved it outside the pipeline's own validation: CI is hermetic and never
 * regenerates it, so between a bad file and production stands only this. A
 * guard that accepts `{"towns":[{}]}` is not a guard -- it was measured doing
 * exactly that, and the build passed. The checks below are structural on
 * purpose; whether the *numbers* are right is what `/verify-source` and
 * `data/curated/towns.csv` are for, and neither can run without a network.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'towns.json');

function fail(reason) {
  console.error(`\n  ${reason}`);
  console.error(`  ${DATA}`);
  console.error('\n  Run `npm run pipeline` to build it, and commit the result.\n');
  process.exit(1);
}

let towns;
try {
  towns = JSON.parse(readFileSync(DATA, 'utf8')).towns;
} catch (err) {
  fail(err.code === 'ENOENT' ? 'Missing town dataset:' : `Unreadable town dataset (${err.message}):`);
}

/**
 * NJ has 563 county subdivisions and NY 1,287 places, so a healthy build sits
 * near 1,850. The floor is deliberately far below that rather than exact: it is
 * here to catch a truncated or half-regenerated file, not to break every time
 * the Census redraws a boundary.
 */
const MIN_TOWNS = 1000;

if (!Array.isArray(towns) || towns.length === 0) fail('Town dataset holds no towns:');

if (towns.length < MIN_TOWNS) {
  fail(`Town dataset holds only ${towns.length} towns, expected at least ${MIN_TOWNS}:`);
}

/** The fields the app keys on and scores from; without them a row is scenery. */
const malformed = towns.findIndex(
  (t) =>
    !t ||
    typeof t.geoid !== 'string' ||
    typeof t.town !== 'string' ||
    typeof t.values !== 'object' ||
    t.values === null,
);
if (malformed !== -1) {
  fail(`Town dataset row ${malformed} is missing geoid, town, or values:`);
}

/**
 * Missing is never zero here, so a measurement is a number or it is null. A
 * string that survived a hand edit would score as NaN and rank the town last
 * without ever looking wrong in the file.
 */
const badValue = [];
for (const [i, t] of towns.entries()) {
  for (const [k, v] of Object.entries(t.values)) {
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) {
      badValue.push(`row ${i} (${t.town}) ${k} = ${JSON.stringify(v)}`);
      break;
    }
  }
  if (badValue.length > 2) break;
}
if (badValue.length > 0) {
  fail(`Town dataset holds values that are neither a number nor null:\n    ${badValue.join('\n    ')}`);
}

console.log(`towns.json ok — ${towns.length} towns`);

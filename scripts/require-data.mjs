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

if (!Array.isArray(towns) || towns.length === 0) fail('Town dataset holds no towns:');

console.log(`towns.json ok — ${towns.length} towns`);

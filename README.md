# my-next-house

Ranks NJ and NY towns against your own weighted criteria — schools, community,
commute, price, healthcare — to narrow down where to buy.

It is a **town finder**, not a listing scraper. Zillow and Realtor.com prohibit
scraping and actively block it; there is no legal automated source of active
listings without an MLS relationship. So this app tells you *which towns fit*,
using free public data, and you shop for houses in the towns that win.

## Setup

```bash
npm install
cp .env.example .env        # add a free key: https://api.census.gov/data/key_signup.html
npm run pipeline            # builds public/data/towns.json (~1,850 towns)
npm run dev                 # http://localhost:5173
```

## How scoring works

Every factor is normalized to 0–10 by **percentile rank** within the towns under
consideration, then combined as a weighted mean. Percentile rather than min-max
so a single $4M outlier can't compress everything else to the bottom.

Three factor modes:

| Mode | Meaning |
|---|---|
| `higher_better` | more is better — schools, community |
| `lower_better` | less is better — commute |
| `target` | closest to your target wins — home price |

`target` matters more than it sounds. A $400k town is not a better fit than a
$1M town when your budget is $1M, and `lower_better` would say it is.

**Missing data is never scored as zero.** A town lacking a factor has that
factor's weight removed and the rest rescaled; `coverage` reports how much of
the total weight was actually measured. Below `minCoverage`, a town is shown but
left unranked rather than ranked on guesses.

Scoring runs in the browser, so moving a weight slider re-ranks instantly. The
Census key stays in Node and never reaches the bundle.

## Data sources

| Factor | Source | Status |
|---|---|---|
| Population, income | Census ACS B01003 / B19013 | measured |
| Insured rate | Census ACS S2701 | measured |
| Map coordinates | Census TIGERweb centroids | measured — 100% |
| Home price | Zillow ZHVI research CSVs | measured — 55% |
| Schools | NJ DOE / NYSED report cards | **curated — pending** |
| Jewish community | Berman Jewish DataBank | **curated — no API exists** |
| Commute | NJ Transit + MTA GTFS | **curated — pending** |
| Healthcare | CMS Care Compare + RWJF rankings | **curated — pending** |

ZHVI is Zillow's published **market research**, not listing data — free bulk CSVs
with none of the restrictions their site terms place on scraping. It covers
larger municipalities, hence 55%. Where ZHVI has no match, the curated seed
price is used as a fallback.

Curated values live in [`data/curated/towns.csv`](data/curated/towns.csv) and
cover 11 seed towns. Everything else is scored on measured factors alone and
flagged as low coverage.

### Why Jewish community is hand-curated

An OpenStreetMap synagogue-density proxy was tested and **ranks towns
backwards** — it finds 4 synagogues in Jersey City (~3% Jewish) and 1 in
Livingston (~43%), because OSM's coverage is sparse and uneven. A wrong value on
a heavily weighted factor is worse than a missing one, so this factor stays
manual and unmeasured towns report it as unknown.

## Geography notes

Two traps, both handled in [`scripts/pipeline.ts`](scripts/pipeline.ts):

**Different geography per state.** NJ municipalities are Census *county
subdivisions*. NY villages — Tarrytown, Nyack — are *places* nested inside
towns. Querying the wrong geography silently drops target towns instead of
erroring.

**Names are not unique.** NJ has six distinct townships named "Washington", each
with its own centroid. Towns are keyed by **GEOID**, never by name. The curated
CSV is matched by name for convenience; an ambiguous name is reported as a
warning and resolved to the most populous candidate. Add a `geoid` column to a
curated row to pin it exactly.

## Commands

| Command | Does |
|---|---|
| `npm run pipeline` | Fetch Census + TIGERweb + merge curated data → `public/data/towns.json` |
| `npm run dev` | Dev server |
| `npm test` | Scoring parity + render tests |
| `npm run build` | Typecheck and build to `dist/` |

# my-next-house

Ranks NJ and NY towns against your own weighted criteria — schools, community,
commute, price, property tax, walkability, green space, hospital quality — to narrow
down where to buy.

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
| `lower_better` | less is better — commute, property tax |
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
| Map coordinates | Census TIGERweb centroids | measured — 100% |
| Home price | Zillow ZHVI research CSVs | measured — 55% |
| Schools | NJSLA and NYSED state tests 2024-25, grades 3-8 | measured — 99% |
| Commute — train | GTFS (NJT, Metro-North, LIRR, PATH) | measured — 100% |
| Commute — bus | GTFS (NJ Transit only) | measured — NJ-focused |
| Commute — car | distance estimate, not routed | **estimate** |
| Property tax rate | NJ Div. of Taxation 2024 effective rates; NY from Census ACS | measured — NJ exact, NY validated ±0.18 pts |
| Walkable amenities | OpenStreetMap POIs within 1.5 km | measured — commutable region only (37%) |
| Green space | OpenStreetMap park and protected-area hectares within 3 km | measured — commutable region only (36%) |
| Jewish community | Berman Jewish DataBank | **curated — no API exists** |
| Hospital quality | CMS Care Compare star ratings | measured — 100%; matches researched scores ~0.7 |

ZHVI is Zillow's published **market research**, not listing data — free bulk CSVs
with none of the restrictions their site terms place on scraping. It covers
larger municipalities, hence 55%. Where ZHVI has no match, the curated seed
price is used as a fallback.

### Why schools use the states' own 2024-25 results

Federal EDFacts files past SY2020-21 sit on ed.gov, which refuses automated
downloads, and SY2020-21 itself had wildly uneven COVID-era participation. The
states publish current results: NJ as NJSLA spreadsheets, NY as its report-card
database. Both are trimmed to one district file in `data/vendor/`.

Checked against the SY2017-18 EDFacts figures they replaced: district rank
agreement **0.90** in NJ and **0.80** in NY; against the 11 researched towns,
Spearman **0.876**, unchanged. Both states fell by similar amounts (−2.7 / −1.8
points), so one percentile scale across them still holds. Two NY traps:

- **Regents takers.** Strong 8th-graders sit the Algebra Regents, so the
  state's grades 3-8 math total is suppressed for districts like Scarsdale.
  Math is summed per grade, using the "Combined" grades 6-8 rows that count them.
- **Opt-outs.** 153 NY districts tested under 80% of students; they read about
  4 points low. Their *ranking* is as stable as the rest (0.78 both), so this
  shifts a few towns slightly rather than reordering them.

Two joins make this work, both verified before being relied on:

1. **Town centroid → school district**, by TIGERweb point-in-polygon (unified,
   then elementary, then secondary). 100% of towns resolve.
2. **District → proficiency**, by NCES `LEAID`. TIGERweb's district `GEOID` *is*
   the LEAID.

Privacy-suppressed cells are left blank in the vendored file and stay null
rather than becoming a zero.

### Why commute is modelled from GTFS, not Census

Census ACS publishes a mean travel-time-to-work per town, which is free and
complete — and wrong for this purpose. It measures commute to *anywhere*, so
towns whose residents work locally look fast. Validated against the researched
NYC times in the source spreadsheet it correlated at **−0.656**: it ranked
Princeton the fastest town (actually 75 min to NYC) and Hoboken second-slowest
(actually 15). It inverts the thing being measured.

The GTFS model instead takes scheduled time from a stop to a Manhattan terminal,
plus an estimated access leg to reach that stop, and picks the stop minimising
the *total* — a farther station on a faster line often wins.

### Commute modes

Train, bus, and car are stored separately; the mode toggles on the results page
choose which count, and the factor scores the **fastest** of those selected.
Confidence differs sharply, so the toggles show provenance:

| Mode | Source | Correlation vs researched | Mean error |
|---|---|---|---|
| Train | GTFS schedules | **0.928** | 5.4 min |
| Bus | GTFS, NJ Transit only | 0.751 | 11.5 min |
| Car | distance estimate | 0.917 | 17.8 min |
| Train + bus | | **0.931** | 5.5 min |

Bus is weakest because NJ Transit is the only operator publishing usable GTFS —
the MTA Bus Company feed returns 403, and Westchester Bee-Line and Rockland
Coach publish none. Towns those operators serve, such as Nyack, therefore show
an overstated bus figure. Car is an estimate throughout: no free routing engine
permits 1,850 bulk requests, so it is distance-based with a congestion factor
calibrated against OSRM free-flow samples.

Known limits:

- The **access leg** (5 min + 1.5 min/km) is an estimate, and the softest part.
- **Secaucus transfers are not modelled**, only Hoboken ones, which overstates
  Bergen County Line towns — Ridgewood models at 54 min against a researched 45.
- Straight-line distance ignores the **Hudson**, which routed Bergen County
  towns to Metro-North stations across the river; Tenafly, which has no rail
  station at all, came out at 32 min "by train". A cross-river access leg is now
  charged a 25 min detour, since there is no crossing between the GWB and the
  Tappan Zee.
- Manhattan terminals sit in the stop list at zero minutes, which let distant
  towns claim a transit commute that was really **driving to Port Authority** —
  Scarsdale scored a 52 min "bus". Boarding at a terminal now requires being
  within walking distance of it.

Curated values live in [`data/curated/towns.csv`](data/curated/towns.csv) and
cover 11 seed towns. Everything else is scored on measured factors alone and
flagged as low coverage.

### Walkable amenities

The other factors all rate a town as somewhere to *raise children*; none of them
separate Hoboken from Livingston as somewhere to *live*. This one counts places
you would walk to — restaurants, cafés, bars, pubs, supermarkets, bakeries —
within 1.5 km of the town centroid.

Counted by radius rather than per capita inside the municipal boundary: it needs
no boundary polygons, and it measures what people mean by walkable (what you can
reach on foot) rather than a town-wide average a single dense corner could carry.

It validates against the obvious cases:

```
Hoboken 185 · Morristown 67 · Ridgewood 66 · Montclair 56
Tenafly 12 · Glen Rock 5 · Livingston 3 · West Orange 1
```

Assigning each POI to its *nearest town centroid* was tried first and failed
badly. New York City's centroid sits out in Brooklyn, so Midtown restaurants were
nearer to Hoboken's centroid than to their own city's — Hoboken came out with
3,333 amenities. POIs across the Hudson are now excluded outright.

Known limit: the centroid is not always the downtown. Jersey City scores 23,
low for its size, because its centroid falls in a mid-island residential stretch
rather than on Grove Street.

Coverage: POIs are only fetched inside four commutable-region boxes (north and
central NJ, Westchester/Rockland/Putnam, Long Island). A town whose radius is
not wholly inside them is left **null**, not 0, for both this factor and
green space — it was never queried, and a 0 would rank it as the least walkable
town. That drops ~130 distant towns (upstate NY, the shore, South Jersey) below
the coverage floor, which is the honest result.

### Green space

**Hectares** of park, garden, playground, nature reserve, and public protected
area within 3 km of the town centroid — wider than the walkable radius, since a
park is somewhere you cross town for.

It measures area, not a count. Counting mapped features was tried first and
measured density instead: every pocket playground counted the same as a state
forest, so Union City scored 412 and Kinnelon, surrounded by forest, 7. The
count correlated −0.57 with commute time — it was ranking how urban a town is.

| | Feature count (rejected) | Hectares |
|---|---|---|
| Spearman vs commute | −0.57 | −0.09 |
| Spearman vs walkable amenities | 0.49 | 0.07 |
| Kinnelon / Union City | 7 / 412 | 653 / 113 |

Area is sampled: a 150 m grid inside the circle, each point tested against the
OSM polygons, so overlapping parks count once and a forest centred 5 km away
still counts for the part inside the circle. Big parks are multipolygon
relations; an even-odd test over all their segments avoids stitching rings.
State forests are often tagged only `boundary=protected_area` — without them
Bloomingdale, which sits inside Norvin Green State Forest, measured 0 ha — so
public protected areas are included and `access=private|no` ones are not.
Points across the Hudson are skipped, as for amenities.

Known limits: OSM's park mapping is uneven, so a few towns read low where parks
are unmapped (Montvale 5 ha). Meadowlands wetlands count as reserve, which lifts
Kearny (752 ha) on land that is open but not much used.

### Property tax

The NJ Division of Taxation's **effective** rate, extracted from its annual PDF
into [`data/curated/nj_effective_tax_rates_2024.csv`](data/curated/nj_effective_tax_rates_2024.csv)
(refresh steps are in the file's header). The general rate is not used: it is
per $100 of *assessed* value, and towns assess at different fractions of market,
so it ranks them wrong.

New York has no comparable single rate: county, town, village, and school levies
stack, and hamlets such as Hewlett are not taxing units at all. NY towns use
Census ACS instead — **aggregate** real-estate taxes paid (B25090) over
**aggregate** owner-occupied home value (B25082), which covers every Census place
by GEOID. Validated on NJ against the exact state rates, towns of 5,000+:

| Method | Pearson | Spearman | Mean error |
|---|---|---|---|
| ACS median taxes / median value | — | — | **rejected** |
| ACS aggregate taxes / aggregate value | 0.876 | 0.894 | 0.18 pts |

The median version was rejected outright: ACS top-codes median taxes at
"$10,000+" in 552 towns — the expensive ones — so its "rate" became $10,001
divided by home value and ranked pricier towns as cheaper to tax (Scarsdale
0.59%, Livingston 1.34% against a true 2.04%). ACS runs about 2.6% low against
the NJ truth, so NY rates are rescaled by that ratio rather than handed a small
advantage by method alone. The NJ state table stays authoritative where it exists.

Known limit: co-op owners pay property tax inside their maintenance charge, so
ACS sees little tax against the full home value, and co-op-heavy places read
low — Manhattan 0.69%, Great Neck Plaza 1.11%. The NJ check shows the same
pattern: Audubon Park, an all-co-op borough, read 1.93% against a true 6.86%.

### Hospital quality

The best Medicare overall star rating (1–5) among acute-care hospitals with an
emergency department within 10 km, same side of the Hudson; 0 means none
nearby. Hospitals come from CMS Care Compare for NJ, NY, CT and PA — border
towns' nearest ER can be out of state — and are placed by the Census geocoder,
falling back to the ZIP's centroid (43 hospitals) and then the city's (3 with
PO-box ZIPs, Morristown Medical Center among them). 319 of 320 are placed.

It replaced 11 hand-researched healthcare scores, and is validated against them:
**Pearson 0.68, Spearman 0.72**. Positive but moderate, because the two measure
different things. Medicare stars blend mortality, safety, readmissions, and
patient experience; the researched scores leaned on reputation. Cooperman
Barnabas, ranked #1 in NJ by US News, has 3 stars; Nyack Hospital has 2. Other
measures tested against the same 11 towns scored lower:

| Measure | Pearson | Spearman |
|---|---|---|
| Best stars within 10 km (used) | 0.68 | 0.72 |
| Distance to nearest 5-star | 0.32 | 0.86 |
| Distance to nearest ER | −0.36 | −0.09 |

Known limit: among commutable towns, 170 of 320 have a 5-star ER within 10 km,
so the factor mostly separates the towns without good care nearby rather than
ranking among the well-served.

### Not added: flood risk

FEMA's National Risk Index was tested and **rejected**. Its coastal-flooding
loss is near zero everywhere (0.008% of building value a year in Nassau) because
storm surge sits under a separate hurricane hazard, so its flood figure is
almost all riverine. It ranked hilltop Kinnelon above Long Beach NY and Freeport.
FEMA's flood-zone maps (share of each town in the 100-year zone, surge zones
included) are the right source; not yet built.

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
| `npm run pipeline` | Fetch Census, TIGERweb, Zillow, GTFS, OSM + merge curated data → `public/data/towns.json` |
| `npm run dev` | Dev server |
| `npm test` | Scoring, share-URL, property-tax, render and UI-state tests |
| `npm run build` | Check `towns.json` is present, typecheck, build to `dist/` |
| `npm run check:visual` | Drive the app in installed Edge/Chrome; screenshots to `visual/` |

CI runs typecheck, tests and build. `pipeline` and `check:visual` need network
and a browser, so they stay local — see rule 8 in [`CLAUDE.md`](CLAUDE.md).

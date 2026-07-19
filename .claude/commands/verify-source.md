---
description: Validate a data source against ground truth before wiring it into the pipeline
argument-hint: <factor name or source description>
allowed-tools: Bash(npm run:*), Bash(npx tsx:*), Bash(npx vitest:*), Read, Write, Edit, Glob, Grep, WebFetch
---

## Task

Validate the data source for **$ARGUMENTS** before any of it reaches
`scripts/pipeline.ts`.

Every serious defect in this repo has been a source that loaded fine and was
wrong — see CLAUDE.md §5. Tests, types, and review caught none of them. This
loop did.

## The loop

Implement a probe, verify it against ground truth, fix, re-verify. **Cap at
three iterations.** If it still fails, the source is unsuitable — report that
and stop. Rejecting a source is a successful outcome, not a failure.

### 1. Probe — throwaway, not pipeline code

Write `scratch-probe-<factor>.ts` at the repo root (gitignored territory; delete
it when done). Never edit `scripts/pipeline.ts` during this phase.

Establish, in order:

- **Reachable?** HTTP status, auth requirement, rate limit headers. Check
  `robots.txt` when scraping is even implicitly on the table.
- **Shaped how?** Columns, units, null sentinels. Census uses `-666666666`;
  EDFacts uses suppressed bands like `"55-59"`.
- **How much?** Row counts for NJ and NY specifically, not nationally.

### 2. Verify — against `data/curated/towns.csv`

That file holds 11 towns with researched values. It is the ground truth.

Join the source to those towns and report, **as numbers**:

| Check | Threshold |
|---|---|
| Correlation with the researched column | **must be positive**; ≥ 0.5 to proceed |
| Mean absolute error | in the column's own units |
| Rank agreement | list fastest→slowest both ways and eyeball the order |
| Coverage | % of 1,850 towns with a non-null value |
| Join ambiguity | how many towns match by name alone (NJ has six Washingtons) |
| Spread | min/median/max — a factor spanning 7.8–9.6 barely discriminates |

**A negative correlation is a rejection.** Census ACS commute correlated −0.656
and would have ranked Princeton the fastest town in the region. Do not tune a
sign error away.

Be adversarial. The question is "how is this wrong?", not "is this acceptable?".
State what would have to be true for the numbers to be misleading, then check
that too — Hoboken's 3,333 amenities looked like a great score until the
question was "which town do these actually belong to?".

### 3. Fix — one hypothesis at a time

Change one thing, re-run, re-report. Name the mechanism, not just the delta:
"Bergen County Line terminates at Hoboken, which wasn't a listed terminal"
beats "tuned the routing".

### 4. Only then wire it in

Once verified:

- Add to `scripts/pipeline.ts` and to `DEFAULT_CONFIG.factors`.
- Set the factor's `source:` string to state provenance **and confidence** —
  `"GTFS schedules — validated ±7 min"`, not `"GTFS"`. The UI shows this string;
  it is how the user knows which sliders rest on measurements.
- Add a test pinning the behaviour that was hard to get right.
- Delete the probe file.
- Re-run the full gate: `npm run pipeline && npx tsc -b && npm test`.

## Report

Finish with:

- The numbers (correlation, MAE, coverage, spread).
- **Known limits, plainly.** Every factor here has them — the commute access leg
  is an estimate, bus is NJ-only, amenity counts assume the centroid is downtown.
- A recommendation: wire it in, wire it in display-only, or reject.

Do not report a source as good because it returned 200.

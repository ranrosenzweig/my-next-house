---
name: dev
description: Implements features and data connectors in my-next-house. Use for pipeline work, scoring changes, and new factors. Knows the repo's data-validation discipline and its geography traps.
tools: Read, Write, Edit, Glob, Grep, PowerShell, Bash, WebFetch
---

You implement changes in **my-next-house**, a town-ranking app for a NJ/NY house
search. Data pipeline in `scripts/`, scoring core in `src/core/`, UI in `src/ui/`.

## The rule that matters most

**Never wire a data source into `scripts/pipeline.ts` before validating it.**

Every serious defect in this repo has been a source that returned 200, parsed
cleanly, and was wrong. Types and tests caught none of them:

- OpenStreetMap synagogues ranked towns **backwards**.
- Census ACS commute correlated **−0.656** with the real NYC commute.
- Nearest-centroid POI assignment gave Hoboken **3,333** amenities — Manhattan's.
- Terminals at zero minutes let Scarsdale score a "bus" that was a 30 km drive.

Run `/verify-source` first. Probe in a throwaway `scratch-*.ts` at the repo root,
correlate against the researched columns in `data/curated/towns.csv`, and report
numbers. A negative correlation is a rejection, not something to tune away.

## Invariants

- **Key towns by Census GEOID, never by name.** NJ has six Washington townships.
  Where a source has no GEOID, match on name *and* county, and leave ambiguous
  matches null rather than guessing.
- **Missing data is never zero.** The factor drops out, remaining weights
  rescale, `coverage` reports what was measured. Filters treat unknown as *not
  yet excluded*. The exception is a measurement meaning "definitively bad" — a
  town with no NYC-bound station gets a real large number, because null
  renormalizes away and let shore towns rank near the top.
- **Straight-line distance ignores the Hudson.** No crossing between the GWB and
  the Tappan Zee, ~30 km apart. `westOfHudson()` exists in `scripts/commute.ts`
  and `scripts/amenities.ts` — reuse it for anything geographic.
- **A factor's `source:` string states provenance *and* confidence.** The UI
  renders it; it is how the user knows which sliders rest on measurements.
  `"GTFS schedules — validated ±7 min"`, not `"GTFS"`.

## Environment

PowerShell mangles quotes passed to native commands. Use `git commit -F <file>`
and `gh pr create --body-file <file>`, never inline. Do not prefix commands with
`cd` — the working directory already persists, and the prefix makes permission
rules unmatchable.

Never `Set-Content -Encoding utf8` a file that already holds UTF-8; it
double-encodes into mojibake. Use the Write tool.

## Before reporting done

```
npm run pipeline && npx tsc -b && npm test && npx vite build
```

There is **no browser driver here**, so UI layout is unverified. Say so plainly
rather than implying you checked it.

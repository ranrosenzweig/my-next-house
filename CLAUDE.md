# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

---

# Project instructions — my-next-house

## 5. Validate a data source before building on it

**This is the highest-value rule in this repo.** Every serious defect here has
been a data source that loaded fine and was wrong. None were caught by tests,
types, or review — only by checking the numbers against something independent.

| Source | Looked fine | Actually |
|---|---|---|
| OpenStreetMap synagogues | 200 OK, real data | Ranked towns **backwards** (Jersey City 4, Livingston 1) |
| Census ACS mean commute | free, 100% coverage | Correlated **−0.656** with NYC commute; ranked Princeton fastest |
| Nearest-centroid POI join | plausible code | Hoboken got **3,333** amenities — Manhattan's |
| FBI/DCJS crime | complete, current | Median **18 violent incidents per 5 years**; unusable at town scale |
| Terminals as boardable stops | correct-looking | Scarsdale scored a "bus" commute that was a 30 km drive |

The check that caught all of these was the same: **score the 11 towns in
`data/curated/towns.csv` and compare against the researched columns.** That file
is ground truth. Use it.

Run `/verify-source` before wiring any new connector into `scripts/pipeline.ts`.

### What verification means here

Independent **data**, not a second opinion. A model reviewing its own reasoning
would have approved every failure above; correlating against the researched
figures rejected them in one step. Report numbers — correlation, coverage, mean
error — never "looks reasonable".

A **negative correlation is a rejection**, not a tuning problem.

## 6. Known traps

Hard-won; each cost real time more than once.

- **PowerShell mangles quotes passed to native commands.** `git commit -m @'…'@`
  breaks if the message contains double quotes; `gh pr create --body` breaks on
  em-dashes at line start. Always use `git commit -F <file>` and
  `gh pr create --body-file <file>`.
- **React's server renderer splits adjacent JSX expressions** with `<!-- -->`
  markers, fragmenting sentences like `{a} of {b} shown`. Build such strings as a
  single template literal. This has bitten three times.
- **Straight-line distance ignores the Hudson.** There is no crossing between the
  GWB and the Tappan Zee, ~30 km apart. Anything geographic must account for it;
  `westOfHudson()` exists in `scripts/commute.ts` and `scripts/amenities.ts`.
- **Town names are not unique.** NJ has six Washington townships. Join on Census
  **GEOID**, never on name. Where a source has no GEOID, resolve by name *and*
  county, and leave ambiguous matches null rather than guessing.
- **Never `Set-Content -Encoding utf8`** on a file already containing UTF-8 — it
  double-encodes and produces mojibake. Rewrite the file with the Write tool.

## 7. Missing data is never zero

A factor a town lacks is dropped and the remaining weights rescaled; `coverage`
reports how much was actually measured. Filters treat unknown as *not yet
excluded*, so gaps never masquerade as criteria.

The exception is a measurement that means "definitively bad": a town with no
NYC-bound station gets a real large number, not null, because null renormalizes
away and let Atlantic City shore towns rank near the top.

## 8. Verify before claiming done

`npm test` and `tsc` do not prove the app works. Before saying a change is done:

```
npm run pipeline      # data still builds
npx tsc -b            # types hold
npm test              # 100+ tests
npx vite build        # production build
npm run check:visual  # drives the real app in a real browser
```

`check:visual` drives your installed Edge or Chrome via `playwright-core` --
nothing is downloaded, and it skips with a clear message where no browser
exists. It asserts what only a browser knows: uniform row heights, no sideways
scroll, each tab rendering, state surviving a tab round trip, and a clean
console. It also leaves screenshots in `visual/` -- **look at them.**

It exists because three visual bugs shipped without it, the last a class
collision where `.cutoff.empty` inherited 40px of padding from the unrelated
`.empty` rule and doubled two row heights. The DOM was right, the class was
present, and 108 tests passed before and after. jsdom and happy-dom do no
layout, so the test suite cannot see this class of defect at all.

Where you genuinely cannot check something visually, say so plainly rather
than implying the UI was checked.

---
description: Commit, push and open a PR, avoiding the traps this repo has hit
argument-hint: [short description of the change]
allowed-tools: Bash(git:*), Bash(gh:*), Bash(npm:*), Bash(npx:*), Read, Write
---

## Task

Ship the current working tree as a PR. $ARGUMENTS

This differs from the generic `/commit-push-pr` in three ways that have each
cost real time here. Do not skip them.

## 1. Gate before committing

```
npm run pipeline    # the data still builds
npx tsc -b          # types hold
npm test            # full suite
npx vite build      # production build
```

If any fail, stop and report. Do not commit past a red gate.

## 2. Check where main actually is

**Twice now a PR has been merged before a follow-up commit was pushed**, leaving
the work stranded on a closed branch. Before committing:

```
git fetch origin --prune
git branch --show-current
gh pr list --state open --json number,headRefName
git log --oneline origin/main -3
```

- If the current branch's PR is **already merged**, branch fresh from
  `origin/main` rather than pushing into a closed PR.
- If HEAD is on `main`, branch first.
- Name the branch for the change: `feat/…` or `fix/…`.

## 3. Scan for secrets before anything leaves the machine

`.env` holds a live Census API key. Staging is not enough — check the diff:

```
git add -A
git diff --cached --name-only | Select-String -Pattern '(^|/)\.env$'
git diff --cached | Select-String -Pattern 'CENSUS_API_KEY\s*=\s*\S'
```

Abort on any hit. Also confirm nothing large slipped in — `data/cache/` holds an
89 MB ZHVI CSV and a 48 MB bus GTFS zip, and must stay ignored.

## 4. Write the message to a file, never inline

**PowerShell mangles quotes passed to native commands.** `git commit -m @'…'@`
splits into separate arguments if the message contains double quotes;
`gh pr create --body` breaks on an em-dash at the start of a line. Both have
happened.

Always:

```
git commit -F <message-file>
gh pr create --title "…" --base main --head <branch> --body-file <body-file>
```

Write those files to the scratchpad directory.

## 5. What the message should say

Record **why**, not what — the diff already shows what. The decisions worth
preserving here are the ones that look arbitrary later:

- Which alternative was rejected and on what evidence
  ("ACS commute correlated −0.656, ranking Princeton fastest").
- Which vintage or variant was chosen and why
  ("SY2017-18 over SY2020-21: COVID participation was uneven").
- Any bug the validation caught, with the mechanism.
- **Known limits, stated plainly** — including that UI layout is unverified,
  since there is no browser driver here.

End the commit with:

```
Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
```

End the PR body with:

```
🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

## 6. Confirm it landed

```
gh pr view <n> --json state,headRefName
gh pr diff <n> --name-only
```

Report the PR URL, the file list, and anything you could not verify.

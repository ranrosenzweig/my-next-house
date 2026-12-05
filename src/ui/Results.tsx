import { type FocusEvent, Fragment, memo, useEffect, useMemo, useRef, useState } from 'react';

import { formatFactor } from '../core/defaultConfig';
import { explainScore, FACTOR_FILTER, type Exclusions } from '../core/score';
import type { AppConfig, Measure, ScoredTown } from '../core/types';
import { THIN_COVERAGE } from './FactorWeights';
import { TownMap } from './TownMap';

const PAGE_SIZES = [10, 25, 50, 100] as const;

/** Which setting each exclusion is attributed to, in the words the UI uses. */
const FILTER_LABEL: Record<string, string> = {
  maxCommuteMinutes: 'max commute',
  minPopulation: 'min population',
  maxHomePrice: 'max home price',
  excludedGeoids: 'excluded towns',
  excludedCounties: 'excluded counties',
};

/**
 * A factor cutoff names the factor it came from, so "min schools" points at the
 * control that set it rather than at an opaque key.
 */
function filterLabel(key: string, config: AppConfig): string {
  if (!key.startsWith(FACTOR_FILTER)) return FILTER_LABEL[key] ?? key;
  const factor = key.slice(FACTOR_FILTER.length);
  return `min ${(config.factors[factor]?.short ?? config.factors[factor]?.label ?? factor).toLowerCase()}`;
}

type SortKey = 'town' | 'county' | 'score' | 'coverage' | string;

interface Props {
  towns: ScoredTown[];
  config: AppConfig;
  /** Towns the search filters removed before scoring. Null until data loads. */
  exclusions: Exclusions | null;
  /** The dataset size, before any filtering. */
  totalTowns: number;
  /** Persists the view arrangement; resets to page 1 unless setting the page. */
  onUi: (patch: Partial<AppConfig['ui']>) => void;
  onOpenSettings: () => void;
}

// Memoized: App re-renders on every slider step, and the table should redraw
// only when the deferred ranking it shows has actually changed.
export const Results = memo(function Results({
  towns,
  config,
  exclusions,
  totalTowns,
  onUi,
  onOpenSettings,
}: Props) {
  // Held in the config rather than in local state: switching tabs unmounts
  // this component, and losing the arrangement on every visit to Settings was
  // the complaint. `onUi` resets the page for anything that changes the rows.
  const { query, showUnranked, rowsPerPage, page } = config.ui;
  // Memoized: a fresh object each render busted the `sorted` memo below, which
  // handed the map a new array and made it rebuild every pin on any re-render
  // -- including the one a pin's own Enter key causes, which threw keyboard
  // focus back to the top of the page.
  const sort = useMemo(
    () => ({ key: config.ui.sortKey as SortKey, desc: config.ui.sortDesc }),
    [config.ui.sortKey, config.ui.sortDesc],
  );
  const setPage = (next: number) => onUi({ page: next });
  const factorKeys = Object.keys(config.factors);
  /**
   * Factors whose absence is news: weighted, and measured for most towns. A
   * gap in one of these is flagged; a gap in a thin factor (Jewish community,
   * 11 of ~312) is the norm, and warning on it lit nearly every row amber.
   * At weight 0 a gap moves no score, so it is not flagged either.
   */
  const commonKeys = useMemo(
    () =>
      factorKeys.filter(
        (key) =>
          config.factors[key]!.weight > 0 &&
          towns.length > 0 &&
          towns.filter((t) => Number.isFinite(t.values[key] ?? null)).length / towns.length >=
            THIN_COVERAGE,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [towns, config.factors],
  );

  // Which rows have their score breakdown open. Transient local state, not
  // persisted: this is exploration, not a saved preference, and a stale
  // expansion after a filter change would point at a row that may be gone.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggleRow = (geoid: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      next.has(geoid) ? next.delete(geoid) : next.add(geoid);
      return next;
    });

  // The town last clicked on the map, highlighted in the table. Transient, like
  // the expansion above: it is a pointer into the current view, not a saved
  // preference, so a filter change that drops the town simply un-highlights it.
  const [selectedGeoid, setSelectedGeoid] = useState<string | null>(null);
  const selectedRowRef = useRef<HTMLTableRowElement | null>(null);

  // Set by TownMap; called on row hover to preview that town on the map. A ref,
  // not state, so hovering rows never re-renders the table. Off when the display
  // setting is disabled.
  const hoverMap = useRef<(geoid: string | null) => void>(() => {});
  const hoverSyncMap = config.ui.hoverSyncMap;

  /**
   * Rank is fixed to the score order, not the current sort. Sorting by price
   * and seeing 1, 2, 3 would say nothing; seeing "#47" against a cheap town
   * says where it actually stands.
   */
  const rankByGeoid = useMemo(() => {
    const map = new Map<string, number>();
    towns.filter((t) => t.ranked).forEach((t, i) => map.set(t.geoid, i + 1));
    return map;
  }, [towns]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return towns.filter(
      (t) =>
        (showUnranked || t.ranked) &&
        (!q || t.town.toLowerCase().includes(q) || (t.county ?? '').toLowerCase().includes(q)),
    );
  }, [towns, query, showUnranked]);

  const sorted = useMemo(() => {
    const dir = sort.desc ? -1 : 1;
    const value = (t: ScoredTown): string | number | null => {
      if (sort.key === 'town') return t.town;
      if (sort.key === 'county') return t.county;
      if (sort.key === 'score') return t.score;
      if (sort.key === 'coverage') return t.coverage;
      return t.values[sort.key] ?? null;
    };
    return [...filtered].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      // Unknowns sort last regardless of direction -- a gap is not a low value.
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv) * dir;
      return ((av as number) - (bv as number)) * dir;
    });
  }, [filtered, sort]);

  const rankedCount = towns.filter((t) => t.ranked).length;
  const hiddenCount = towns.length - rankedCount;

  // Clamp on read: a filter that shrinks the results must not strand you on a
  // page that no longer exists.
  const totalPages = Math.max(1, Math.ceil(sorted.length / rowsPerPage));
  const currentPage = Math.min(page, totalPages);
  const firstRow = (currentPage - 1) * rowsPerPage;
  const shown = sorted.slice(firstRow, firstRow + rowsPerPage);

  const toggleSort = (key: SortKey) =>
    onUi(
      sort.key === key
        ? { sortKey: key, sortDesc: !sort.desc }
        : { sortKey: key, sortDesc: true },
    );

  // Clicking a pin highlights its row, paging to it if it sits on another page.
  // The town is always in `sorted` -- the map plots that same filtered set.
  const selectFromMap = (geoid: string) => {
    setSelectedGeoid(geoid);
    const idx = sorted.findIndex((t) => t.geoid === geoid);
    if (idx < 0) return;
    const targetPage = Math.floor(idx / rowsPerPage) + 1;
    if (targetPage !== currentPage) setPage(targetPage);
  };

  // Bring the highlighted row into view once it is on the shown page. Keyed on
  // the page too, so a page jump scrolls after the row has actually rendered.
  useEffect(() => {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    selectedRowRef.current?.scrollIntoView?.({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  }, [selectedGeoid, currentPage]);

  // The highlight is a momentary "here it is", not a persistent selection: clear
  // it 3s after the click so the table returns to its resting state on its own.
  useEffect(() => {
    if (!selectedGeoid) return;
    const timer = setTimeout(() => setSelectedGeoid(null), 3000);
    return () => clearTimeout(timer);
  }, [selectedGeoid]);

  // Escape closes an open research note without moving focus or the pointer
  // (WCAG 1.4.13). Listened for on the document because a note opened by
  // hovering has no focus to receive the key. Hovering or focusing it again
  // brings it back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      for (const el of document.querySelectorAll<HTMLElement>('.has-note:hover, .has-note:focus-visible'))
        el.dataset.dismissed = '';
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      {/* The filters sit above the map because they govern it too: the map plots
          the same filtered, sorted set the table lists, so a search or a
          coverage toggle re-plots the pins as well as the rows below. */}
      <div className="panel map-panel">
        <div className="controls">
          <input
            type="search"
            placeholder="Search town or county…"
            value={query}
            onChange={(e) => onUi({ query: e.target.value })}
            aria-label="Search towns"
          />
          <label>
            <input
              type="checkbox"
              checked={showUnranked}
              onChange={(e) => onUi({ showUnranked: e.target.checked })}
            />
            Show low-coverage towns
          </label>
          <div className="spacer" />
          <label className="page-size">
            Show
            <select
              value={rowsPerPage}
              onChange={(e) => onUi({ rowsPerPage: Number(e.target.value) })}
              aria-label="Show how many towns on the map and per table page"
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {/* A status region, so a screen reader hears the count change as the
              search narrows -- otherwise typing gives no feedback at all. */}
          <div className="count" role="status">
            {filtered.length.toLocaleString()} shown · {rankedCount.toLocaleString()} scored
          </div>
        </div>

        {/* The exclusion and coverage callouts sit with the filters that cause
            them, above the map, so what shaped this set is stated before the
            set is shown. */}
        {exclusions && exclusions.total > 0 && (
          <FilterNote
            exclusions={exclusions}
            totalTowns={totalTowns}
            config={config}
            onOpenSettings={onOpenSettings}
          />
        )}

        {!showUnranked && hiddenCount > 0 && (
          <p className="hidden-note">
            <strong>{hiddenCount.toLocaleString()}</strong>
            {` ${hiddenCount === 1 ? 'town is' : 'towns are'} hidden — thinner data than the ${Math.round(
              config.search.minCoverage * 100,
            )}% coverage floor. `}
            <button
              className="linky"
              onClick={() => onUi({ showUnranked: true })}
            >
              Show them
            </button>
          </p>
        )}

        <TownMap
          towns={sorted}
          limit={rowsPerPage}
          onSelect={selectFromMap}
          hoverRef={hoverMap}
        />
      </div>

      <div className="panel">
        {towns.length > 0 && (
          // One template literal: adjacent JSX expressions get split by comment
          // markers in the server renderer, fragmenting the sentence.
          <p className="score-note">
            {/* Said here, in text, rather than only in `title`s: a tooltip
                never shows on a touch screen or to a keyboard. */}
            {`Scores are relative. Each town is ranked against the ${towns.length.toLocaleString()} that match your filters, so 10 is the best of these — not an absolute rating. Change a filter or a cutoff and every score moves. Under each score is how much of your weighting was measured for that town. A flag such as “no price” names a factor most towns have but this one lacks: it is left out of that score, and a town missing its price or commute is not excluded by those filters.`}
          </p>
        )}

        {shown.length === 0 ? (
          <div className="empty">
            No towns match.{' '}
            {!showUnranked &&
              'Only towns with enough measured data are scored — tick “show low-coverage towns” to see the rest.'}
          </div>
        ) : (
          <div className="table-wrap" onFocus={revealPastSticky}>
            <table>
              <colgroup>
                <col className="c-rank" />
                <col className="c-town" />
                <col className="c-county" />
                <col className="c-score" />
                {factorKeys.map((key) => (
                  <col key={key} className="c-factor" />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th className="rank-col" title="Rank by score">#</th>
                  <Th label="Town" sortKey="town" sort={sort} onSort={toggleSort} />
                  <Th label="County" sortKey="county" sort={sort} onSort={toggleSort} />
                  <Th
                    label="Score"
                    title="Weighted average of each factor's percentile rank among the towns matching your filters — not an absolute rating. The line beneath is the share of your weight actually measured for that town."
                    sortKey="score"
                    sort={sort}
                    onSort={toggleSort}
                    numeric
                  />
                  {factorKeys.map((key) => (
                    <Th
                      key={key}
                      label={config.factors[key]!.short ?? config.factors[key]!.label}
                      title={config.factors[key]!.label}
                      sortKey={key}
                      sort={sort}
                      onSort={toggleSort}
                      numeric
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((t) => {
                  const open = expanded.has(t.geoid);
                  const selected = t.geoid === selectedGeoid;
                  return (
                    <Fragment key={t.geoid}>
                      <tr
                        ref={selected ? selectedRowRef : undefined}
                        className={
                          `${t.ranked ? '' : 'unranked'}${selected ? ' selected' : ''}`.trim() ||
                          undefined
                        }
                        onMouseEnter={hoverSyncMap ? () => hoverMap.current(t.geoid) : undefined}
                        onMouseLeave={hoverSyncMap ? () => hoverMap.current(null) : undefined}
                      >
                        <td className="rank-col">{rankByGeoid.get(t.geoid) ?? '—'}</td>
                        <td className="town-cell">
                          {/* The town name toggles its score breakdown; a
                              curated note, when present, sits behind its own
                              focusable control so both stay keyboard-reachable. */}
                          <button
                            type="button"
                            className="town-toggle"
                            aria-expanded={open}
                            aria-controls={`why-${t.geoid}`}
                            onClick={() => toggleRow(t.geoid)}
                            disabled={t.score === null}
                          >
                            <span className="town-caret" aria-hidden="true">
                              {open ? '▾' : '▸'}
                            </span>
                            {t.town}
                          </button>
                          {t.notes && (
                            // The aria-label replaces the button's content as
                            // its name, so the note is wired back in as the
                            // description or a screen reader never reads it.
                            <button
                              type="button"
                              className="has-note"
                              aria-label={`Note on ${t.town}`}
                              aria-describedby={`note-${t.geoid}`}
                              onMouseEnter={reopenNote}
                              onFocus={reopenNote}
                            >
                              <span aria-hidden="true">ⓘ</span>
                              <span className="note-pop" role="tooltip" id={`note-${t.geoid}`}>
                                {t.notes}
                              </span>
                            </button>
                          )}
                          <span className="state-tag">{t.state}</span>
                          {/* Phones only: the County column collapses there,
                              and a county search must show why a row matched. */}
                          {t.county && <span className="town-county">{t.county.replace(/ County$/, '')}</span>}
                        </td>
                        <td className="county-cell">{t.county?.replace(/ County$/, '') ?? '—'}</td>
                        <td>
                          <ScoreMeter score={t.score} />
                          {/* Beside the score rather than in a last column: a
                              phone never scrolled that far, and a #1 ranked
                              without its price read as confident as one with. */}
                          <div className="score-sub">
                            {(() => {
                              const gaps = commonKeys.filter(
                                (key) => !Number.isFinite(t.values[key] ?? null),
                              );
                              return (
                                <>
                                  <Coverage value={t.coverage} warn={gaps.length > 0} />
                                  {gaps.map((key) => (
                                    <span key={key} className="flag" title={gapTitle(key, config)}>
                                      {`no ${(config.factors[key]!.short ?? config.factors[key]!.label).toLowerCase()}`}
                                    </span>
                                  ))}
                                </>
                              );
                            })()}
                          </div>
                        </td>
                        {factorKeys.map((key) => (
                          <td key={key} className="numeric">
                            <FactorCell
                              text={`${key === 'median_home_price' && t.price_source === 'acs' ? '≈' : ''}${formatFactor(key, t.values[key] ?? null)}`}
                              strength={t.normalized[key] ?? null}
                            />
                          </td>
                        ))}
                      </tr>
                      {open && (
                        <tr className="why-row">
                          <td />
                          <td id={`why-${t.geoid}`} colSpan={factorKeys.length + 3}>
                            <ScoreBreakdown town={t} config={config} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {sorted.length > 0 && (
          <Pager
            page={currentPage}
            totalPages={totalPages}
            firstRow={firstRow}
            shownRows={shown.length}
            totalRows={sorted.length}
            onPage={setPage}
          />
        )}
      </div>
    </>
  );
});

/** Undoes an Escape dismissal once the note is pointed at or focused afresh. */
const reopenNote = (e: { currentTarget: HTMLElement }) => {
  delete e.currentTarget.dataset.dismissed;
};

/**
 * Keeps a focused header clear of the sticky rank and town columns.
 *
 * The browser scrolls focus into the scroll box, not out from under a sticky
 * cell, so tabbing back across the sort headers at 375px left each one fully
 * hidden behind "Town" (WCAG 2.4.11). `scroll-padding` covered forward Tab
 * only: an element already inside the box is not scrolled at all.
 */
function revealPastSticky(e: FocusEvent<HTMLDivElement>) {
  const sticky = e.currentTarget.querySelector('thead th:nth-child(2)');
  const cell = e.target.closest('th, td');
  // The town toggles and notes ride in the sticky cells themselves.
  if (!sticky || !cell || getComputedStyle(cell).position === 'sticky') return;
  // +6 keeps the 2px focus ring and its 2px offset in view too.
  const hidden = sticky.getBoundingClientRect().right - e.target.getBoundingClientRect().left + 6;
  if (hidden > 0) e.currentTarget.scrollLeft -= hidden;
}

/**
 * Where the filtered-out towns went.
 *
 * The counts are "relaxing this alone returns N", not "N fail this filter".
 * The latter overlap heavily -- on the default settings 1,410 towns fail the
 * commute limit and 1,118 fail population, against 1,538 excluded in total --
 * so listing them as a breakdown would read as additive when two thirds are
 * not. The remainder failing several filters is stated rather than dropped, so
 * the parts visibly account for the whole.
 */
function FilterNote({
  exclusions,
  totalTowns,
  config,
  onOpenSettings,
}: {
  exclusions: Exclusions;
  totalTowns: number;
  config: AppConfig;
  onOpenSettings: () => void;
}) {
  const single = Object.entries(exclusions.soleCause)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const multiple = exclusions.total - single.reduce((sum, [, n]) => sum + n, 0);

  // One template literal, not adjacent JSX expressions: the server renderer
  // splits those with <!-- --> markers, fragmenting the sentence mid-clause.
  const prose =
    ` of ${totalTowns.toLocaleString()} towns are excluded by your search filters.` +
    (single.length > 0
      ? ` Relaxing one alone would return ${single
          .map(([key, n]) => `${n.toLocaleString()} (${filterLabel(key, config)})`)
          .join(', ')}.`
      : '') +
    (multiple > 0 ? ` The other ${multiple.toLocaleString()} fail more than one.` : '') +
    ' ';

  return (
    <p className="filter-note">
      <strong>{exclusions.total.toLocaleString()}</strong>
      {prose}
      <button className="linky" onClick={onOpenSettings}>
        Adjust filters
      </button>
    </p>
  );
}

/**
 * Why a town scores what it does: the factors that built the number, each
 * with its rank strength, its renormalized share of the weight, and the points
 * it puts into the score. The points sum to the score by construction. Missing
 * factors are named as dropped, not shown as zero -- the same honesty the
 * ranking itself keeps.
 */
function ScoreBreakdown({ town, config }: { town: ScoredTown; config: AppConfig }) {
  const { contributions, missing } = explainScore(town, config.factors);
  const label = (key: string) => config.factors[key]?.label ?? key;

  return (
    <div className="why">
      <div className="why-head">
        {`Why ${town.town} scores ${town.score?.toFixed(2)} — each factor's rank, your weight on it, and the points it adds`}
      </div>
      <ul className="why-list">
        {contributions.map((c) => (
          <li key={c.key}>
            <span className="why-name">{label(c.key)}</span>
            <span className="why-strength">
              <span className="factor-bar" aria-hidden="true">
                <span
                  className="factor-bar-fill"
                  style={{ width: `${Math.max(2, c.normalized * 10)}%` }}
                />
              </span>
              <span className="why-norm">{c.normalized.toFixed(1)}</span>
            </span>
            <span className="why-share">{`${Math.round(c.share * 100)}% of weight`}</span>
            <span className="why-points">{`+${c.points.toFixed(2)}`}</span>
          </li>
        ))}
        {contributions.length > 0 && (
          <li className="why-total">
            <span className="why-name">Score</span>
            <span />
            <span />
            <span className="why-points">{town.score?.toFixed(2)}</span>
          </li>
        )}
      </ul>
      {missing.length > 0 && (
        <div className="why-missing">
          {`No data, so dropped and the weight rescaled: ${missing.map(label).join(', ')}.`}
        </div>
      )}
    </div>
  );
}

function Pager({
  page,
  totalPages,
  firstRow,
  shownRows,
  totalRows,
  onPage,
}: {
  page: number;
  totalPages: number;
  firstRow: number;
  shownRows: number;
  totalRows: number;
  onPage: (page: number) => void;
}) {
  const atStart = page <= 1;
  const atEnd = page >= totalPages;

  // aria-disabled, not disabled: paging to the last page by keyboard disabled
  // the focused Next button, and a disabled element drops focus to <body>
  // (WCAG 2.4.3). An aria-disabled one keeps focus and is still announced
  // as unavailable.
  return (
    <nav className="pager" aria-label="Results pages">
      <span className="pager-range">
        {`${(firstRow + 1).toLocaleString()}–${(firstRow + shownRows).toLocaleString()} of ${totalRows.toLocaleString()}`}
      </span>
      <span className="spacer" />
      {totalPages > 1 && (
        <>
          <button onClick={() => !atStart && onPage(1)} aria-disabled={atStart} aria-label="First page">
            «
          </button>
          <button onClick={() => !atStart && onPage(page - 1)} aria-disabled={atStart} aria-label="Previous page">
            ‹
          </button>
          <span className="pager-count">
            {`Page ${page.toLocaleString()} of ${totalPages.toLocaleString()}`}
          </span>
          <button onClick={() => !atEnd && onPage(page + 1)} aria-disabled={atEnd} aria-label="Next page">
            ›
          </button>
          <button onClick={() => !atEnd && onPage(totalPages)} aria-disabled={atEnd} aria-label="Last page">
            »
          </button>
        </>
      )}
    </nav>
  );
}

function Th({
  label,
  title,
  sortKey,
  sort,
  onSort,
  numeric,
}: {
  label: string;
  title?: string;
  sortKey: SortKey;
  sort: { key: SortKey; desc: boolean };
  onSort: (key: SortKey) => void;
  numeric?: boolean;
}) {
  const active = sort.key === sortKey;
  return (
    <th
      className={numeric ? 'numeric' : undefined}
      title={title}
      aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'}
    >
      {/*
        A real button, not a click handler on the th: sorting was reachable
        only by mouse, so keyboard users could not reorder the table at all.
        The button carries the label so focus lands on the words being acted on.
      */}
      <button type="button" className="sort-button" onClick={() => onSort(sortKey)}>
        {label}
        <span className={`sort-caret${active ? ' on' : ''}`} aria-hidden="true">
          {active ? (sort.desc ? '▾' : '▴') : '▾'}
        </span>
      </button>
    </th>
  );
}

/**
 * Raw value plus a bar of its *normalized* strength.
 *
 * The bar reads the 0-10 percentile score the ranking actually uses, not the
 * raw number scaled against an arbitrary maximum. That makes "$883k" and
 * "42 min" comparable at a glance despite sharing no units.
 */
function FactorCell({ text, strength }: { text: string; strength: Measure }) {
  return (
    <div className="factor-cell">
      <span className="factor-value">{text}</span>
      <span className="factor-bar" aria-hidden="true">
        {strength !== null && (
          <span className="factor-bar-fill" style={{ width: `${Math.max(2, strength * 10)}%` }} />
        )}
      </span>
    </div>
  );
}

/** Length carries the magnitude; the hue is constant so it encodes nothing twice. */
function ScoreMeter({ score }: { score: number | null }) {
  if (score === null) return <span className="meter-value">—</span>;
  return (
    <div className="meter">
      {/* "of 10" alone reads as an absolute mark; the scale is a rank. */}
      <div
        className="meter-track"
        role="img"
        aria-label={`Score ${score.toFixed(2)} of 10, ranked against the matching towns`}
      >
        <div
          className="meter-fill"
          style={{ width: `${Math.max(0, Math.min(100, score * 10))}%` }}
        />
      </div>
      <span className="meter-value">{score.toFixed(2)}</span>
    </div>
  );
}

/** Search filters a town with no figure is kept by, not excluded by. */
const ESCAPES_FILTER: Record<string, string> = {
  median_home_price: 'max-price',
  commute_minutes: 'max-commute',
};

/** Why a flagged gap matters, including the filter it slips past. */
function gapTitle(key: string, config: AppConfig): string {
  const label = (config.factors[key]?.label ?? key).toLowerCase();
  const filter = ESCAPES_FILTER[key];
  return (
    `No ${label} figure for this town: it is left out of its score` +
    (filter ? `, and the ${filter} filter cannot exclude it` : '')
  );
}

/**
 * Glyph plus number, never color alone. Amber only when `warn` -- a factor
 * most towns have is missing, which the flags beside it then name.
 */
function Coverage({ value, warn }: { value: number; warn: boolean }) {
  const full = value >= 0.999;
  return (
    <span className={`coverage ${full ? 'full' : 'partial'}${warn ? ' warn' : ''}`}>
      <span className="dot" aria-hidden="true">
        {full ? '●' : '◐'}
      </span>
      {/* One literal: "measured" names the figure now that no column header does. */}
      {`${Math.round(value * 100)}% measured`}
    </span>
  );
}

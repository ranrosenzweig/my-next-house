import { type KeyboardEvent, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';

import { applyCommuteModes, explainExclusions, rankTowns } from '../core/score';
import type { Town } from '../core/types';
import { FactorWeights } from './FactorWeights';
import { Glossary } from './Glossary';
import { Results } from './Results';
import { Settings } from './Settings';
import { useConfig } from './useConfig';

interface Dataset {
  generated: string;
  towns: Town[];
}

type Tab = 'results' | 'glossary' | 'settings';

const TABS: [Tab, string][] = [
  ['results', 'Results'],
  ['glossary', 'Glossary'],
  ['settings', 'Settings'],
];

/**
 * Copies the current URL, which `useConfig` keeps as a snapshot of the search.
 * The link carries the weights, cutoffs, and filters -- not who is browsing --
 * so a partner opens the same ranking.
 */
function ShareLink() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard needs a secure context (https or localhost); if it is denied
      // the URL is still shareable straight from the address bar.
      setCopied(false);
    }
  };
  return (
    <button className="share-link" onClick={copy} aria-live="polite">
      {copied ? 'Link copied' : 'Copy share link'}
    </button>
  );
}

export function App() {
  const {
    config, setWeight, setMin, setTarget, setSearch, setUi, setCommuteModes, reset, profileActions,
  } = useConfig();
  const [tab, setTab] = useState<Tab>('results');
  const [data, setData] = useState<Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onTabKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const i = TABS.findIndex(([id]) => id === tab);
    const next = TABS[(i + step + TABS.length) % TABS.length]![0];
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  useEffect(() => {
    fetch('/data/towns.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);

  // The sliders follow `config` at once; everything that re-ranks reads these
  // deferred copies, which React renders after the slider has painted and
  // abandons if the next drag step arrives first. Redrawing the table and map
  // is most of a weight change's cost, and it no longer blocks the thumb.
  const search = useDeferredValue(config.search);
  const factors = useDeferredValue(config.factors);
  const view = useMemo(() => ({ ...config, search, factors }), [config.ui, search, factors]);

  // Modes collapse to a single commute figure before scoring. Its own memo
  // because both consumers below need it and it only depends on the modes: it
  // ran twice per weight change when each did its own pass, which is a second
  // sweep of 1,850 towns for a result that had not changed.
  const withModes = useMemo(
    () => (data ? applyCommuteModes(data.towns, search.commuteModes) : []),
    [data, search.commuteModes],
  );

  // Scoring runs here, in the browser, so a weight or mode change re-ranks
  // immediately.
  //
  // Keyed on the two slices the scorer actually reads -- `activeFilters` takes
  // `search` and `factors`, `composite` takes `factors`, and neither touches
  // `ui`. Keyed on the whole config, sorting a column or turning a page re-ran
  // the scorer over 1,850 towns and handed back a new object for every one of
  // them, which also defeated the row memo downstream: browsing paid the price
  // of re-scoring. Anything the scorer starts reading from `ui` has to be added
  // here.
  const ranked = useMemo(
    () => rankTowns(withModes, view),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [withModes, search, factors],
  );

  // Attributed against the same pre-filter set the ranking starts from, so the
  // callout's total and the table's count reconcile. Same slices, same reason.
  const exclusions = useMemo(
    () => (data ? explainExclusions(withModes, view) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, withModes, search, factors],
  );

  // Stable, so the memoized Results is not re-rendered just for a new arrow.
  const openSettings = useCallback(() => setTab('settings'), []);

  return (
    <div className="app">
      <header className="masthead">
        <div>
          <h1>my-next-house</h1>
          <div className="sub">
            Town finder for NJ &amp; NY — ranked on your weights
          </div>
        </div>
        {data && (
          <div className="masthead-meta">
            <ShareLink />
            <div className="count">
              {data.towns.length.toLocaleString()} towns · data{' '}
              {new Date(data.generated).toLocaleDateString()}
            </div>
          </div>
        )}
      </header>

      {/* ARIA tabs pattern: arrow keys move between tabs and only the selected
          one is in the Tab order, which is what a screen reader announcing
          "tab, 1 of 3" leads its user to expect. */}
      <nav className="tabs" role="tablist" onKeyDown={onTabKey}>
        {TABS.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            id={`tab-${id}`}
            aria-controls={`panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      {/* The landmark screen-reader users jump to; the masthead and tabs
          above it are navigation, not content (WCAG 1.3.1, 2.4.1). */}
      <main>
        {error && (
          <div className="panel">
            <div className="empty">
              Could not load <code>/data/towns.json</code> — {error}.
              <br />
              Run <code>npm run pipeline</code> to build it.
            </div>
          </div>
        )}

        {!error && !data && (
          <div className="panel">
            <div className="empty">Loading towns…</div>
          </div>
        )}

        {/* Hidden rather than unmounted, alone among the three. Unmounting it took
            the Leaflet map with it, so every return from Settings rebuilt the map
            from scratch -- tile layer, 50 markers, fitBounds -- which measured
            ~600ms of a ~1s tab switch on a mid-range phone, and lost wherever the
            map had been panned to. The other two tabs are cheap and stay
            conditional, so this costs one hidden subtree, not three. */}
        {data && (
          <div
            role="tabpanel"
            id="panel-results"
            aria-labelledby="tab-results"
            hidden={tab !== 'results'}
          >
            <FactorWeights
              config={config}
              towns={ranked}
              onWeight={setWeight}
              onMin={setMin}
              onUi={setUi}
              onCommuteModes={setCommuteModes}
              profileActions={profileActions}
            />
            <Results
              towns={ranked}
              config={view}
              exclusions={exclusions}
              totalTowns={data.towns.length}
              onUi={setUi}
              onOpenSettings={openSettings}
            />
          </div>
        )}
        {/* Given the ranked set, so coverage and the peer count are the real ones
            the scorer used rather than a description of them. */}
        {data && tab === 'glossary' && (
          <div role="tabpanel" id="panel-glossary" aria-labelledby="tab-glossary">
            <Glossary config={config} towns={ranked} />
          </div>
        )}
        {data && tab === 'settings' && (
          <div role="tabpanel" id="panel-settings" aria-labelledby="tab-settings">
            <Settings
              config={config}
              towns={data.towns}
              onTarget={setTarget}
              onSearch={setSearch}
              onUi={setUi}
              onReset={reset}
            />
          </div>
        )}
      </main>
    </div>
  );
}

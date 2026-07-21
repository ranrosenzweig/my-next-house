import { useEffect, useMemo, useState } from 'react';

import { applyCommuteModes, explainExclusions, rankTowns } from '../core/score';
import type { Town } from '../core/types';
import { Glossary } from './Glossary';
import { Results } from './Results';
import { Settings } from './Settings';
import { useConfig } from './useConfig';

interface Dataset {
  generated: string;
  towns: Town[];
}

type Tab = 'results' | 'glossary' | 'settings';

export function App() {
  const { config, setWeight, setMin, setTarget, setSearch, setUi, setCommuteModes, reset } =
    useConfig();
  const [tab, setTab] = useState<Tab>('results');
  const [data, setData] = useState<Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/data/towns.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);

  // Scoring runs here, in the browser, so a weight or mode change re-ranks
  // immediately. Modes collapse to a single commute figure before scoring.
  const ranked = useMemo(
    () => (data ? rankTowns(applyCommuteModes(data.towns, config.search.commuteModes), config) : []),
    [data, config],
  );

  // Attributed against the same pre-filter set the ranking starts from, so the
  // callout's total and the table's count reconcile.
  const exclusions = useMemo(
    () =>
      data
        ? explainExclusions(applyCommuteModes(data.towns, config.search.commuteModes), config)
        : null,
    [data, config],
  );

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
          <div className="count">
            {data.towns.length.toLocaleString()} towns · data{' '}
            {new Date(data.generated).toLocaleDateString()}
          </div>
        )}
      </header>

      <nav className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'results'} onClick={() => setTab('results')}>
          Results
        </button>
        <button role="tab" aria-selected={tab === 'glossary'} onClick={() => setTab('glossary')}>
          Glossary
        </button>
        <button role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
          Settings
        </button>
      </nav>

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

      {data && tab === 'results' && (
        <Results
          towns={ranked}
          config={config}
          exclusions={exclusions}
          totalTowns={data.towns.length}
          onWeight={setWeight}
          onMin={setMin}
          onUi={setUi}
          onCommuteModes={setCommuteModes}
          onOpenSettings={() => setTab('settings')}
        />
      )}
      {/* Given the ranked set, so coverage and the peer count are the real ones
          the scorer used rather than a description of them. */}
      {data && tab === 'glossary' && <Glossary config={config} towns={ranked} />}
      {data && tab === 'settings' && (
        <Settings
          config={config}
          towns={data.towns}
          onTarget={setTarget}
          onSearch={setSearch}
          onReset={reset}
        />
      )}
    </div>
  );
}

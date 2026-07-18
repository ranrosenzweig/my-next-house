import { useMemo, useState } from 'react';

import { formatFactor } from '../core/defaultConfig';
import type { AppConfig, ScoredTown } from '../core/types';
import { FactorWeights } from './FactorWeights';
import { TownMap } from './TownMap';

/** Rendering every one of ~1,850 towns costs more than it informs. */
const DISPLAY_CAP = 200;

interface Props {
  towns: ScoredTown[];
  config: AppConfig;
  onWeight: (key: string, weight: number) => void;
}

export function Results({ towns, config, onWeight }: Props) {
  const [query, setQuery] = useState('');
  const [showUnranked, setShowUnranked] = useState(false);
  const factorKeys = Object.keys(config.factors);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return towns.filter(
      (t) => (showUnranked || t.ranked) && (!q || t.town.toLowerCase().includes(q)),
    );
  }, [towns, query, showUnranked]);

  const shown = filtered.slice(0, DISPLAY_CAP);
  const rankedCount = towns.filter((t) => t.ranked).length;

  return (
    <>
      <FactorWeights config={config} onWeight={onWeight} />

      <div className="panel map-panel">
        <TownMap towns={filtered} />
      </div>

      <div className="panel">
        <div className="controls">
          <input
            type="search"
            placeholder="Search towns…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search towns"
          />
          <label>
            <input
              type="checkbox"
              checked={showUnranked}
              onChange={(e) => setShowUnranked(e.target.checked)}
            />
            Show low-coverage towns
          </label>
          <div className="spacer" />
          <div className="count">
            {filtered.length.toLocaleString()} shown · {rankedCount.toLocaleString()} scored
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="empty">
            No towns match.{' '}
            {!showUnranked &&
              'Only towns with enough measured data are scored — tick “show low-coverage towns” to see the rest.'}
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="rank-col" />
                  <th>Town</th>
                  <th>Score</th>
                  {factorKeys.map((key) => (
                    <th key={key} className="numeric">
                      {config.factors[key]!.label}
                    </th>
                  ))}
                  <th className="numeric">Coverage</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((t, i) => (
                  <tr key={t.geoid} className={t.ranked ? undefined : 'unranked'}>
                    <td className="rank-col">{t.ranked ? i + 1 : '—'}</td>
                    <td className="town-cell">
                      {t.town}
                      <span className="state-tag">{t.state}</span>
                    </td>
                    <td>
                      <ScoreMeter score={t.score} />
                    </td>
                    {factorKeys.map((key) => (
                      <td key={key} className="numeric">
                        {formatFactor(key, t.values[key] ?? null)}
                      </td>
                    ))}
                    <td className="numeric">
                      <Coverage value={t.coverage} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filtered.length > DISPLAY_CAP && (
          <p className="note">
            Showing the top {DISPLAY_CAP} of {filtered.length.toLocaleString()}. Narrow the search
            or tighten the filters in Settings.
          </p>
        )}
      </div>
    </>
  );
}

/** Length carries the magnitude; the hue is constant so it encodes nothing twice. */
function ScoreMeter({ score }: { score: number | null }) {
  if (score === null) return <span className="meter-value">—</span>;
  return (
    <div className="meter">
      <div className="meter-track" role="img" aria-label={`Score ${score.toFixed(2)} out of 10`}>
        <div
          className="meter-fill"
          style={{ width: `${Math.max(0, Math.min(100, score * 10))}%` }}
        />
      </div>
      <span className="meter-value">{score.toFixed(2)}</span>
    </div>
  );
}

/** Glyph plus number — never color alone. */
function Coverage({ value }: { value: number }) {
  const full = value >= 0.999;
  return (
    <span className={`coverage ${full ? 'full' : 'partial'}`}>
      <span className="dot" aria-hidden="true">
        {full ? '●' : '◐'}
      </span>
      {Math.round(value * 100)}%
    </span>
  );
}

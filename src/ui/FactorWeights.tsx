import { COMMUTE_SOURCE } from '../core/defaultConfig';
import type { AppConfig, CommuteMode, ScoredTown } from '../core/types';
import { COMMUTE_MODES } from '../core/types';

/**
 * Below this share of the candidate set a factor cannot meaningfully order it,
 * whatever its weight. `jewish_community` is measured for 11 of ~312 towns --
 * dragging it to maximum leaves the top of the ranking untouched, and without
 * this the only visible explanation was the word "curated".
 */
const THIN_COVERAGE = 0.25;

interface Props {
  config: AppConfig;
  /** The scored set, for per-factor coverage. Post-filter: what is actually ranked. */
  towns: ScoredTown[];
  onWeight: (key: string, weight: number) => void;
  onCommuteModes: (modes: CommuteMode[]) => void;
}

/** Weight sliders. Lives on the results page so the effect is visible as you drag. */
export function FactorWeights({ config, towns, onWeight, onCommuteModes }: Props) {
  const entries = Object.entries(config.factors);
  const totalWeight = entries.reduce((sum, [, spec]) => sum + spec.weight, 0);
  const active = entries.filter(([, spec]) => spec.weight > 0).length;
  const selected = config.search.commuteModes;

  /**
   * Counted against the towns being ranked, not the whole dataset: a factor can
   * be complete nationally and absent from everything your filters left.
   */
  const measured = (key: string) =>
    towns.filter((t) => Number.isFinite(t.values[key] ?? null)).length;

  const toggleMode = (mode: CommuteMode) => {
    const next = selected.includes(mode)
      ? selected.filter((m) => m !== mode)
      : [...COMMUTE_MODES].filter((m) => m === mode || selected.includes(m));
    // Deselecting the last mode would leave the factor unscoreable everywhere.
    if (next.length > 0) onCommuteModes(next);
  };

  return (
    <details className="weights" open>
      <summary>
        <span className="summary-title">Factor weights</span>
        <span className="summary-meta">
          {active} of {entries.length} active
        </span>
      </summary>

      <div className="weights-body">
        <p className="note">
          Weights are relative — only their ratio matters. Set one to zero to drop it. Results
          re-rank as you drag.
        </p>

        <div className="settings-grid">
          {entries.map(([key, spec]) => {
            const n = measured(key);
            const share = towns.length > 0 ? n / towns.length : null;
            // Only a problem where the weight is actually being applied.
            const thin = share !== null && share < THIN_COVERAGE && spec.weight > 0;
            return (
              <div key={key}>
                <div className="factor-row">
                  <div className="meta">
                    <span className="name">{spec.label}</span>
                    <span className="source">{spec.source}</span>
                    {share !== null && (
                      // "only" carries the warning in the text -- the colour is
                      // reinforcement, never the sole signal.
                      <span className={`factor-measured${thin ? ' thin' : ''}`}>
                        {`measured for ${thin ? 'only ' : ''}${n.toLocaleString()} of ${towns.length.toLocaleString()} towns`}
                      </span>
                    )}
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={5}
                    step={0.5}
                    value={spec.weight}
                    onChange={(e) => onWeight(key, Number(e.target.value))}
                    aria-label={`${spec.label} weight`}
                  />
                  <div className="weight-out">
                    {spec.weight.toFixed(1)}
                    <div className="share">
                      {totalWeight > 0 ? `${Math.round((spec.weight / totalWeight) * 100)}%` : '—'}
                    </div>
                  </div>
                </div>
  
                {key === 'commute_minutes' && (
                  <div className="mode-row" role="group" aria-label="Commute modes">
                    {COMMUTE_MODES.map((mode) => {
                      const on = selected.includes(mode);
                      const meta = COMMUTE_SOURCE[mode]!;
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`mode-chip${on ? ' on' : ''}`}
                          aria-pressed={on}
                          title={meta.source}
                          onClick={() => toggleMode(mode)}
                        >
                          {meta.label}
                        </button>
                      );
                    })}
                    <span className="mode-hint">
                      {selected.length > 1 ? 'scores the fastest of these' : 'scored on this mode'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </details>
  );
}

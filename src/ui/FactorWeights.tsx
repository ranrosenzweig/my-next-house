import type { AppConfig } from '../core/types';

interface Props {
  config: AppConfig;
  onWeight: (key: string, weight: number) => void;
}

/** Weight sliders. Lives on the results page so the effect is visible as you drag. */
export function FactorWeights({ config, onWeight }: Props) {
  const entries = Object.entries(config.factors);
  const totalWeight = entries.reduce((sum, [, spec]) => sum + spec.weight, 0);
  const active = entries.filter(([, spec]) => spec.weight > 0).length;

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
          {entries.map(([key, spec]) => (
            <div className="factor-row" key={key}>
              <div className="meta">
                <span className="name">{spec.label}</span>
                <span className="source">{spec.source}</span>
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
          ))}
        </div>
      </div>
    </details>
  );
}

import type { AppConfig } from '../core/types';

interface Props {
  config: AppConfig;
  onTarget: (key: string, target: number) => void;
  onSearch: (patch: Partial<AppConfig['search']>) => void;
  onReset: () => void;
}

/**
 * Money is entered in thousands -- "1000K" rather than "1000000". Values are
 * still stored in dollars; only the input is scaled.
 */
function ThousandsInput({
  id,
  value,
  onChange,
}: {
  id: string;
  value: number;
  onChange: (dollars: number) => void;
}) {
  return (
    <div className="k-input">
      <input
        id={id}
        type="number"
        step={25}
        min={0}
        value={Math.round(value / 1000)}
        onChange={(e) => onChange(Number(e.target.value) * 1000)}
      />
      <span className="k-suffix">K USD</span>
    </div>
  );
}

export function Settings({ config, onTarget, onSearch, onReset }: Props) {
  const targetFactors = Object.entries(config.factors).filter(([, s]) => s.mode === 'target');

  return (
    <div className="panel">
      <fieldset className="settings-grid">
        <legend>Budget &amp; search limits</legend>
        <p className="note" style={{ margin: '-6px 0 6px' }}>
          Factor weights now live on the Results page, above the map.
        </p>

        {targetFactors.map(([key, spec]) => (
          <div className="field-row" key={key}>
            <label htmlFor={`target-${key}`}>
              <strong>{spec.label} target</strong>
            </label>
            <span className="hint">
              Towns closest to this value score highest — not the cheapest.
            </span>
            <ThousandsInput
              id={`target-${key}`}
              value={spec.mode === 'target' ? spec.target : 0}
              onChange={(dollars) => onTarget(key, dollars)}
            />
          </div>
        ))}

        <div className="field-row">
          <label htmlFor="maxPrice">
            <strong>Max home price</strong>
          </label>
          <span className="hint">Towns above this median are excluded entirely.</span>
          <ThousandsInput
            id="maxPrice"
            value={config.search.maxHomePrice}
            onChange={(dollars) => onSearch({ maxHomePrice: dollars })}
          />
        </div>

        <div className="field-row">
          <label htmlFor="maxCommute">
            <strong>Max commute</strong>
          </label>
          <span className="hint">
            Towns with no commute estimate are kept, not excluded.
          </span>
          <div className="k-input">
            <input
              id="maxCommute"
              type="number"
              step={5}
              min={0}
              value={config.search.maxCommuteMinutes}
              onChange={(e) => onSearch({ maxCommuteMinutes: Number(e.target.value) })}
            />
            <span className="k-suffix">min</span>
          </div>
        </div>

        <div className="field-row">
          <label htmlFor="minPop">
            <strong>Min population</strong>
          </label>
          <span className="hint">Small places have unstable Census estimates.</span>
          <div className="k-input">
            <input
              id="minPop"
              type="number"
              step={1000}
              min={0}
              value={config.search.minPopulation}
              onChange={(e) => onSearch({ minPopulation: Number(e.target.value) })}
            />
            <span className="k-suffix">people</span>
          </div>
        </div>

        <div className="field-row">
          <label htmlFor="minCoverage">
            <strong>Min coverage</strong>
          </label>
          <span className="hint">
            Share of factor weight that must be measured before a town is ranked.
          </span>
          <div className="k-input">
            <input
              id="minCoverage"
              type="number"
              min={0}
              max={100}
              step={5}
              value={Math.round(config.search.minCoverage * 100)}
              onChange={(e) => onSearch({ minCoverage: Number(e.target.value) / 100 })}
            />
            <span className="k-suffix">%</span>
          </div>
        </div>
      </fieldset>

      <hr className="divider" />
      <button className="action" onClick={onReset}>
        Reset to defaults
      </button>
    </div>
  );
}

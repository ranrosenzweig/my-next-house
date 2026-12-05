import { type InputHTMLAttributes, useMemo, useState } from 'react';

import type { AppConfig, Town } from '../core/types';
import { countyKey } from '../core/types';

interface Props {
  config: AppConfig;
  /** The full dataset, for the town and county pickers below. */
  towns: Town[];
  onTarget: (key: string, target: number) => void;
  onSearch: (patch: Partial<AppConfig['search']>) => void;
  onUi: (patch: Partial<AppConfig['ui']>) => void;
  onReset: () => void;
}

interface Option {
  /** Stored value: a GEOID for towns, a `STATE|County` key for counties. */
  key: string;
  /** What the buyer sees and types to add it. */
  display: string;
}

/** Strip the trailing " County" so a chip reads "Bergen (NJ)", not "Bergen County (NJ)". */
const shortCounty = (county: string) => county.replace(/ County$/, '');

/**
 * Add-and-remove list of outright exclusions.
 *
 * A datalist rather than a 1,850-option select: the buyer types a few letters
 * and the browser filters. Matching is by the exact display string, so an
 * ambiguous partial never resolves to the wrong GEOID -- names are not unique,
 * and the county and state in the label are what tell two same-named towns apart.
 */
function ExcludeControl({
  id,
  title,
  hint,
  placeholder,
  options,
  selected,
  onChange,
}: {
  id: string;
  title: string;
  hint: string;
  placeholder: string;
  options: Option[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState('');
  const byDisplay = useMemo(() => new Map(options.map((o) => [o.display, o.key])), [options]);
  const byKey = useMemo(() => new Map(options.map((o) => [o.key, o.display])), [options]);
  const selectedSet = new Set(selected);
  // Only offer what is not already excluded, so the list shrinks as you pick.
  const available = options.filter((o) => !selectedSet.has(o.key));

  const add = (display: string) => {
    const key = byDisplay.get(display);
    if (key && !selectedSet.has(key)) onChange([...selected, key]);
  };

  return (
    <div className="exclude-row">
      <label htmlFor={id}>
        <strong>{title}</strong>
      </label>
      <span className="hint">{hint}</span>
      <input
        id={id}
        list={`${id}-list`}
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          const v = e.target.value;
          // Picking a datalist option fires change with the full display string;
          // add it and clear the box rather than leaving the name sitting there.
          if (byDisplay.has(v)) {
            add(v);
            setText('');
          } else {
            setText(v);
          }
        }}
      />
      <datalist id={`${id}-list`}>
        {available.map((o) => (
          <option key={o.key} value={o.display} />
        ))}
      </datalist>

      {selected.length > 0 && (
        <div className="chip-list">
          {selected.map((key) => {
            const label = byKey.get(key) ?? key;
            return (
              <span className="exclude-chip" key={key}>
                {label}
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  onClick={() => onChange(selected.filter((k) => k !== key))}
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * A number field that applies each value as it is typed, except the empty one.
 *
 * Clearing a field to retype it used to apply 0 on the way: a max price of 0
 * excluded every town for a moment and wrote 0 into the share link. The text
 * being edited is held locally, so an empty box stays empty while you type;
 * on blur the field shows the value actually applied.
 */
function NumberInput({
  value,
  onValue,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: number;
  onValue: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      {...rest}
      type="number"
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        if (e.target.value !== '') onValue(Number(e.target.value));
      }}
      onBlur={() => setDraft(null)}
    />
  );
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
      <NumberInput
        id={id}
        step={25}
        min={0}
        value={Math.round(value / 1000)}
        onValue={(n) => onChange(n * 1000)}
        // The unit is the difference between 900 and 900,000; a screen reader
        // reads the field's label and value but not the text beside it.
        aria-describedby={`${id}-unit`}
      />
      <span className="k-suffix" id={`${id}-unit`}>
        K USD
      </span>
    </div>
  );
}

export function Settings({ config, towns, onTarget, onSearch, onUi, onReset }: Props) {
  const targetFactors = Object.entries(config.factors).filter(([, s]) => s.mode === 'target');

  // Counties present in the data, keyed by state so NJ Essex and NY Essex stay
  // distinct. Deduped, then sorted by the label the buyer reads.
  const countyOptions = useMemo<Option[]>(() => {
    const seen = new Map<string, string>();
    for (const t of towns) {
      if (!t.county) continue;
      const key = countyKey(t.state, t.county);
      if (!seen.has(key)) seen.set(key, `${shortCounty(t.county)} (${t.state})`);
    }
    return [...seen]
      .map(([key, display]) => ({ key, display }))
      .sort((a, b) => a.display.localeCompare(b.display));
  }, [towns]);

  // Every town, keyed by GEOID. The county and state in the label are what tell
  // two same-named towns apart when the buyer is typing.
  const townOptions = useMemo<Option[]>(
    () =>
      towns
        .map((t) => ({
          key: t.geoid,
          display: t.county
            ? `${t.town}, ${shortCounty(t.county)} (${t.state})`
            : `${t.town} (${t.state})`,
        }))
        .sort((a, b) => a.display.localeCompare(b.display)),
    [towns],
  );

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
          <span className="hint">
            Towns above this median are excluded entirely. Saved with the current profile.
          </span>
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
            <NumberInput
              id="maxCommute"
              step={5}
              min={0}
              value={config.search.maxCommuteMinutes}
              onValue={(n) => onSearch({ maxCommuteMinutes: n })}
              aria-describedby="maxCommute-unit"
            />
            <span className="k-suffix" id="maxCommute-unit">
              min
            </span>
          </div>
        </div>

        <div className="field-row">
          <label htmlFor="minPop">
            <strong>Min population</strong>
          </label>
          <span className="hint">Small places have unstable Census estimates.</span>
          <div className="k-input">
            <NumberInput
              id="minPop"
              step={1000}
              min={0}
              value={config.search.minPopulation}
              onValue={(n) => onSearch({ minPopulation: n })}
              aria-describedby="minPop-unit"
            />
            <span className="k-suffix" id="minPop-unit">
              people
            </span>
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
            <NumberInput
              id="minCoverage"
              min={0}
              max={100}
              step={5}
              value={Math.round(config.search.minCoverage * 100)}
              onValue={(n) => onSearch({ minCoverage: n / 100 })}
              aria-describedby="minCoverage-unit"
            />
            <span className="k-suffix" id="minCoverage-unit">
              %
            </span>
          </div>
        </div>
      </fieldset>

      <hr className="divider" />

      <fieldset className="settings-grid">
        <legend>Exclude places</legend>
        <p className="note" style={{ margin: '-6px 0 6px' }}>
          Named towns and counties are dropped outright, whatever they score.
          Everything else is still ranked.
        </p>

        <ExcludeControl
          id="exclude-county"
          title="Exclude counties"
          hint="Every town in the county is removed."
          placeholder="Type a county…"
          options={countyOptions}
          selected={config.search.excludedCounties}
          onChange={(excludedCounties) => onSearch({ excludedCounties })}
        />

        <ExcludeControl
          id="exclude-town"
          title="Exclude towns"
          hint="County and state in each name tell same-named towns apart."
          placeholder="Type a town…"
          options={townOptions}
          selected={config.search.excludedGeoids}
          onChange={(excludedGeoids) => onSearch({ excludedGeoids })}
        />
      </fieldset>

      <hr className="divider" />

      <fieldset className="settings-grid">
        <legend>Display</legend>
        <div className="field-row">
          <label htmlFor="hoverSync">
            <strong>Preview on map while hovering</strong>
          </label>
          <span className="hint">
            Hovering a results row opens that town's marker on the map.
          </span>
          <input
            id="hoverSync"
            type="checkbox"
            checked={config.ui.hoverSyncMap}
            onChange={(e) => onUi({ hoverSyncMap: e.target.checked })}
          />
        </div>
      </fieldset>

      <hr className="divider" />
      <button className="action" onClick={onReset}>
        Reset to defaults
      </button>
    </div>
  );
}

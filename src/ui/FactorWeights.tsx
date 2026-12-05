import { COMMUTE_SOURCE, FACTOR_CUTOFF } from '../core/defaultConfig';
import type { AppConfig, CommuteMode, ScoredTown } from '../core/types';
import { COMMUTE_MODES } from '../core/types';

/**
 * Below this share of the candidate set a factor cannot meaningfully order it,
 * whatever its weight. `jewish_community` is measured for 11 of ~312 towns --
 * dragging it to maximum leaves the top of the ranking untouched, and without
 * this the only visible explanation was the word "curated".
 */
export const THIN_COVERAGE = 0.25;

/** Falls back for a factor with no entry in FACTOR_CUTOFF -- a bare number. */
const NO_UNIT = { suffix: '', step: 1, scale: 1 };

/** Number of categorical hues (--cat-1..--cat-N) in the stylesheet. */
const PALETTE = 9;

/** Stable colour for a factor, keyed on its position so it holds as weights change. */
const colorOf = (index: number) => `var(--cat-${(index % PALETTE) + 1})`;

interface Props {
  config: AppConfig;
  /** The scored set, for per-factor coverage. Post-filter: what is actually ranked. */
  towns: ScoredTown[];
  onWeight: (key: string, weight: number) => void;
  onMin: (key: string, min: number | undefined) => void;
  /** Persists the collapsed state, which a tab switch would otherwise reset. */
  onUi: (patch: Partial<AppConfig['ui']>) => void;
  onCommuteModes: (modes: CommuteMode[]) => void;
  profileActions: {
    onSwitch: (name: string) => void;
    onAdd: (name: string) => void;
    onRename: (name: string) => void;
    onDelete: () => void;
  };
}

/**
 * A hard cutoff on one factor: towns below it are dropped before scoring.
 *
 * Distinct from the weight above it. A weight says how much this factor counts
 * against the others; a cutoff says a town failing it is not a candidate at all,
 * however well it scores elsewhere.
 *
 * Empty means no cutoff, which is not the same as a cutoff of zero -- so the
 * field clears to undefined rather than to 0.
 */
function Cutoff({
  factorKey,
  label,
  min,
  onMin,
}: {
  factorKey: string;
  label: string;
  min: number | undefined;
  onMin: (key: string, min: number | undefined) => void;
}) {
  const unit = FACTOR_CUTOFF[factorKey] ?? NO_UNIT;
  const id = `min-${factorKey}`;

  return (
    <div className="cutoff">
      <label htmlFor={id}>Exclude below</label>
      <input
        id={id}
        type="number"
        min={0}
        step={unit.step}
        placeholder="none"
        value={min === undefined ? '' : min / unit.scale}
        onChange={(e) =>
          onMin(factorKey, e.target.value === '' ? undefined : Number(e.target.value) * unit.scale)
        }
        // Leads with the visible label: a name that drops it fails speech
        // input ("click exclude below") and reads differently from the screen.
        aria-label={`Exclude below, ${label}`}
        aria-describedby={unit.suffix ? `${id}-unit` : undefined}
      />
      {unit.suffix && (
        <span className="cutoff-suffix" id={`${id}-unit`}>
          {unit.suffix}
        </span>
      )}
    </div>
  );
}

/** Weight sliders. Lives on the results page so the effect is visible as you drag. */
export function FactorWeights({
  config,
  towns,
  onWeight,
  onMin,
  onUi,
  onCommuteModes,
  profileActions,
}: Props) {
  const { active, saved } = config.profiles;
  const profileNames = Object.keys(saved);
  const entries = Object.entries(config.factors);
  const totalWeight = entries.reduce((sum, [, spec]) => sum + spec.weight, 0);
  const weighted = entries.filter(([, spec]) => spec.weight > 0).length;
  /**
   * Counted separately from weight, because a cutoff fires regardless of it.
   * A factor at weight 0 with a cutoff still deletes towns -- 200 of them, at
   * `min: 70` on schools -- and calling that "inactive" hid the strongest
   * effect this panel has behind a collapsed triangle.
   */
  const cutoffs = entries.filter(
    ([, spec]) => spec.mode === 'higher_better' && spec.min !== undefined,
  ).length;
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
    // Controlled, so the state lives in the config and survives the unmount a
    // tab switch causes. `onToggle` fires for clicks and for keyboard.
    <details
      className="weights"
      open={config.ui.weightsOpen}
      onToggle={(e) => onUi({ weightsOpen: e.currentTarget.open })}
    >
      <summary>
        <span className="summary-title">Factor weights</span>
        {/* One template literal, not adjacent expressions: the server renderer
            splits those with comment markers mid-sentence. */}
        <span className="summary-meta">
          {`${active} · ${weighted} of ${entries.length} weighted` +
            (cutoffs > 0
              ? ` · ${cutoffs} cutoff${cutoffs === 1 ? '' : 's'} excluding towns`
              : '')}
        </span>
      </summary>

      <div className="weights-body">
        <div className="profile-row">
          <label htmlFor="weight-profile">Profile</label>
          <select
            id="weight-profile"
            value={active}
            onChange={(e) => profileActions.onSwitch(e.target.value)}
          >
            {profileNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="mode-chip"
            onClick={() => {
              const name = window.prompt('Name the new profile (it starts from the current weights)');
              if (name) profileActions.onAdd(name);
            }}
          >
            New profile
          </button>
          <button
            type="button"
            className="mode-chip"
            aria-label={`Rename profile ${active}`}
            onClick={() => {
              const name = window.prompt(`Rename the "${active}" profile`, active);
              if (name) profileActions.onRename(name);
            }}
          >
            Rename
          </button>
          {profileNames.length > 1 && (
            <button
              type="button"
              className="mode-chip"
              // Names the profile it removes; "Delete" alone says nothing out
              // of context. Leads with the visible word (WCAG 2.5.3).
              aria-label={`Delete profile ${active}`}
              onClick={() => {
                if (!window.confirm(`Delete the "${active}" profile?`)) return;
                profileActions.onDelete();
                // Deleting the last extra profile removes this button, which
                // dropped keyboard focus to <body> (WCAG 2.4.3). The picker is
                // what just changed, so focus lands there.
                document.getElementById('weight-profile')?.focus();
              }}
            >
              Delete
            </button>
          )}
        </div>

        <p className="note">
          Weights are relative — only their ratio matters. Set one to zero to drop it. Results
          re-rank as you drag. A cutoff excludes a town outright; towns with no figure for that
          factor are kept, not excluded.
        </p>

        {/* The 100% weight split, one segment per weighted factor. A visual
            summary of the sliders below; the grid's colour swatches are its
            legend. role="img" with a spelled-out label because the shares are
            already in the grid -- the bar reinforces, it does not add facts. */}
        {totalWeight > 0 && (
          <div
            className="weight-bar"
            role="img"
            aria-label={
              'Weight split — ' +
              entries
                .filter(([, spec]) => spec.weight > 0)
                .map(
                  ([, spec]) => `${spec.label} ${Math.round((spec.weight / totalWeight) * 100)}%`,
                )
                .join(', ')
            }
          >
            {entries.map(([key, spec], i) =>
              spec.weight > 0 ? (
                <div
                  key={key}
                  className="weight-bar-seg"
                  style={{
                    width: `${(spec.weight / totalWeight) * 100}%`,
                    background: colorOf(i),
                  }}
                  title={`${spec.label} — ${Math.round((spec.weight / totalWeight) * 100)}%`}
                />
              ) : null,
            )}
          </div>
        )}

        <div className="factor-grid">
          {entries.map(([key, spec], i) => {
            const n = measured(key);
            const share = towns.length > 0 ? n / towns.length : null;
            // Only a problem where the weight is actually being applied.
            const thin = share !== null && share < THIN_COVERAGE && spec.weight > 0;
            return (
              <div key={key}>
                <div className="factor-row">
                  <div className="meta">
                    <span className="name">
                      {/* Same colour as this factor's bar segment, so the bar
                          and the grid read as one legend. Hollow when the
                          factor carries no weight and has no segment. */}
                      <span
                        className={`factor-swatch${spec.weight > 0 ? '' : ' off'}`}
                        style={spec.weight > 0 ? { background: colorOf(i) } : undefined}
                        aria-hidden="true"
                      />
                      {spec.label}
                    </span>
                    {/* Source and coverage answer the same question -- how far
                        to trust this factor -- so they share a line. Grouped in
                        the DOM rather than left to flex-wrap, so the two-line
                        shape is structural and a test can see it. */}
                    <div className="provenance">
                      <span className="source">{spec.source}</span>
                      {share !== null && (
                        // A real node, not a CSS ::before. Generated content is
                        // absent from copied text and unevenly announced, and
                        // without it the two facts run together as
                        // "(% proficient)311 of 312 towns".
                        <span className="sep" aria-hidden="true">
                          ·
                        </span>
                      )}
                      {share !== null && (
                        // "only" carries the warning in the text -- the colour
                        // is reinforcement, never the sole signal. The
                        // consequence is stated, not left to be inferred.
                        <span className={`factor-measured${thin ? ' thin' : ''}`}>
                          {`${thin ? 'only ' : ''}${n.toLocaleString()} of ${towns.length.toLocaleString()} towns` +
                            (thin ? ' — too few to move the ranking' : '')}
                        </span>
                      )}
                    </div>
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
                    {/* Both wrapped as elements: two adjacent expressions would
                        be split by comment markers in the server renderer. */}
                    <span>{spec.weight.toFixed(1)}</span>
                    <span className="share">
                      {totalWeight > 0 ? `${Math.round((spec.weight / totalWeight) * 100)}%` : '—'}
                    </span>
                  </div>
                  {/* Empty cell rather than no cell: the cutoffs must stay in
                      one column whether or not a factor can carry one. */}
                  {spec.mode === 'higher_better' ? (
                    <Cutoff factorKey={key} label={spec.label} min={spec.min} onMin={onMin} />
                  ) : (
                    <div className="cutoff cutoff-empty" aria-hidden="true" />
                  )}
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

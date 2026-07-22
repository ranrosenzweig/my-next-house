import { COMMUTE_SOURCE, FACTOR_CUTOFF, formatFactor } from '../core/defaultConfig';
import type { AppConfig, FactorSpec, ScoredTown } from '../core/types';
import { COMMUTE_MODES } from '../core/types';

/**
 * What each factor measures, where it came from, and how it becomes a score.
 *
 * Everything here is derived from the live config and the current result set
 * rather than written out by hand, so it cannot drift from what the scorer
 * actually does. The exceptions are the authored prose: each factor's
 * `description` (what it measures) and the `Method` steps (which describe
 * `composite()`) — both kept honest by reading, not generated.
 */

interface Props {
  config: AppConfig;
  /** The scored set: the peer group percentile rank is computed against. */
  towns: ScoredTown[];
}

/**
 * Small green pill marking a source checked against `towns.csv` ground truth.
 * The date it was last checked is shown on hover rather than inline, so the
 * source line stays short; the pill still reads "verified" at a glance.
 */
function VerifiedBadge({ date }: { date: string }) {
  return (
    <span className="doc-verified" title={`Last verified against ground truth on ${date}`}>
      verified
    </span>
  );
}

/** How a factor's raw value maps onto "better". Derived, never hand-written. */
function direction(key: string, spec: FactorSpec): string {
  if (spec.mode === 'higher_better') return 'Higher is better.';
  if (spec.mode === 'lower_better') return 'Lower is better.';
  // Formatted by the factor's own key, so a second target-mode factor would
  // not be rendered in the first one's units.
  return `Closest to ${formatFactor(key, spec.target)} scores highest — neither the cheapest nor the dearest.`;
}

export function Glossary({ config, towns }: Props) {
  const entries = Object.entries(config.factors);
  const totalWeight = entries.reduce((sum, [, spec]) => sum + spec.weight, 0);
  const peers = towns.length;

  // Reference first, method second. The tab is called Glossary, so it opens on
  // the thing you look up; how the score is built is the supporting detail
  // underneath, not a preamble to read through to reach it.
  return (
    <>
      <div className="panel">
        <h2 className="panel-title">The factors</h2>
        <dl className="factor-docs">
          {entries.map(([key, spec]) => {
            const measured = towns.filter((t) => Number.isFinite(t.values[key] ?? null)).length;
            const share = totalWeight > 0 ? Math.round((spec.weight / totalWeight) * 100) : 0;
            const unit = FACTOR_CUTOFF[key];
            const cutoff =
              spec.mode === 'higher_better' && spec.min !== undefined
                ? `Towns below ${(spec.min / (unit?.scale ?? 1)).toLocaleString()}${unit?.suffix ? ` ${unit.suffix}` : ''} are excluded before scoring.`
                : null;

            return (
              <div className="factor-doc" key={key}>
                <dt>
                  <span className="doc-name">{spec.label}</span>
                  <span className="doc-weight">
                    {`weight ${spec.weight.toFixed(1)} · ${share}% of the total`}
                  </span>
                </dt>
                <dd>
                  {spec.description && <p className="doc-about">{spec.description}</p>}
                  <p className="doc-line">{direction(key, spec)}</p>
                  <p className="doc-line">
                    <span className="doc-key">Source </span>
                    {spec.source}
                    {spec.verified && <VerifiedBadge date={spec.verified} />}
                  </p>
                  <p className="doc-line">
                    <span className="doc-key">Coverage </span>
                    {`${measured.toLocaleString()} of ${peers.toLocaleString()} towns have a figure` +
                      (measured < peers
                        ? '. The rest have this factor dropped and the remaining weights rescaled.'
                        : '.')}
                  </p>
                  {cutoff && (
                    <p className="doc-line">
                      <span className="doc-key">Cutoff </span>
                      {cutoff}
                    </p>
                  )}
                  {key === 'commute_minutes' && <CommuteDetail config={config} />}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>

      <Method peers={peers} />
    </>
  );
}

/**
 * The commute factor is the only one assembled from several sources, and they
 * differ sharply in confidence. Listing them flat would imply they are equal.
 */
function CommuteDetail({ config }: { config: AppConfig }) {
  const selected = config.search.commuteModes;
  return (
    <>
      <p className="doc-line">
        <span className="doc-key">Modes </span>
        {selected.length > 1
          ? 'Scored on whichever selected mode is fastest for each town. A mode with no figure for a town is skipped, never counted as instant.'
          : 'Scored on the single selected mode.'}
      </p>
      <ul className="mode-docs">
        {COMMUTE_MODES.map((mode) => {
          const on = selected.includes(mode);
          const meta = COMMUTE_SOURCE[mode]!;
          return (
            <li key={mode} className={on ? 'on' : undefined}>
              {`${meta.label} — ${meta.source}${on ? '' : ' (not selected)'}`}
              {meta.verified && <VerifiedBadge date={meta.verified} />}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** How the composite is built. Prose, because it describes `composite()`. */
function Method({ peers }: { peers: number }) {
  return (
    <div className="panel">
      <h2 className="panel-title">How a score is calculated</h2>
      <ol className="method">
        <li>
          <strong>Filters run first.</strong> Search limits and factor cutoffs remove towns before
          anything is scored. A town whose value is unknown is kept, not excluded — a gap in the
          data is not a failure to meet your criteria.
        </li>
        <li>
          <strong>Each factor is ranked, not measured.</strong> Every town&rsquo;s value is
          converted to its percentile rank among the towns that survived, then scaled to 0–10.
          Percentile rather than a raw scale so one $4M outlier cannot compress every other town
          into the bottom.
        </li>
        <li>
          <strong>The ranks are averaged by weight.</strong> Your weights are relative; only their
          ratio matters.
        </li>
        <li>
          <strong>Missing factors are dropped, not zeroed.</strong> A town with no figure for a
          factor has that factor&rsquo;s weight removed and the rest rescaled. Coverage reports how
          much of the total weight was actually measured, so a town scored on half its factors is
          not mistaken for a confident result.
        </li>
      </ol>
      <p className="note">
        {`Because step 2 ranks towns against each other, a score is a position within the ${peers.toLocaleString()} towns currently matching your filters — not an absolute rating. Change a filter and every score moves.`}
      </p>
    </div>
  );
}

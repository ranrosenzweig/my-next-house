import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo, useRef } from 'react';

import type { ScoredTown } from '../core/types';

/**
 * Score is a magnitude, so it takes a sequential single-hue ramp, light to
 * dark -- steps from the reference blue ramp. The lightest steps are skipped:
 * on a basemap a near-surface fill disappears rather than reading as "low".
 */
const RAMP = ['#9ec5f4', '#5598e7', '#2a78d6', '#1c5cab', '#0d366b'] as const;

const bucket = (score: number): number =>
  Math.min(RAMP.length - 1, Math.max(0, Math.floor((score / 10) * RAMP.length)));

/** Light and dark basemaps so the map is legible in both themes. */
const TILES = {
  light: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
  dark: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
} as const;

const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>';

function prefersDark(): boolean {
  const stamped = document.documentElement.dataset.theme;
  if (stamped === 'dark') return true;
  if (stamped === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

/** Map-limit choices; 0 is the escape hatch back to every town. */
const MAP_LIMITS = [25, 50, 100, 0] as const;
const limitLabel = (n: number) => (n === 0 ? 'All' : String(n));

interface Props {
  towns: ScoredTown[];
  /** How many towns to plot, highest score first. 0 plots all. */
  limit: number;
  onLimit: (limit: number) => void;
}

export function TownMap({ towns, limit, onLimit }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);

  const plottable = useMemo(
    () => towns.filter((t) => t.lat !== null && t.lon !== null && t.score !== null),
    [towns],
  );

  /**
   * The highest-scoring `limit` towns. Sorted here rather than trusting the
   * incoming order, so the map plots the best regardless of the table's sort.
   * 300+ pins overlap into a mass around NYC; the rest stay in the table.
   */
  const shown = useMemo(() => {
    const byScore = [...plottable].sort((a, b) => b.score! - a.score!);
    return limit > 0 ? byScore.slice(0, limit) : byScore;
  }, [plottable, limit]);

  useEffect(() => {
    if (!holder.current || map.current) return;
    const dark = prefersDark();
    map.current = L.map(holder.current, { scrollWheelZoom: false }).setView([40.85, -74.15], 9);
    L.tileLayer(dark ? TILES.dark : TILES.light, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(
      map.current,
    );
    layer.current = L.layerGroup().addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!map.current || !layer.current) return;
    layer.current.clearLayers();

    for (const town of shown) {
      const score = town.score!;
      L.circleMarker([town.lat!, town.lon!], {
        // 5, not 7: at the top-50 view the denser pockets (lower Westchester,
        // central Nassau) still touched -- 20 overlapping pairs at 7, 9 at 5,
        // measured. Radius is constant, so magnitude is not encoded twice; the
        // white ring keeps neighbours separable at this size.
        radius: 5,
        fillColor: RAMP[bucket(score)],
        fillOpacity: 0.9,
        color: '#fcfcfb',
        weight: 1.5,
      })
        .bindTooltip(
          `<strong>${town.town}</strong> <span style="opacity:.6">${town.state}</span><br>` +
            `Score ${score.toFixed(2)} · coverage ${Math.round(town.coverage * 100)}%`,
          { direction: 'top', offset: [0, -6] },
        )
        .addTo(layer.current);
    }

    if (shown.length > 0) {
      const bounds = L.latLngBounds(shown.map((t) => [t.lat!, t.lon!] as [number, number]));
      map.current.fitBounds(bounds, { padding: [36, 36], maxZoom: 11 });
    }
  }, [shown]);

  return (
    <div className="map-block">
      <div ref={holder} className="map" role="region" aria-label="Map of ranked towns" />
      <div className="map-legend">
        {/* The endpoints bracket the ramp, so the scale reads left to right. */}
        {/* "rank" not "score": the ramp is a percentile within the towns shown,
            so the same town moves colour when the filters change. */}
        <span className="legend-label" title="Percentile rank within the towns shown">
          Score
        </span>
        <span className="legend-end">0</span>
        <span className="legend-scale" aria-hidden="true">
          {RAMP.map((hex) => (
            <span key={hex} style={{ background: hex }} />
          ))}
        </span>
        <span className="legend-end">10</span>
        <span className="spacer" />
        <label className="map-limit">
          Show
          <select
            value={limit}
            onChange={(e) => onLimit(Number(e.target.value))}
            aria-label="How many towns to map"
          >
            {MAP_LIMITS.map((n) => (
              <option key={n} value={n}>
                {limitLabel(n)}
              </option>
            ))}
          </select>
        </label>
        {/* One template literal: adjacent JSX expressions get split by comment
            markers in the server renderer, fragmenting the sentence. */}
        <span className="count">
          {shown.length < plottable.length
            ? `${shown.length.toLocaleString()} best of ${plottable.length.toLocaleString()} mapped — the rest are in the table`
            : `${shown.length.toLocaleString()} of ${towns.length.toLocaleString()} mapped` +
              (plottable.length < towns.length ? ' — the rest have no score yet' : '')}
        </span>
      </div>
    </div>
  );
}

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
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

/** White text disappears on the two lightest ramp steps; flip to ink there. */
const labelInk = (b: number): string => (b <= 1 ? '#0b0b0b' : '#fcfcfb');

/** A marker carries its town's score as an own property, for the cluster to read. */
type ScoredMarker = L.Layer & { townScore?: number };

/**
 * Colour a cluster bubble by the *best* score inside it, not the average: on a
 * house hunt what matters about an area is whether it holds a strong candidate,
 * and averaging would bury one in a crowd of weak neighbours. The count is the
 * number; the colour is the score -- two channels, two quantities, so the
 * bubble stays a fixed size rather than also encoding count by area.
 */
function clusterIcon(cluster: L.MarkerCluster): L.DivIcon {
  const best = Math.max(
    ...cluster.getAllChildMarkers().map((m) => (m as ScoredMarker).townScore ?? 0),
  );
  const b = bucket(best);
  const count = cluster.getChildCount();
  return L.divIcon({
    className: 'town-cluster',
    iconSize: L.point(34, 34),
    html: `<span style="background:${RAMP[b]};color:${labelInk(b)}">${count}</span>`,
  });
}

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

interface Props {
  towns: ScoredTown[];
}

export function TownMap({ towns }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.MarkerClusterGroup | null>(null);

  const plottable = useMemo(
    () => towns.filter((t) => t.lat !== null && t.lon !== null && t.score !== null),
    [towns],
  );

  useEffect(() => {
    if (!holder.current || map.current) return;
    const dark = prefersDark();
    map.current = L.map(holder.current, { scrollWheelZoom: false }).setView([40.85, -74.15], 9);
    L.tileLayer(dark ? TILES.dark : TILES.light, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(
      map.current,
    );
    layer.current = L.markerClusterGroup({
      iconCreateFunction: clusterIcon,
      maxClusterRadius: 45, // px: tighter than the 80 default, so towns split apart sooner
      showCoverageOnHover: false, // the convex-hull polygon is noise here
      spiderfyOnMaxZoom: true, // fully-overlapping towns fan out at the deepest zoom
    }).addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!map.current || !layer.current) return;
    layer.current.clearLayers();

    for (const town of plottable) {
      const score = town.score!;
      const marker = L.circleMarker([town.lat!, town.lon!], {
        radius: 7,
        // Fill carries the score; radius is constant so magnitude is not
        // encoded twice. The ring keeps overlapping markers separable.
        fillColor: RAMP[bucket(score)],
        fillOpacity: 0.9,
        color: '#fcfcfb',
        weight: 2,
      }).bindTooltip(
        `<strong>${town.town}</strong> <span style="opacity:.6">${town.state}</span><br>` +
          `Score ${score.toFixed(2)} · coverage ${Math.round(town.coverage * 100)}%`,
        { direction: 'top', offset: [0, -6] },
      );
      (marker as ScoredMarker).townScore = score;
      layer.current.addLayer(marker);
    }

    if (plottable.length > 0) {
      map.current.fitBounds(layer.current.getBounds(), { padding: [36, 36], maxZoom: 11 });
    }
  }, [plottable]);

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
        {/* One template literal: adjacent JSX expressions get split by comment
            markers in the server renderer, fragmenting the sentence. */}
        <span className="count">
          {`${plottable.length.toLocaleString()} of ${towns.length.toLocaleString()} mapped` +
            (plottable.length < towns.length
              ? ' — the rest have no score yet'
              : ' — nearby towns are grouped; zoom to separate')}
        </span>
      </div>
    </div>
  );
}

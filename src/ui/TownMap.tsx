import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { type MutableRefObject, useEffect, useMemo, useRef } from 'react';

import type { ScoredTown } from '../core/types';

/**
 * Score is a magnitude, so it takes a sequential single-hue ramp, light to
 * dark -- steps from the reference blue ramp. The lightest steps are skipped:
 * on a basemap a near-surface fill disappears rather than reading as "low".
 */
const RAMP = ['#9ec5f4', '#5598e7', '#2a78d6', '#1c5cab', '#0d366b'] as const;
/**
 * On the dark basemap the ramp runs the other way: contrast with the ground is
 * what reads as "more", so the best towns are the lightest. The light ramp put
 * the top scores in navy on near-black, where only the white rings showed.
 */
const RAMP_DARK = ['#1c5cab', '#2a78d6', '#5598e7', '#9ec5f4', '#d6e7fb'] as const;

/**
 * The ramp spans the scores actually plotted, not 0-10. The plotted towns are
 * the top of the list, so on a fixed scale the top 50 (6.6-8.5) took two of
 * five steps and nearly every pin was one blue. The legend prints the range,
 * so the stretched scale is stated, not implied.
 */
const bucket = (score: number, lo: number, hi: number): number =>
  hi > lo
    ? Math.min(RAMP.length - 1, Math.floor(((score - lo) / (hi - lo)) * RAMP.length))
    : RAMP.length - 1;

/**
 * Light and dark basemaps so the map is legible in both themes: Esri's gray
 * canvas, a base layer plus a labels overlay. Keyless. CARTO's basemaps were
 * used before, but now serve an "API KEY REQUIRED" image for every request,
 * and OSM's own tile servers block app traffic. Esri's path is {y}/{x}, not {x}/{y}.
 */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas';
const TILES = {
  light: [`${ESRI}/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`],
  dark: [`${ESRI}/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`],
} as const;

const ATTRIBUTION = 'Tiles &copy; <a href="https://www.esri.com">Esri</a> &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';

/**
 * Tooltip content as a *builder*, not an HTML string.
 *
 * Leaflet assigns string content with `innerHTML`, which made this the app's
 * only injection sink: everywhere else a value reaches the DOM through React,
 * which escapes it. Town names come from the Census and the curated CSV, so
 * nothing hostile reaches it today -- but a name is upstream data, and this is
 * one line either way. Given a function, Leaflet appends the returned node
 * instead, so `textContent` keeps the name inert.
 *
 * A function rather than a prebuilt element because the row-hover preview
 * re-renders the marker's own content in a second tooltip; a shared node would
 * move to the preview and leave the marker's tooltip empty.
 */
const tooltipFor = (town: ScoredTown, score: number) => (): HTMLElement => {
  const el = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = town.town;
  const state = document.createElement('span');
  state.style.opacity = '.6';
  state.textContent = town.state;
  el.append(
    name,
    ' ',
    state,
    document.createElement('br'),
    `Score ${score.toFixed(2)} · coverage ${Math.round(town.coverage * 100)}%`,
  );
  return el;
};

function prefersDark(): boolean {
  const stamped = document.documentElement.dataset.theme;
  if (stamped === 'dark') return true;
  if (stamped === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

interface Props {
  towns: ScoredTown[];
  /** How many towns to plot, highest score first. Driven by the table's Rows. */
  limit: number;
  /** Clicking a pin selects that town's row in the table below. */
  onSelect?: (geoid: string) => void;
  /**
   * Imperative bridge for row-hover preview: the table sets this so hovering a
   * row can open that town's tooltip without a state change that re-renders the
   * whole table on every mouse move. Pass a geoid to open, null to close.
   */
  hoverRef?: MutableRefObject<(geoid: string | null) => void>;
}

export function TownMap({ towns, limit, onSelect, hoverRef }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  // Plotted markers by geoid, so a row hover can find its pin, and a single
  // standalone tooltip we own outright -- add/remove is deterministic, where
  // opening and closing a marker's bound tooltip programmatically is not.
  const markers = useRef<Map<string, L.CircleMarker>>(new Map());
  const preview = useRef<L.Tooltip | null>(null);
  // Read once, like the basemap: the theme is fixed for the page's lifetime.
  const dark = useMemo(prefersDark, []);
  const ramp = dark ? RAMP_DARK : RAMP;

  // The marker layer is rebuilt only when `shown` changes, so read the latest
  // handler through a ref rather than adding it to that effect's deps and
  // re-plotting every pin whenever the parent re-renders.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const clearPreview = () => {
    preview.current?.remove();
    preview.current = null;
  };

  useEffect(() => {
    if (!hoverRef) return;
    hoverRef.current = (geoid) => {
      clearPreview();
      if (!geoid || !map.current) return;
      const marker = markers.current.get(geoid);
      const content = marker?.getTooltip()?.getContent();
      if (!marker || content == null) return;
      preview.current = L.tooltip({ direction: 'top', offset: [0, -6] })
        .setLatLng(marker.getLatLng())
        .setContent(content)
        .addTo(map.current);
    };
    return () => {
      if (hoverRef) hoverRef.current = () => {};
    };
  }, [hoverRef]);

  // Leaflet opens a pin's tooltip on hover or focus and has no key to close it;
  // Escape closes it, and the row-hover preview, without moving anything
  // (WCAG 1.4.13). Pointing at or focusing a pin again reopens it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      markers.current.forEach((m) => m.closeTooltip());
      clearPreview();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const plottable = useMemo(
    () => towns.filter((t) => t.lat !== null && t.lon !== null && t.score !== null),
    [towns],
  );

  /**
   * The first `limit` towns in the table's current order, so re-sorting the
   * table by any column (score, income, price) re-plots the map to match its
   * top rows. 300+ pins overlap into a mass around NYC; the rest stay in the
   * table.
   */
  const shown = useMemo(
    () => (limit > 0 ? plottable.slice(0, limit) : plottable),
    [plottable, limit],
  );
  const [lo, hi] = useMemo(() => {
    const scores = shown.map((t) => t.score!);
    return scores.length > 0 ? [Math.min(...scores), Math.max(...scores)] : [0, 10];
  }, [shown]);

  useEffect(() => {
    if (!holder.current || map.current) return;
    // Both flags keep a gesture that means "move the page" from being taken as
    // "move the map": the wheel on a desktop, one finger on a phone. Measured
    // before this, an upward swipe over the map scrolled the page 0px and
    // panned the map 200px instead -- 380px of an 844px screen that a thumb
    // could not get past. Two-finger pan and zoom still work, as does tapping a
    // pin, so nothing is lost but the gesture that was ambiguous.
    //
    // `pointer: coarse` rather than `L.Browser.mobile`: the latter sniffs the
    // user agent, which reports desktop under browser touch emulation, so the
    // visual check could not see this either way it was set.
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    map.current = L.map(holder.current, {
      scrollWheelZoom: false,
      dragging: !coarse,
    }).setView([40.85, -74.15], 9);
    const [base, labels] = dark ? TILES.dark : TILES.light;
    // Gray canvas tiles stop at zoom 16.
    L.tileLayer(base, { attribution: ATTRIBUTION, maxZoom: 16 }).addTo(map.current);
    L.tileLayer(labels, { maxZoom: 16 }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);

    // The Results tab is hidden rather than unmounted, so this container spends
    // time at zero size. Leaflet caches the size it last measured, and a window
    // resize while hidden caches 0x0 -- the map then comes back blank until
    // something invalidates it. Re-measuring whenever the box changes covers
    // that and ordinary window resizes with the same three lines.
    const resize = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) map.current?.invalidateSize();
    });
    resize.observe(holder.current);

    return () => {
      resize.disconnect();
      map.current?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!map.current || !layer.current) return;
    layer.current.clearLayers();
    // The old markers are gone; the registry and any open preview go with them.
    markers.current.clear();
    clearPreview();

    for (const town of shown) {
      const score = town.score!;
      const marker = L.circleMarker([town.lat!, town.lon!], {
        // 5, not 7: at the top-50 view the denser pockets (lower Westchester,
        // central Nassau) still touched -- 20 overlapping pairs at 7, 9 at 5,
        // measured. Radius is constant, so magnitude is not encoded twice; the
        // ring keeps neighbours separable at this size.
        radius: 5,
        fillColor: ramp[bucket(score, lo, hi)],
        fillOpacity: 0.9,
        // The ring is what finds a pin on the map (WCAG 1.4.11, 3:1), and the
        // fill cannot be: the ramp spans the plotted range, so the palest step
        // holds the most pins -- 21 of the top 50 -- at 1.55:1 on light land and
        // 1.40:1 on dark. A page-coloured ring was ~1:1 on both. These are the
        // --text-secondary pair: 6.9:1 / 5.1:1 on light land / water, 5.2:1 /
        // 8.8:1 on dark, measured against Esri's gray canvas tiles.
        color: dark ? '#c3c2b7' : '#52514e',
        weight: 1.5,
      })
        .bindTooltip(tooltipFor(town, score), { direction: 'top', offset: [0, -6] })
        .on('click', () => onSelectRef.current?.(town.geoid))
        .addTo(layer.current);
      markers.current.set(town.geoid, marker);
      // Leaflet puts every pin in the Tab order (its tooltips open on focus)
      // but gives it no name or role, and Enter did nothing -- 50 silent stops
      // that selected nothing. Named, and Enter or Space does what a click does.
      const el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', `${town.town}, ${town.state}`);
        el.addEventListener('keydown', (e) => {
          const { key } = e as KeyboardEvent;
          if (key !== 'Enter' && key !== ' ') return;
          e.preventDefault();
          onSelectRef.current?.(town.geoid);
        });
      }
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
        {/* The ends are the lowest and highest score plotted, so the same town
            moves colour when the filters or the Show count change. */}
        <span className="legend-label" title="Colour spans the lowest to highest score of the towns mapped">
          Score
        </span>
        <span className="legend-end">{lo.toFixed(2)}</span>
        <span className="legend-scale" aria-hidden="true">
          {ramp.map((hex) => (
            <span key={hex} style={{ background: hex }} />
          ))}
        </span>
        <span className="legend-end">{hi.toFixed(2)}</span>
        <span className="spacer" />
        {/* One template literal: adjacent JSX expressions get split by comment
            markers in the server renderer, fragmenting the sentence. */}
        <span className="count">
          {shown.length < plottable.length
            ? `Top ${shown.length.toLocaleString()} of ${plottable.length.toLocaleString()} mapped — the rest are in the table`
            : `${shown.length.toLocaleString()} of ${towns.length.toLocaleString()} mapped` +
              (plottable.length < towns.length ? ' — the rest have no score yet' : '')}
        </span>
      </div>
    </div>
  );
}

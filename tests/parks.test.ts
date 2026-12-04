import { describe, expect, it } from 'vitest';

import { indexParks, insidePark, parkHectares, type Park } from '../scripts/recreation';

/** A square park as one closed ring, [lat, lon] pairs. */
const square = (s: number, w: number, n: number, e: number): number[] =>
  [s, w, s, e, n, e, n, w, s, w];

describe('insidePark', () => {
  it('handles a multipolygon whose outer ring is split across ways, with a hole', () => {
    // Outer 0..1 square drawn as two open halves; inner 0.4..0.6 hole.
    const park: Park = {
      s: 0, w: 0, n: 1, e: 1,
      lines: [[0, 0, 0, 1, 1, 1], [1, 1, 1, 0, 0, 0], square(0.4, 0.4, 0.6, 0.6)],
    };
    expect(insidePark(0.2, 0.2, park)).toBe(true);
    expect(insidePark(0.5, 0.5, park)).toBe(false); // in the hole
    expect(insidePark(1.5, 0.5, park)).toBe(false);
  });
});

describe('parkHectares', () => {
  // The count this replaced scored every pocket playground like a state forest.
  // Area must not: one big park outweighs many tiny ones.
  const lat = 40.8, lon = -74.4; // west of the Hudson, well inland
  const d = 0.009; // ~1 km in latitude

  it('measures a big park as more than many small ones', () => {
    const big: Park = { s: lat - d, w: lon - d, n: lat + d, e: lon + d, lines: [square(lat - d, lon - d, lat + d, lon + d)] };
    const tiny = Array.from({ length: 30 }, (_, i): Park => {
      const y = lat - 0.02 + i * 0.0013;
      return { s: y, w: lon, n: y + 0.0002, e: lon + 0.0002, lines: [square(y, lon, y + 0.0002, lon + 0.0002)] };
    });
    const bigHa = parkHectares(lat, lon, indexParks([big]));
    const tinyHa = parkHectares(lat, lon, indexParks(tiny));
    // ~2 km x ~1.5 km of longitude = ~300 ha; sampled at 2.25 ha resolution.
    expect(bigHa).toBeGreaterThan(250);
    expect(bigHa).toBeLessThan(380);
    expect(tinyHa).toBeLessThan(bigHa / 10);
  });

  it('counts overlapping parks once', () => {
    const outer: Park = { s: lat - d, w: lon - d, n: lat + d, e: lon + d, lines: [square(lat - d, lon - d, lat + d, lon + d)] };
    expect(parkHectares(lat, lon, indexParks([outer, outer]))).toBe(parkHectares(lat, lon, indexParks([outer])));
  });
});

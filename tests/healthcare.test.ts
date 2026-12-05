import { describe, expect, it } from 'vitest';

import { bestStars, type Hospital } from '../scripts/healthcare';

const at = (id: string, stars: number | null, lat: number, lon: number): Hospital =>
  ({ id, name: id, stars, lat, lon });

describe('bestStars', () => {
  const hoboken = { lat: 40.744, lon: -74.032 };

  it('takes the best rating within 10 km, ignoring farther and unrated ones', () => {
    const hospitals = [
      at('near3', 3, 40.75, -74.05),
      at('near-unrated', null, 40.74, -74.04),
      at('far5', 5, 40.95, -74.3), // ~32 km away
    ];
    expect(bestStars(hoboken.lat, hoboken.lon, hospitals)).toBe(3);
  });

  it('does not count a hospital across the Hudson', () => {
    // Midtown Manhattan is ~5 km from Hoboken as the crow flies, but not reachable.
    expect(bestStars(hoboken.lat, hoboken.lon, [at('manhattan5', 5, 40.764, -73.955)])).toBe(0);
  });

  it('scores 0, a real "none nearby", when no rated ER is in range', () => {
    expect(bestStars(hoboken.lat, hoboken.lon, [])).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';

import { insideBoxes, WALK_KM } from '../scripts/amenities';

describe('insideBoxes', () => {
  // A town outside the fetched OSM boxes was never queried. Counting it stored
  // 0, which scored ~1,150 towns as the least walkable instead of unknown.
  it('accepts a town well inside the fetched region', () => {
    expect(insideBoxes(40.744, -74.032, WALK_KM)).toBe(true); // Hoboken
  });

  it('rejects a town that was never queried', () => {
    expect(insideBoxes(39.423, -74.494, WALK_KM)).toBe(false); // Absecon
  });

  it('rejects a town whose radius crosses the edge', () => {
    // Centre just inside the central-NJ box's southern edge (40.05).
    expect(insideBoxes(40.06, -74.5, 3)).toBe(false);
  });
});

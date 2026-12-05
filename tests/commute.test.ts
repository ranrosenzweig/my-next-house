/**
 * The commute model's geography. Each rule here replaced a commute that looked
 * plausible and was wrong: Tenafly at 32 min by "train" via a Yonkers stop
 * across the river, Scarsdale's 52 min "bus" that was a drive to Port Authority,
 * and shore towns ranked near the top by having no commute at all.
 */
import { describe, expect, it } from 'vitest';

import { westOfHudson as amenitiesWest } from '../scripts/amenities';
import { bestVia, type Station, timesToTerminal, westOfHudson as commuteWest } from '../scripts/commute';
import { westOfHudson as recreationWest } from '../scripts/recreation';
import { fetchSubject, parseProficiency } from '../scripts/schools';

const station = (lat: number, lon: number, minutes: number, terminal = false): Station =>
  ({ name: `${lat},${lon}`, lat, lon, minutes, feed: 'test', mode: 'train', ...(terminal ? { terminal } : {}) });
const town = (lat: number | null, lon: number | null) => ({ geoid: 'x', lat, lon });

describe('westOfHudson', () => {
  it('puts the towns either side of the river on the right side', () => {
    expect(commuteWest(40.925, -73.963)).toBe(true); // Tenafly
    expect(commuteWest(40.744, -74.032)).toBe(true); // Hoboken
    expect(commuteWest(40.936, -73.899)).toBe(false); // Yonkers
    expect(commuteWest(40.758, -73.986)).toBe(false); // Midtown
    expect(commuteWest(41.09, -73.92)).toBe(false); // Tarrytown, past the Tappan Zee
    expect(commuteWest(41.09, -73.95)).toBe(true); // Nyack, across from it
  });

  it('is the same line in all three copies, so no connector crosses where another does not', () => {
    // Three hand-copied centrelines: a fix to one that missed the others would
    // let amenities count a Manhattan cafe that commute correctly refuses.
    for (let lat = 40.6; lat <= 41.3; lat += 0.01) {
      for (let lon = -74.1; lon <= -73.8; lon += 0.005) {
        const c = commuteWest(lat, lon);
        expect([lat, lon, amenitiesWest(lat, lon)]).toEqual([lat, lon, c]);
        expect([lat, lon, recreationWest(lat, lon)]).toEqual([lat, lon, c]);
      }
    }
  });
});

describe('bestVia', () => {
  // West bank at 40.95 N; the river there runs along -73.92.
  const tenaflyish = town(40.95, -73.96);
  const east = station(40.95, -73.88, 30); // equally far, across the river
  const west = station(40.95, -74.04, 30);

  it('charges the detour for a stop across the Hudson', () => {
    expect(bestVia(tenaflyish, [east])! - bestVia(tenaflyish, [west])!).toBe(25);
  });

  it('prefers a slower stop on the same bank over a nominally faster one across the river', () => {
    expect(bestVia(tenaflyish, [station(40.95, -73.88, 20), west])).toBe(bestVia(tenaflyish, [west]));
  });

  it('ignores a terminal you would have to drive to, but boards one within walking range', () => {
    // Ridgewood is ~28 km from Hoboken: driving there would beat its slow local
    // stop on paper, but that is a drive into the city, not a transit commute.
    const ridgewood = town(40.98, -74.12);
    const local = station(40.98, -74.12, 70);
    const hobokenTerminal = station(40.735, -74.03, 18, true);
    expect(bestVia(ridgewood, [hobokenTerminal, local])).toBe(bestVia(ridgewood, [local]));
    const hoboken = town(40.745, -74.03);
    expect(bestVia(hoboken, [station(40.735, -74.03, 18, true)])).toBeLessThan(30);
  });

  it('gives a far-flung town a real number, not a null that renormalizes away', () => {
    const atlanticCity = town(39.36, -74.43);
    const minutes = bestVia(atlanticCity, [west]);
    expect(minutes).not.toBeNull();
    expect(minutes!).toBeGreaterThan(200);
  });

  it('is null only for a town with no location', () => {
    expect(bestVia(town(null, -74), [west])).toBeNull();
  });
});

describe('timesToTerminal', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const stops = new Map([
    ['RW', { name: 'Ridgewood', lat: 40.98, lon: -74.12 }],
    ['SEC', { name: 'Secaucus', lat: 40.76, lon: -74.08 }],
    ['HOB', { name: 'Hoboken', lat: 40.735, lon: -74.03 }],
  ]);
  const terminals = [{ name: 'hoboken', penalty: 18 }];

  it('adds the terminal\'s transfer onward to every upstream stop', () => {
    const times = enc(
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n' +
        't1,08:00:00,08:00:00,RW,1\n' +
        't1,08:30:00,08:30:00,SEC,2\n' +
        't1,08:40:00,08:40:00,HOB,3\n',
    );
    const out = timesToTerminal(times, stops, terminals);
    expect(out.get('RW')).toEqual([40 + 18]);
    expect(out.get('SEC')).toEqual([10 + 18]);
  });

  it('reads times past midnight and drops implausible durations', () => {
    const times = enc(
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n' +
        't3,23:50:00,23:50:00,RW,1\n' +
        't3,24:30:00,24:30:00,HOB,2\n' +
        't4,02:00:00,02:00:00,SEC,1\n' +
        't4,07:00:00,07:00:00,HOB,2\n',
    );
    const out = timesToTerminal(times, stops, terminals);
    expect(out.get('RW')).toEqual([40 + 18]);
    expect(out.has('SEC')).toBe(false); // 300 min is a malformed row, not a commute
  });
});

describe('parseProficiency: EDFacts suppressed bands', () => {
  it('reads a band as its midpoint and a bound at its edge', () => {
    expect(parseProficiency('55-59')).toBe(57);
    expect(parseProficiency('GE50')).toBe(50);
    expect(parseProficiency('lt10')).toBe(10);
    expect(parseProficiency(' 72.5 ')).toBe(72.5);
  });

  it('leaves suppressed or unparseable cells null rather than zero', () => {
    for (const raw of ['', 'PS', '*', 'n/a', '-1']) expect(parseProficiency(raw)).toBeNull();
  });
});

describe('vendored EDFacts files', () => {
  // ed.gov answers 403 for the originals now, so these committed copies are the
  // only source for the schools factor. A bad trim would quietly empty it.
  it.each(['math', 'rla'] as const)('%s covers NJ and NY districts', (subject) => {
    const byLea = fetchSubject(subject);
    const leas = [...byLea.keys()];
    expect(leas.filter((l) => l.startsWith('34')).length).toBeGreaterThan(400);
    expect(leas.filter((l) => l.startsWith('36')).length).toBeGreaterThan(400);
    expect([...byLea.values()].every((v) => v >= 0 && v <= 100)).toBe(true);
  });
});

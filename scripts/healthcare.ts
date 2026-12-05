/**
 * Healthcare: the best Medicare star rating among emergency hospitals within
 * 10 km of the town centre.
 *
 * Source is CMS "Hospital General Information" (Care Compare), filtered to
 * acute-care hospitals with an emergency department. The overall star rating
 * (1-5) blends mortality, safety, readmission, patient experience, and
 * timeliness. It is NOT a reputation ranking: Cooperman Barnabas, rated #1 in
 * NJ by US News, has 3 stars. Validated against the 11 hand-researched
 * healthcare scores: Pearson 0.68, Spearman 0.72 -- positive, moderate, and the
 * label says what it measures rather than claiming more.
 *
 * Scored for every town. No rated emergency hospital within 10 km scores 0, a
 * real measurement ("none nearby"), not a gap. Hospitals across the Hudson are
 * not counted, same as amenities.
 *
 * Geocoding, in order: Census batch geocoder on the street address; then the
 * ZIP's ZCTA centroid (43 hospitals, within a few km); then the city's centroid
 * (3, whose ZIPs are PO boxes with no area). Morristown Medical Center is one
 * of those three -- dropping unplaced hospitals would have made nearby towns
 * look far from care.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { strFromU8, unzipSync } from 'fflate';

import { haversineKm, westOfHudson } from './amenities';

const UA = { 'User-Agent': 'my-next-house/0.1 (personal research)' };
const CACHE = join('data', 'cache');
const CMS = 'https://data.cms.gov/provider-data/api/1/datastore/query/xubh-q36u/0';
const GAZ = 'https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2023_Gazetteer';

/** Border states too: a Rye or Phillipsburg resident's nearest ER can be in CT or PA.
 *  ponytail: no MA/VT, so far-upstate border towns may read low; none are commutable. */
const STATES = ['NJ', 'NY', 'CT', 'PA'];
export const HOSPITAL_KM = 10;

export interface Hospital { id: string; name: string; stars: number | null; lat: number; lon: number }

interface CmsRow {
  facility_id: string; facility_name: string; address: string; citytown: string;
  state: string; zip_code: string; hospital_type: string; emergency_services: string;
  hospital_overall_rating: string;
}

async function cmsRows(): Promise<CmsRow[]> {
  const rows: CmsRow[] = [];
  for (const st of STATES) {
    for (let off = 0; ; off += 500) {
      const url = `${CMS}?limit=500&offset=${off}&conditions[0][property]=state` +
        `&conditions[0][value]=${st}&conditions[0][operator]==`;
      const res = await fetch(url, { headers: UA });
      if (!res.ok) throw new Error(`CMS ${res.status}`);
      const page = ((await res.json()) as { results: CmsRow[] }).results;
      rows.push(...page);
      if (page.length < 500) break;
    }
  }
  return rows.filter((r) => r.hospital_type === 'Acute Care Hospitals' && r.emergency_services === 'Yes');
}

async function gazetteer(file: string): Promise<string[][]> {
  const res = await fetch(`${GAZ}/${file}`, { headers: UA });
  if (!res.ok) throw new Error(`Gazetteer ${res.status}`);
  const txt = strFromU8(Object.values(unzipSync(new Uint8Array(await res.arrayBuffer())))[0]!);
  return txt.split('\n').slice(1).map((l) => l.split('\t').map((c) => c.trim())).filter((c) => c.length > 6);
}

async function geocode(rows: CmsRow[]): Promise<Map<string, { lat: number; lon: number }>> {
  const at = new Map<string, { lat: number; lon: number }>();

  const csv = rows.map((r) => [r.facility_id, r.address, r.citytown, r.state, r.zip_code]
    .map((v) => `"${String(v).replace(/"/g, '')}"`).join(',')).join('\n');
  const form = new FormData();
  form.append('addressFile', new Blob([csv], { type: 'text/csv' }), 'hospitals.csv');
  form.append('benchmark', 'Public_AR_Current');
  const res = await fetch('https://geocoding.geo.census.gov/geocoder/locations/addressbatch',
    { method: 'POST', body: form, headers: UA });
  if (!res.ok) throw new Error(`Census geocoder ${res.status}`);
  for (const line of (await res.text()).split('\n')) {
    const m = /^"([^"]+)",.*?"Match",.*?"(-?[\d.]+),(-?[\d.]+)"/.exec(line);
    if (m) at.set(m[1]!, { lon: Number(m[2]), lat: Number(m[3]) });
  }

  const zcta = new Map((await gazetteer('2023_Gaz_zcta_national.zip'))
    .map((c) => [c[0]!, { lat: Number(c[5]), lon: Number(c[6]) }]));
  const place = new Map((await gazetteer('2023_Gaz_place_national.zip')).map((c) => [
    `${c[0]}|${c[3]!.replace(/ (city|town|village|borough|CDP)$/i, '').toUpperCase()}`,
    { lat: Number(c[c.length - 2]), lon: Number(c[c.length - 1]) },
  ]));
  for (const r of rows) {
    if (at.has(r.facility_id)) continue;
    const p = zcta.get(String(r.zip_code).slice(0, 5)) ?? place.get(`${r.state}|${r.citytown}`);
    if (p) at.set(r.facility_id, p);
  }
  return at;
}

async function fetchHospitals(): Promise<Hospital[]> {
  mkdirSync(CACHE, { recursive: true });
  const cached = join(CACHE, 'hospitals.json');
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8')) as Hospital[];

  const rows = await cmsRows();
  const at = await geocode(rows);
  const hospitals = rows.flatMap((r) => {
    const p = at.get(r.facility_id);
    if (!p) return []; // one far-away CT hospital; nothing within 100 km of a scored town
    const stars = /^[1-5]$/.test(r.hospital_overall_rating) ? Number(r.hospital_overall_rating) : null;
    return [{ id: r.facility_id, name: r.facility_name, stars, ...p }];
  });
  writeFileSync(cached, JSON.stringify(hospitals));
  return hospitals;
}

/** Best star rating within `km`, same side of the Hudson; 0 when none is rated. */
export function bestStars(lat: number, lon: number, hospitals: Hospital[], km = HOSPITAL_KM): number {
  const west = westOfHudson(lat, lon);
  let best = 0;
  for (const h of hospitals) {
    if (h.stars === null || h.stars <= best) continue;
    if (westOfHudson(h.lat, h.lon) !== west) continue;
    if (haversineKm(lat, lon, h.lat, h.lon) <= km) best = h.stars;
  }
  return best;
}

export async function fetchHospitalStars(
  towns: { geoid: string; lat: number | null; lon: number | null }[],
): Promise<{ byTown: Map<string, number>; hospitalCount: number }> {
  const hospitals = await fetchHospitals();
  const byTown = new Map<string, number>();
  for (const t of towns) {
    if (t.lat !== null && t.lon !== null) byTown.set(t.geoid, bestStars(t.lat, t.lon, hospitals));
  }
  return { byTown, hospitalCount: hospitals.length };
}

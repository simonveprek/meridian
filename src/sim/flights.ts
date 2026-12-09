// Ambient air-traffic layer. Entirely synthetic: real hub locations, invented
// flights. Shaped so a live feed (e.g. ADS-B) can replace `buildFlights` later.
import { distKm } from './sealanes';
import type { LonLat } from './types';

export interface Airport { code: string; city: string; at: LonLat; weight: number }
export interface Flight { id: string; from: Airport; to: Airport; km: number; period: number; offset: number; cargo: boolean }

export const AIRPORTS: Airport[] = [
  ['FRA', 'Frankfurt', 8.57, 50.03, 5], ['LHR', 'London', -0.45, 51.47, 5], ['CDG', 'Paris', 2.55, 49.01, 4],
  ['AMS', 'Amsterdam', 4.76, 52.31, 4], ['PRG', 'Prague', 14.26, 50.1, 2], ['MAD', 'Madrid', -3.57, 40.47, 3],
  ['IST', 'Istanbul', 28.75, 41.26, 4], ['DXB', 'Dubai', 55.36, 25.25, 6], ['DOH', 'Doha', 51.61, 25.27, 4],
  ['CAI', 'Cairo', 31.41, 30.12, 2], ['NBO', 'Nairobi', 36.93, -1.32, 2], ['JNB', 'Johannesburg', 28.24, -26.14, 3],
  ['LOS', 'Lagos', 3.32, 6.58, 2], ['DEL', 'Delhi', 77.1, 28.56, 4], ['BOM', 'Mumbai', 72.87, 19.09, 3],
  ['SIN', 'Singapore', 103.99, 1.36, 5], ['BKK', 'Bangkok', 100.75, 13.69, 3], ['HKG', 'Hong Kong', 113.92, 22.31, 6],
  ['PVG', 'Shanghai', 121.8, 31.14, 6], ['PEK', 'Beijing', 116.6, 40.08, 4], ['ICN', 'Seoul', 126.44, 37.46, 5],
  ['NRT', 'Tokyo', 140.39, 35.77, 5], ['TPE', 'Taipei', 121.23, 25.08, 4], ['SGN', 'Ho Chi Minh City', 106.65, 10.82, 2],
  ['SYD', 'Sydney', 151.18, -33.94, 3], ['PER', 'Perth', 115.97, -31.94, 1], ['AKL', 'Auckland', 174.79, -37.01, 1],
  ['ANC', 'Anchorage', -149.99, 61.17, 4], ['LAX', 'Los Angeles', -118.41, 33.94, 5], ['SFO', 'San Francisco', -122.38, 37.62, 3],
  ['ORD', 'Chicago', -87.9, 41.98, 4], ['DFW', 'Dallas', -97.04, 32.9, 3], ['ATL', 'Atlanta', -84.43, 33.64, 3],
  ['JFK', 'New York', -73.78, 40.64, 5], ['MIA', 'Miami', -80.29, 25.79, 3], ['YYZ', 'Toronto', -79.63, 43.68, 2],
  ['MEX', 'Mexico City', -99.07, 19.44, 2], ['BOG', 'Bogotá', -74.15, 4.7, 2], ['GRU', 'São Paulo', -46.47, -23.43, 3],
  ['EZE', 'Buenos Aires', -58.54, -34.82, 1], ['SCL', 'Santiago', -70.79, -33.39, 1], ['HNL', 'Honolulu', -157.92, 21.32, 1],
].map(([code, city, lon, lat, weight]) => ({ code, city, at: [lon, lat], weight }) as Airport);

/** Small seeded PRNG (mulberry32) so the mock layer is identical on every load. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildFlights(count = 150, seed = 42): Flight[] {
  const rand = rng(seed);
  const total = AIRPORTS.reduce((s, a) => s + a.weight, 0);
  const pick = () => {
    let r = rand() * total;
    for (const a of AIRPORTS) { r -= a.weight; if (r <= 0) return a; }
    return AIRPORTS[0];
  };
  const flights: Flight[] = [];
  let guard = 0;
  while (flights.length < count && guard++ < 5000) {
    const from = pick();
    const to = pick();
    if (from === to) continue;
    const km = distKm(from.at, to.at);
    if (km < 900 || km > 14000) continue;
    const cargo = rand() < 0.35;
    flights.push({
      id: `${cargo ? 'MC' : 'MR'} ${100 + Math.floor(rand() * 8900)}`,
      from, to, km, cargo,
      period: 24 + km / 230, // seconds per leg at display speed
      offset: rand(),
    });
  }
  return flights;
}

// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
// Hand-drawn maritime lane graph. Mock data: plausible routes through the real
// chokepoints (Suez, Malacca, Panama, Hormuz, the Cape), not AIS-derived tracks.
import type { Id, LonLat } from './types';

const R_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

export function distKm(a: LonLat, b: LonLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

const WP: Record<string, LonLat> = {
  nsea: [3.5, 53.6], dover: [1.5, 51.0], channel: [-4.8, 49.3], biscay: [-9.8, 44.3], gib: [-6.3, 35.9],
  medw: [3.5, 37.6], sicily: [11.4, 37.5], mede: [24, 34.3], said: [32.4, 31.7], suez: [33.9, 27.6],
  redmid: [38.2, 20.8], bab: [43.4, 12.5], aden: [48.5, 12.9], arab: [61, 16], hormuz: [56.8, 26.3],
  gulf: [51.8, 27], lanka: [80.6, 5.2], andaman: [95.2, 6.7], malacca: [99.8, 3.6], sing: [104.2, 1.2],
  scs: [111, 9], scsn: [115.5, 19.5], twn: [120.6, 21.4], ecs: [123.6, 30], kor: [128.6, 34], jps: [134.2, 31.6],
  jpe: [141.2, 34.6], np1: [165, 44], np2: [-160, 47], npe: [-130, 40], usw: [-120, 33.7], mexw: [-106, 18],
  panp: [-79.6, 7.4], panc: [-79.8, 9.9], carib: [-73, 14.8], yuc: [-85.8, 21.7], gom: [-90, 25.6],
  fla: [-80, 24.2], wind: [-74, 20], use: [-73, 37.2], natl: [-40, 44], canary: [-17.5, 28], waf: [-19.5, 13],
  sat: [-3, -12], guiana: [-52, 8], bne: [-33, -6], bs: [-44, -25.6], cape: [17.8, -35.6], ags: [27, -36.2],
  moz: [36, -27], mozc: [41.5, -16], som: [49.5, 1.5], horn: [52.6, 11.6], mads: [47, -28.5], mid: [66, -12],
  inds: [80, -35], ausw: [112.5, -33], sjava: [106, -10], sunda: [105.3, -6.3], karimata: [108, -2.5],
  nwa: [117.2, -18], lombok: [115.8, -9.2], javasea: [112.5, -5.2], auss: [132, -38.5], ause: [153.6, -34],
  bosp: [29.0, 41.1], blacksea: [34.5, 43.4], aegean: [25.6, 37.6], baltic: [18.5, 56.3], oresund: [12.7, 55.5],
  skag: [10.4, 58.0], guinea: [1.5, 1.5],
  coral: [156, -18], sol: [162, -8], eqp: [155, 5], mariana: [142, 20], pacs: [-170, -12], hawaii: [-157, 20],
};

const LINKS = `nsea-dover dover-channel channel-biscay biscay-gib gib-medw medw-sicily sicily-mede mede-said
said-suez suez-redmid redmid-bab bab-aden aden-arab arab-hormuz hormuz-gulf arab-lanka lanka-andaman
andaman-malacca malacca-sing sing-scs scs-scsn scsn-twn twn-ecs ecs-kor ecs-jps kor-jps twn-jps jps-jpe
jpe-np1 np1-np2 np2-npe npe-usw usw-mexw mexw-panp panp-panc panc-carib panc-yuc yuc-gom yuc-fla gom-fla
fla-use fla-wind wind-carib wind-use use-natl natl-channel natl-biscay carib-guiana guiana-bne bne-bs
bne-canary canary-gib canary-biscay waf-canary sat-waf cape-sat bs-cape cape-ags ags-moz moz-mozc mozc-som
som-horn horn-aden ags-mads mads-inds inds-ausw mads-mid mid-lanka ausw-sjava sjava-sunda sunda-karimata
karimata-sing karimata-scs nwa-lombok lombok-javasea javasea-karimata nwa-ausw ausw-auss auss-ause
ause-coral coral-sol sol-eqp eqp-mariana eqp-twn mariana-jpe mariana-jps ause-pacs pacs-hawaii hawaii-usw
hawaii-jpe blacksea-bosp bosp-aegean aegean-mede baltic-oresund oresund-skag skag-nsea waf-guinea guinea-sat`
  .split(/\s+/)
  .map((s) => s.split('-') as [string, string]);

interface Port { name: string; at: LonLat; wp: string[] }

const PORTS: Record<Id, Port[]> = {
  USA: [
    { name: 'Los Angeles', at: [-118.25, 33.72], wp: ['usw'] },
    { name: 'New York', at: [-74.0, 40.5], wp: ['use'] },
    { name: 'Houston', at: [-94.8, 29.3], wp: ['gom'] },
  ],
  MEX: [
    { name: 'Manzanillo', at: [-104.3, 19.05], wp: ['mexw'] },
    { name: 'Veracruz', at: [-96.1, 19.2], wp: ['gom'] },
  ],
  BRA: [{ name: 'Santos', at: [-46.3, -24.0], wp: ['bs'] }],
  DEU: [{ name: 'Hamburg', at: [8.5, 54.0], wp: ['nsea'] }],
  CZE: [{ name: 'Hamburg', at: [8.5, 54.0], wp: ['nsea'] }],
  NLD: [{ name: 'Rotterdam', at: [4.0, 52.0], wp: ['nsea'] }],
  GBR: [{ name: 'Felixstowe', at: [1.4, 51.95], wp: ['nsea', 'dover'] }],
  SAU: [
    { name: 'Ras Tanura', at: [50.2, 26.7], wp: ['gulf'] },
    { name: 'Jeddah', at: [39.1, 21.5], wp: ['redmid'] },
  ],
  IND: [
    { name: 'Mumbai', at: [72.8, 18.9], wp: ['arab'] },
    { name: 'Chennai', at: [80.4, 13.1], wp: ['lanka'] },
  ],
  CHN: [
    { name: 'Shanghai', at: [122.0, 31.2], wp: ['ecs'] },
    { name: 'Shenzhen', at: [114.2, 22.3], wp: ['scsn'] },
  ],
  TWN: [{ name: 'Kaohsiung', at: [120.25, 22.55], wp: ['twn'] }],
  KOR: [{ name: 'Busan', at: [129.1, 35.05], wp: ['kor'] }],
  JPN: [
    { name: 'Yokohama', at: [139.8, 35.3], wp: ['jpe'] },
    { name: 'Kobe', at: [135.2, 34.6], wp: ['jps'] },
  ],
  VNM: [
    { name: 'Ho Chi Minh', at: [107.0, 10.3], wp: ['scs'] },
    { name: 'Hai Phong', at: [106.9, 20.7], wp: ['scsn'] },
  ],
  AUS: [
    { name: 'Port Hedland', at: [118.6, -20.2], wp: ['nwa'] },
    { name: 'Sydney', at: [151.3, -33.9], wp: ['ause'] },
    { name: 'Gladstone', at: [151.5, -23.8], wp: ['coral'] },
    { name: 'Adelaide', at: [138.4, -35.1], wp: ['auss'] },
    { name: 'Fremantle', at: [115.6, -32.1], wp: ['ausw'] },
  ],
  FRA: [
    { name: 'Le Havre', at: [0.1, 49.5], wp: ['channel'] },
    { name: 'Marseille', at: [5.3, 43.2], wp: ['medw'] },
  ],
  RUS: [
    { name: 'Novorossiysk', at: [37.8, 44.6], wp: ['blacksea'] },
    { name: 'St Petersburg', at: [29.6, 59.9], wp: ['baltic'] },
    { name: 'Vladivostok', at: [131.9, 43.0], wp: ['kor'] },
  ],
  ROW: [
    { name: 'Lagos', at: [3.4, 6.3], wp: ['guinea'] },
    { name: 'Mombasa', at: [39.8, -4.1], wp: ['som', 'mozc'] },
  ],
  ZAF: [{ name: 'Durban', at: [31.1, -29.9], wp: ['moz', 'ags'] }],
};

/** Named chokepoints → waypoints. Events target every edge routed through them. */
export const CHOKEPOINTS: Record<string, { label: string; wps: string[]; aliases: string[] }> = {
  suez: { label: 'Suez Canal / Red Sea', wps: ['said', 'suez', 'bab'], aliases: ['suez', 'red sea', 'rudé moře', 'rude more', 'bab el'] },
  panama: { label: 'Panama Canal', wps: ['panp', 'panc'], aliases: ['panama'] },
  malacca: { label: 'Strait of Malacca', wps: ['malacca', 'sing'], aliases: ['malacca', 'malak', 'singapore', 'singapur'] },
  hormuz: { label: 'Strait of Hormuz', wps: ['hormuz'], aliases: ['hormuz'] },
  taiwan: { label: 'Taiwan / Luzon Strait', wps: ['twn'], aliases: ['taiwan strait', 'luzon', 'tchajwanský průliv'] },
};

const adj = new Map<string, { to: string; km: number }[]>();
for (const [a, b] of LINKS) {
  if (!WP[a] || !WP[b]) throw new Error(`sealanes: unknown waypoint in ${a}-${b}`);
  const km = distKm(WP[a], WP[b]);
  if (!adj.has(a)) adj.set(a, []);
  if (!adj.has(b)) adj.set(b, []);
  adj.get(a)!.push({ to: b, km });
  adj.get(b)!.push({ to: a, km });
}

export interface SeaRoute { path: LonLat[]; km: number; via: string[] }

const cache = new Map<string, SeaRoute | null>();

/** Shortest lane between two inland points via each country's ports (Dijkstra). */
export function seaRoute(from: LonLat, fromCountry: Id, to: LonLat, toCountry: Id): SeaRoute | null {
  const key = `${from}|${fromCountry}|${to}|${toCountry}`;
  if (cache.has(key)) return cache.get(key)!;
  const pa = PORTS[fromCountry];
  const pb = PORTS[toCountry];
  if (!pa || !pb) return null;

  const dist = new Map<string, number>();
  const prev = new Map<string, string>();
  const startPort = new Map<string, Port>();
  for (const p of pa) {
    const land = distKm(from, p.at) * 1.6; // overland leg is slow, bias towards the near port
    for (const w of p.wp) {
      const d = land + distKm(p.at, WP[w]);
      if (d < (dist.get(w) ?? Infinity)) { dist.set(w, d); startPort.set(w, p); prev.delete(w); }
    }
  }
  const done = new Set<string>();
  for (;;) {
    let cur: string | null = null;
    let best = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && d < best) { best = d; cur = k; }
    if (cur === null) break;
    done.add(cur);
    for (const { to: n, km } of adj.get(cur) ?? []) {
      const nd = best + km;
      if (nd < (dist.get(n) ?? Infinity)) { dist.set(n, nd); prev.set(n, cur); }
    }
  }
  let bestEnd: { w: string; p: Port; d: number } | null = null;
  for (const p of pb) for (const w of p.wp) {
    const d = (dist.get(w) ?? Infinity) + distKm(WP[w], p.at) + distKm(p.at, to) * 1.6;
    if (!bestEnd || d < bestEnd.d) bestEnd = { w, p, d };
  }
  if (!bestEnd || !isFinite(bestEnd.d)) { cache.set(key, null); return null; }

  const via: string[] = [];
  for (let w: string | undefined = bestEnd.w; w; w = prev.get(w)) via.unshift(w);
  const sp = startPort.get(via[0])!;
  const path: LonLat[] = [from, sp.at, ...via.map((w) => WP[w]), bestEnd.p.at, to];
  let km = 0;
  for (let i = 1; i < path.length; i++) km += distKm(path[i - 1], path[i]);
  const route = { path, km, via };
  cache.set(key, route);
  return route;
}

/** Backend chokepoint ids → the waypoint a lane must pass. */
const CHOKE_WP: Record<string, string> = {
  bab_el_mandeb: 'bab', bosporus: 'bosp', gibraltar: 'gib', hormuz: 'hormuz', malacca: 'malacca', panama: 'panc', suez: 'suez',
};

function spread(start: Map<string, number>) {
  const dist = new Map(start);
  const prev = new Map<string, string>();
  const done = new Set<string>();
  for (;;) {
    let cur: string | null = null;
    let best = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && d < best) { best = d; cur = k; }
    if (cur === null) break;
    done.add(cur);
    for (const { to: n, km } of adj.get(cur) ?? []) {
      const nd = best + km;
      if (nd < (dist.get(n) ?? Infinity)) { dist.set(n, nd); prev.set(n, cur); }
    }
  }
  return { dist, prev };
}

function trace(prev: Map<string, string>, end: string): string[] {
  const out: string[] = [];
  for (let w: string | undefined = end; w; w = prev.get(w)) out.unshift(w);
  return out;
}

/** Like `seaRoute`, but forced through the given chokepoints in travel order (the backend's routing). */
export function seaRouteVia(from: LonLat, fromCountry: Id, to: LonLat, toCountry: Id, chokepoints: string[]): SeaRoute | null {
  const must = chokepoints.map((c) => CHOKE_WP[c]).filter(Boolean);
  if (!must.length) return seaRoute(from, fromCountry, to, toCountry);
  const key = `${from}|${fromCountry}|${to}|${toCountry}|${must}`;
  if (cache.has(key)) return cache.get(key)!;
  const pa = PORTS[fromCountry];
  const pb = PORTS[toCountry];
  if (!pa || !pb) return null;

  const start = new Map<string, number>();
  const startPort = new Map<string, Port>();
  for (const p of pa) for (const w of p.wp) {
    const d = distKm(from, p.at) * 1.6 + distKm(p.at, WP[w]);
    if (d < (start.get(w) ?? Infinity)) { start.set(w, d); startPort.set(w, p); }
  }
  let leg = spread(start);
  let via: string[] = [];
  for (let i = 0; i < must.length; i++) {
    if (!isFinite(leg.dist.get(must[i]) ?? Infinity)) return seaRoute(from, fromCountry, to, toCountry);
    const part = trace(leg.prev, must[i]);
    via = via.concat(i === 0 ? part : part.slice(1));
    leg = spread(new Map([[must[i], 0]]));
  }
  let bestEnd: { w: string; p: Port; d: number } | null = null;
  for (const p of pb) for (const w of p.wp) {
    const d = (leg.dist.get(w) ?? Infinity) + distKm(WP[w], p.at) + distKm(p.at, to) * 1.6;
    if (!bestEnd || d < bestEnd.d) bestEnd = { w, p, d };
  }
  if (!bestEnd || !isFinite(bestEnd.d)) return seaRoute(from, fromCountry, to, toCountry);
  via = via.concat(trace(leg.prev, bestEnd.w).slice(1));
  const path: LonLat[] = [from, startPort.get(via[0])!.at, ...via.map((w) => WP[w]), bestEnd.p.at, to];
  let km = 0;
  for (let i = 1; i < path.length; i++) km += distKm(path[i - 1], path[i]);
  const route = { path, km, via };
  cache.set(key, route);
  return route;
}

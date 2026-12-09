// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
// Synthetic world model ("global-mock-v1"). Structure follows the spec, numbers are
// illustrative: outputs are derived from household demand through fixed input
// coefficients so the baseline is balanced by construction.
import { distKm, seaRoute } from './sealanes';
import type { Agent, Country, Edge, Id, LonLat, Mode, SectorId, SimNode, World } from './types';

const COUNTRIES: Country[] = [
  { id: 'USA', num: '840', name: 'United States', coordinates: [-77.04, 38.9], population: 10 },
  { id: 'MEX', num: '484', name: 'Mexico', coordinates: [-99.13, 19.43], population: 3 },
  { id: 'BRA', num: '076', name: 'Brazil', coordinates: [-47.88, -15.79], population: 4 },
  { id: 'DEU', num: '276', name: 'Germany', coordinates: [13.4, 52.52], population: 5 },
  { id: 'CZE', num: '203', name: 'Czechia', coordinates: [14.42, 50.08], population: 1 },
  { id: 'NLD', num: '528', name: 'Netherlands', coordinates: [4.9, 52.37], population: 1.5 },
  { id: 'GBR', num: '826', name: 'United Kingdom', coordinates: [-0.13, 51.51], population: 4 },
  { id: 'SAU', num: '682', name: 'Saudi Arabia', coordinates: [46.68, 24.71], population: 1.5 },
  { id: 'IND', num: '356', name: 'India', coordinates: [77.21, 28.61], population: 8 },
  { id: 'CHN', num: '156', name: 'China', coordinates: [116.4, 39.9], population: 12 },
  { id: 'TWN', num: '158', name: 'Taiwan', coordinates: [121.56, 25.03], population: 1.5 },
  { id: 'KOR', num: '410', name: 'South Korea', coordinates: [126.98, 37.57], population: 3 },
  { id: 'JPN', num: '392', name: 'Japan', coordinates: [139.69, 35.69], population: 6 },
  { id: 'VNM', num: '704', name: 'Vietnam', coordinates: [105.83, 21.03], population: 2.5 },
  { id: 'AUS', num: '036', name: 'Australia', coordinates: [149.13, -35.28], population: 2 },
  { id: 'ZAF', num: '710', name: 'South Africa', coordinates: [28.19, -25.75], population: 1.5 },
];

// [country, sector, place, lon, lat, relative weight]
const SITES: [Id, SectorId, string, number, number, number][] = [
  ['USA', 'energy', 'Houston', -95.37, 29.76, 9],
  ['USA', 'electronics', 'San Jose', -121.89, 37.34, 4],
  ['USA', 'automotive', 'Detroit', -83.05, 42.33, 7],
  ['USA', 'food', 'Des Moines', -93.62, 41.59, 9],
  ['USA', 'consumer', 'Atlanta', -84.39, 33.75, 4],
  ['MEX', 'automotive', 'Puebla', -98.2, 19.04, 4],
  ['MEX', 'consumer', 'Monterrey', -100.32, 25.69, 3],
  ['BRA', 'energy', 'Rio de Janeiro', -43.17, -22.91, 4],
  ['BRA', 'metals', 'Belo Horizonte', -43.94, -19.92, 6],
  ['BRA', 'food', 'Cuiabá', -56.1, -15.6, 8],
  ['DEU', 'automotive', 'Stuttgart', 9.18, 48.78, 8],
  ['DEU', 'consumer', 'Frankfurt', 8.68, 50.11, 4],
  ['DEU', 'metals', 'Duisburg', 6.76, 51.43, 3],
  ['CZE', 'automotive', 'Mladá Boleslav', 14.91, 50.41, 3],
  ['NLD', 'food', 'Rotterdam', 4.48, 51.92, 5],
  ['GBR', 'automotive', 'Sunderland', -1.38, 54.9, 2],
  ['SAU', 'energy', 'Dhahran', 50.11, 26.29, 12],
  ['IND', 'metals', 'Jamshedpur', 86.2, 22.8, 4],
  ['IND', 'food', 'Ludhiana', 75.85, 30.9, 6],
  ['IND', 'consumer', 'Mumbai', 72.88, 19.08, 4],
  ['CHN', 'metals', 'Tangshan', 118.18, 39.63, 10],
  ['CHN', 'electronics', 'Shenzhen', 114.06, 22.54, 8],
  ['CHN', 'automotive', 'Shanghai', 121.47, 31.23, 7],
  ['CHN', 'food', 'Zhengzhou', 113.63, 34.75, 6],
  ['CHN', 'consumer', 'Yiwu', 120.07, 29.3, 12],
  ['TWN', 'electronics', 'Hsinchu', 120.97, 24.8, 11],
  ['KOR', 'electronics', 'Suwon', 127.03, 37.26, 7],
  ['KOR', 'automotive', 'Ulsan', 129.31, 35.54, 5],
  ['JPN', 'electronics', 'Osaka', 135.5, 34.69, 5],
  ['JPN', 'automotive', 'Nagoya', 137.15, 35.08, 8],
  ['VNM', 'electronics', 'Bắc Ninh', 106.07, 21.18, 4],
  ['VNM', 'consumer', 'Ho Chi Minh City', 106.63, 10.82, 5],
  ['VNM', 'food', 'Cần Thơ', 105.75, 10.04, 3],
  ['AUS', 'energy', 'Gladstone', 151.26, -23.85, 6],
  ['AUS', 'metals', 'Port Hedland', 118.58, -20.31, 9],
  ['AUS', 'food', 'Adelaide', 138.6, -34.93, 4],
  ['ZAF', 'metals', 'Johannesburg', 28.05, -26.2, 5],
];

/** Units of input per unit of output (simplified Leontief recipe). */
export const RECIPE: Record<SectorId, Partial<Record<SectorId, number>>> = {
  energy: {},
  metals: { energy: 0.3 },
  electronics: { metals: 0.2, energy: 0.15 },
  automotive: { metals: 0.35, electronics: 0.25, energy: 0.1 },
  food: { energy: 0.2 },
  consumer: { electronics: 0.3, metals: 0.1, energy: 0.1 },
};

/** Final demand per unit of population weight. */
const HOUSEHOLD_DEMAND: Partial<Record<SectorId, number>> = {
  consumer: 1.0,
  food: 1.2,
  energy: 0.6,
  automotive: 0.5,
  electronics: 0.3,
};

const LAND_BLOCS: Id[][] = [['DEU', 'CZE', 'NLD'], ['USA', 'MEX'], ['CHN', 'VNM']];
const sameBloc = (a: Id, b: Id) => a === b || LAND_BLOCS.some((g) => g.includes(a) && g.includes(b));

const AGENTS: Omit<Agent, 'decisionIntervalTicks'>[] = [
  { id: 'agent-bohemia', name: 'Bohemia Motors', kind: 'manufacturer', controlledNodeIds: ['CZE:automotive'], objectives: ['Keep the line running', 'Avoid input stock-outs'], policy: 'llm' },
  { id: 'agent-rhein', name: 'Rhein Auto Group', kind: 'manufacturer', controlledNodeIds: ['DEU:automotive'], objectives: ['Keep the line running'], policy: 'llm' },
  { id: 'agent-lakes', name: 'Great Lakes Auto', kind: 'manufacturer', controlledNodeIds: ['USA:automotive'], objectives: ['Keep the line running'], policy: 'llm' },
  { id: 'agent-chubu', name: 'Chubu Motor', kind: 'manufacturer', controlledNodeIds: ['JPN:automotive'], objectives: ['Keep the line running'], policy: 'llm' },
  { id: 'agent-yiwu', name: 'Yiwu Goods Collective', kind: 'manufacturer', controlledNodeIds: ['CHN:consumer'], objectives: ['Serve export orders'], policy: 'llm' },
  { id: 'agent-saigon', name: 'Saigon Consumer Co.', kind: 'manufacturer', controlledNodeIds: ['VNM:consumer'], objectives: ['Serve export orders'], policy: 'llm' },
  { id: 'agent-atlantic', name: 'Atlantic Retail', kind: 'retailer', controlledNodeIds: ['USA:households'], objectives: ['Keep shelves stocked'], policy: 'llm' },
  { id: 'agent-euro', name: 'Euro Distribution', kind: 'retailer', controlledNodeIds: ['DEU:households', 'CZE:households', 'NLD:households'], objectives: ['Keep shelves stocked'], policy: 'llm' },
  { id: 'agent-tangshan', name: 'Tangshan Steel', kind: 'supplier', controlledNodeIds: ['CHN:metals'], objectives: ['Fill orders under constrained energy'], policy: 'rule_based' },
];

export function buildWorld(): World {
  const nodes: SimNode[] = [];
  const edges: Edge[] = [];
  const countryById = new Map(COUNTRIES.map((c) => [c.id, c]));

  for (const [countryId, sector, place, lon, lat, weight] of SITES) {
    nodes.push({
      idx: nodes.length, id: `${countryId}:${sector}`, countryId, kind: 'sector', sector, place,
      lonLat: [lon, lat], weight, baseOutput: 0, capacity: 0, inputs: [], outEdges: [],
    });
  }
  for (const c of COUNTRIES) {
    nodes.push({
      idx: nodes.length, id: `${c.id}:households`, countryId: c.id, kind: 'households', place: 'Households',
      lonLat: c.coordinates, weight: c.population, baseOutput: 0, capacity: 0, inputs: [], outEdges: [],
    });
  }

  const demandOn = new Float64Array(nodes.length);
  const producers = (k: SectorId) => nodes.filter((n) => n.sector === k);

  function link(supplier: SimNode, buyer: SimNode, k: SectorId): Pick<Edge, 'mode' | 'leadTime' | 'distanceKm' | 'path' | 'via'> {
    const a = supplier.lonLat;
    const b = buyer.lonLat;
    const direct = distKm(a, b);
    let mode: Mode = 'sea';
    if (sameBloc(supplier.countryId, buyer.countryId)) mode = 'land';
    else if (k === 'electronics') mode = 'air';
    if (mode === 'sea') {
      const r = seaRoute(a, supplier.countryId, b, buyer.countryId);
      if (r) return { mode, leadTime: 2 + Math.ceil(r.km / 850), distanceKm: r.km, path: r.path, via: r.via };
      mode = 'air';
    }
    const path: LonLat[] = [a, b];
    if (mode === 'air') return { mode, leadTime: direct > 9000 ? 3 : 2, distanceKm: direct, path, via: [] };
    return { mode, leadTime: 1 + Math.ceil(direct / 700), distanceKm: direct, path, via: [] };
  }

  function source(buyer: SimNode, k: SectorId, need: number, coef: number) {
    const ranked = producers(k)
      .filter((p) => p.idx !== buyer.idx)
      .map((p) => ({
        p,
        score: (p.weight * (p.countryId === buyer.countryId ? 3 : 1)) / (1 + distKm(p.lonLat, buyer.lonLat) / 5000),
      }))
      .sort((x, y) => y.score - x.score || x.p.idx - y.p.idx)
      .slice(0, 3);
    const active = ranked.slice(0, 2);
    const total = active.reduce((s, r) => s + r.score, 0);
    const input = { commodity: k, need, coef, edges: [] as number[] };
    const inputIdx = buyer.inputs.length;
    buyer.inputs.push(input);
    ranked.forEach((r, i) => {
      const share = i < 2 ? r.score / total : 0;
      const e: Edge = {
        idx: edges.length, id: `${r.p.id}>${buyer.id}`, supplier: r.p.idx, buyer: buyer.idx, buyerInput: inputIdx,
        commodity: k, baseFlow: need * share, share0: share, candidate: i >= 2, ...link(r.p, buyer, k),
      };
      edges.push(e);
      input.edges.push(e.idx);
      r.p.outEdges.push(e.idx);
      demandOn[r.p.idx] += e.baseFlow;
    });
  }

  for (const n of nodes) {
    if (n.kind !== 'households') continue;
    for (const [k, perCapita] of Object.entries(HOUSEHOLD_DEMAND) as [SectorId, number][]) source(n, k, perCapita * n.weight, 1);
  }
  // Downstream sectors first so every node's demand is known before it sources inputs.
  for (const sector of ['consumer', 'automotive', 'food', 'electronics', 'metals', 'energy'] as SectorId[]) {
    for (const n of producers(sector)) {
      n.baseOutput = demandOn[n.idx];
      n.capacity = n.baseOutput * 1.15 + n.weight * 0.12;
      for (const [k, coef] of Object.entries(RECIPE[sector]) as [SectorId, number][]) {
        if (coef > 0 && n.baseOutput > 0) source(n, k, coef * n.baseOutput, coef);
      }
    }
  }

  return {
    id: 'global-mock-v1',
    countries: COUNTRIES,
    nodes,
    edges,
    agents: AGENTS.map((a) => ({ ...a, decisionIntervalTicks: 7 })),
    nodeById: new Map(nodes.map((n) => [n.id, n])),
    countryById,
    countryByNum: new Map(COUNTRIES.map((c) => [c.num, c])),
  };
}

export const world = buildWorld();

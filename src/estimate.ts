// A deliberately rough answer to "I ordered something from X, when does it arrive if this happens?".
// It reads one lane out of the simulated run and adds flat allowances. It is not a forecast.
import type { RunSet, World, WorldEvent } from './sim/types';

export interface DeliveryEstimate {
  item: string;
  from: string;
  to: string;
  /** True when the text named no destination and one was assumed. */
  assumedTo: boolean;
  mode: string;
  normalDays: number;
  days: number;
  why: string[];
}

const ORDER = /\b(order(ed|ing)?|gift|present|parcel|package|deliver(y|ed|ing)?|bought|buy(ing)?|purchase[d]?|shipment of my|shipping my)\b/i;
const ITEM = /\b(gift|present|parcel|package|phone|laptop|car|order)\b/i;
/** Customs clearance and the last mile, the same in both cases. */
const HANDLING_DAYS = 3;
const DEFAULT_TO = ['CZE', 'DEU', 'USA'];

const ALIASES: Record<string, string[]> = {
  CHN: ['china', 'chinese', 'čín'], TWN: ['taiwan'], USA: ['usa', 'united states', 'america', 'the us'], DEU: ['germany', 'german', 'německ'],
  CZE: ['czech', 'česk', 'cesk', 'prague'], JPN: ['japan'], KOR: ['korea'], IND: ['india'], FRA: ['france', 'french'], NLD: ['netherlands', 'dutch', 'holland'],
  BRA: ['brazil'], RUS: ['russia'], SAU: ['saudi'],
};

/** Countries a lower-cased text names, in the order they appear. */
export function countriesIn(world: World, low: string) {
  return world.countries
    .map((c) => ({ c, at: Math.min(...[c.name.toLowerCase(), ...(ALIASES[c.id] ?? [])].map((a) => { const i = low.indexOf(a); return i < 0 ? Infinity : i; })) }))
    .filter((x) => x.at < Infinity).sort((x, y) => x.at - y.at);
}

/** Returns null unless the text reads like a personal order and the world has a lane to estimate on. */
export function deliveryEstimate(world: World, runSet: RunSet, events: WorldEvent[]): DeliveryEstimate | null {
  const text = events.map((e) => `${e.sourceText ?? ''} ${e.title} ${e.description ?? ''}`).join(' ');
  if (!ORDER.test(text)) return null;
  const low = text.toLowerCase();
  const found = countriesIn(world, low);
  if (!found.length) return null;
  const after = (word: string) => found.find((x) => new RegExp(`\\b${word}\\s+(the\\s+)?$`).test(low.slice(0, x.at)));
  const origin = (after('from') ?? found[0]).c;
  const named = after('to');
  const dest = named && named.c.id !== origin.id ? named.c : world.countries.find((c) => DEFAULT_TO.includes(c.id) && c.id !== origin.id) ?? null;
  if (!dest) return null;

  const run = runSet.runs.adaptive, base = runSet.runs.baseline;
  const E = run.nEdges, N = run.nNodes;
  const lanes = world.edges.filter((e) => !e.candidate && e.baseFlow > 0 && world.nodes[e.supplier].countryId === origin.id && world.nodes[e.buyer].countryId === dest.id);
  if (!lanes.length) return null;
  // A parcel takes the fastest lane that carries consumer goods, else the fastest lane there is.
  const pick = (list: typeof lanes) => [...list].sort((a, b) => a.leadTime - b.leadTime)[0];
  const lane = pick(lanes.filter((e) => e.commodity === 'consumer')) ?? pick(lanes);

  const first = Math.min(...events.map((e) => e.startTick)), last = Math.min(run.horizon, Math.max(...events.map((e) => e.endTickExclusive)));
  const why: string[] = [];
  // 1. Slower transit: lead-time shocks on this lane.
  let slow = 1;
  for (const fx of events.flatMap((e) => e.effects)) if (fx.metric === 'lead_time' && fx.edgeIds?.includes(lane.id)) slow *= fx.multiplier;
  const transit = lane.leadTime * slow;
  if (slow > 1.01) why.push(`transit takes ${Math.round((slow - 1) * 100)}% longer`);
  // 2. Queue: if the lane carries less than usual, parcels wait their turn.
  let now = 0, normal = 0;
  for (let t = first; t < last; t++) { now += run.edgeFlow[t * E + lane.idx]; normal += base.edgeFlow[t * E + lane.idx]; }
  const carried = normal > 0 ? Math.min(1, now / normal) : 1;
  const queue = Math.min(30, lane.leadTime * (1 / Math.max(carried, 0.2) - 1));
  if (queue > 0.5) why.push(`the lane carries ${Math.round(carried * 100)}% of its normal volume`);
  // 3. Making it: if the maker is producing less, the order waits for stock.
  let made = 1;
  for (let t = first; t < last; t++) made = Math.min(made, run.nodeRatio[t * N + lane.supplier]);
  const stock = Math.min(21, (1 - made) * 14);
  if (stock > 0.5) why.push(`the supplier's output drops to ${Math.round(made * 100)}%`);

  const m = ITEM.exec(text)?.[1].toLowerCase() ?? 'order';
  return {
    item: m === 'present' ? 'gift' : m, from: origin.name, to: dest.name, assumedTo: !named || named.c.id === origin.id,
    mode: lane.transport ?? lane.mode, normalDays: Math.round(lane.leadTime + HANDLING_DAYS), days: Math.round(transit + queue + stock + HANDLING_DAYS), why,
  };
}

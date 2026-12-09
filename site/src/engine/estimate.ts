// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
// A deliberately rough answer to "I ordered something from X, when does it arrive if this happens,
// and is there a better way to get it?". It reads lanes out of the simulated run and adds flat
// allowances. It is not a forecast.
import type { Edge, RunSet, World, WorldEvent } from './sim/types';
import { countriesIn } from './scene';

export interface Proposal {
  /** One sentence the UI can show as it is. */
  text: string;
  /** The lane to draw on the globe, when there is a better one. */
  edgeIdx: number | null;
  /** Where the goods would come from and how long it would take, when there is a better lane. */
  source?: string;
  days?: number;
}

export interface DeliveryEstimate {
  item: string;
  from: string;
  fromId: string;
  to: string;
  /** True when the text named no destination and one was assumed. */
  assumedTo: boolean;
  mode: string;
  normalDays: number;
  days: number;
  why: string[];
  /** What the simulation suggests doing about the delay; null when there is no delay. */
  proposal: Proposal | null;
}

const ORDER = /\b(order(s|ed|ing)?|manufacturer|factory|plant|supplier|needs?|gift|present|parcel|package|deliver(y|ed|ing)?|bought|buy(ing)?|purchas(e|ed|ing)|procur(e|ed|ing|ement)|sourc(e|ed|ing)|shipment|manager)\b/i;
const ITEM = /\b(gift|present|parcel|package|phone|laptop|displays?|screens?|chips?|parts?|components?|batter(y|ies)|shipment|order)\b/i;
/** Customs clearance and the last mile, the same in every case. */
const HANDLING_DAYS = 3;
const DEFAULT_TO = ['CZE', 'DEU', 'USA'];

const WARLIKE = /\b(attack|invad|invasion|blockad|bomb|war\b|strike)/;
/** Returns null unless the text reads like an order and the world has a lane to estimate on. */
export function deliveryEstimate(world: World, runSet: RunSet, events: WorldEvent[]): DeliveryEstimate | null {
  const text = events.map((e) => `${e.sourceText ?? ''} ${e.title} ${e.description ?? ''}`).join(' ');
  if (!ORDER.test(text)) return null;
  const low = text.toLowerCase();
  const found = countriesIn(world, low);
  if (!found.length) return null;
  const after = (word: string) => found.find((x) => new RegExp(`\\b${word}\\s+(the\\s+)?$`).test(low.slice(0, x.at)));
  const origin = (after('from') ?? found[0]).c;
  // The buyer: "to X", else "in X" (a manufacturer in X), else any other country the sentence names.
  // A country that is only named as a party to the fighting is not where the parcel is going.
  const fighting = (x: { c: { name: string }; at: number }) => /\b(attack\w*|invad\w*|invasion of|blockad\w*|bomb\w*|strikes?|war (with|on|against|in|between)|and|against)\s+(the\s+)?$/.test(low.slice(0, x.at)) && WARLIKE.test(low)
    || /^\W*(attack|invade|blockade|bomb|strike)s?\b/.test(low.slice(x.at + x.c.name.length));
  const named = after('to') ?? after('in') ?? found.find((x) => x.c.id !== origin.id && !fighting(x));
  const dest = named && named.c.id !== origin.id ? named.c : world.countries.find((c) => DEFAULT_TO.includes(c.id) && c.id !== origin.id) ?? null;
  if (!dest) return null;

  const run = runSet.runs.adaptive, base = runSet.runs.baseline;
  const E = run.nEdges, N = run.nNodes;
  const country = (node: number) => world.nodes[node].countryId;
  const into = world.edges.filter((e) => !e.hidden && country(e.buyer) === dest.id && country(e.supplier) !== dest.id);
  const lanes = into.filter((e) => !e.candidate && e.baseFlow > 0 && country(e.supplier) === origin.id);
  if (!lanes.length) return null;
  // A parcel takes the fastest lane that carries consumer goods, else the fastest lane there is.
  const pick = (list: Edge[]) => [...list].sort((a, b) => a.leadTime - b.leadTime)[0];
  const lane = pick(lanes.filter((e) => e.commodity === 'consumer')) ?? pick(lanes);

  const first = Math.min(...events.map((e) => e.startTick)), last = Math.min(run.horizon, Math.max(...events.map((e) => e.endTickExclusive)));
  const effects = events.flatMap((e) => e.effects);
  /** Days door to door on one lane while the events are active, with the reasons for any delay. */
  const time = (e: Edge) => {
    const why: string[] = [];
    // 1. Slower transit: lead-time shocks on this lane.
    let slow = 1;
    for (const fx of effects) if (fx.metric === 'lead_time' && fx.edgeIds?.includes(e.id)) slow *= fx.multiplier;
    if (slow > 1.01) why.push(`transit takes ${Math.round((slow - 1) * 100)}% longer`);
    // 2. Queue: if the lane carries less than usual, shipments wait their turn. A lane not in use today has no queue.
    let now = 0, normal = 0;
    for (let t = first; t < last; t++) { now += run.edgeFlow[t * E + e.idx]; normal += base.edgeFlow[t * E + e.idx]; }
    const carried = normal > 0 ? Math.min(1, now / normal) : 1;
    const queue = Math.min(30, e.leadTime * (1 / Math.max(carried, 0.2) - 1));
    if (queue > 0.5) why.push(`the lane carries ${Math.round(carried * 100)}% of its normal volume`);
    // 3. Making it: if the maker is producing less, the order waits for stock.
    let made = 1;
    for (let t = first; t < last; t++) made = Math.min(made, run.nodeRatio[t * N + e.supplier]);
    const stock = Math.min(21, (1 - made) * 14);
    if (stock > 0.5) why.push(`the supplier's output drops to ${Math.round(made * 100)}%`);
    return { days: Math.round(e.leadTime * slow + queue + stock + HANDLING_DAYS), why };
  };

  const mine = time(lane);
  const normalDays = Math.round(lane.leadTime + HANDLING_DAYS);
  const modeOf = (e: Edge) => e.transport ?? e.mode;

  // The proposal: every other way the same kind of goods can reach the buyer's country, timed under the same events.
  let proposal: Proposal | null = null;
  if (mine.days > normalDays) {
    // Never propose buying from another country the scenario is about: in a war that is the other belligerent.
    const involved = new Set(found.map((x) => x.c.id).filter((id) => id !== origin.id && id !== dest.id));
    const options = into.filter((e) => e.idx !== lane.idx && e.commodity === lane.commodity && !involved.has(country(e.supplier))).map((e) => ({ e, ...time(e) })).sort((a, b) => a.days - b.days);
    const best = options[0];
    if (best && best.days <= mine.days - 1) {
      const from = world.countryById.get(country(best.e.supplier))?.name ?? 'another supplier';
      const how = country(best.e.supplier) === origin.id
        ? `Keep the supplier in ${origin.name} but switch to ${modeOf(best.e)}`
        : `Source from ${world.nodes[best.e.supplier].place}, ${from}, by ${modeOf(best.e)}`;
      const saved = mine.days - best.days;
      proposal = {
        edgeIdx: best.e.idx, days: best.days, source: `${world.nodes[best.e.supplier].place}, ${from}, by ${modeOf(best.e)}`,
        text: `${how}: about ${best.days} days, ${saved} day${saved === 1 ? '' : 's'} sooner${best.e.candidate ? ', on a lane that is not in use today' : ''}.`,
      };
    } else {
      proposal = { edgeIdx: null, text: `No faster route exists in this model, so the ${modeOf(lane)} lane from ${origin.name} is still the best option.` };
    }
  }

  const m = ITEM.exec(text)?.[1].toLowerCase() ?? 'order';
  return {
    item: m === 'present' ? 'gift' : m, from: origin.name, fromId: origin.id, to: dest.name, assumedTo: !named || named.c.id === origin.id,
    mode: modeOf(lane), normalDays, days: mine.days, why: mine.why, proposal,
  };
}

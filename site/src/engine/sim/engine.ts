// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
// Deterministic tick engine (spec §6) running client-side as a stand-in for the
// backend. Same inputs → same Run. The "agents" here are a scripted policy that
// emits the typed actions an LLM agent would propose; the engine validates them.
import { SECTOR_LABEL } from './types';
import type { Edge, Id, RecordType, Run, RunSet, ScenarioKind, SimNode, SimulationRecord, World, WorldEvent } from './types';

export const HORIZON = 90;
const SAFETY_SECTOR = 5;
const SAFETY_HOUSEHOLD = 4;
const OUTPUT_STOCK_DAYS = 2;
const ADJUST_DAYS = 5;
const EDGE_HEADROOM = 1.3; // a lane can carry 30 % more than its planned flow
const PRICE_SENSITIVITY = 2;
const PRICE_SMOOTHING = 0.25;
const DECISION_INTERVAL = 7;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pct = (v: number) => `${Math.round(v * 100)}%`;
const qty = (v: number) => (v >= 10 ? v.toFixed(0) : v.toFixed(2));

export function nodeLabel(world: World, n: SimNode): string {
  const c = world.countryById.get(n.countryId)!;
  return n.kind === 'households' ? `${c.name} households` : `${n.place} ${SECTOR_LABEL[n.sector!].toLowerCase()}`;
}

export interface Resolved { ev: WorldEvent; cap: [number, number][]; dem: [number, number][]; edge: [number, number][]; lead: [number, number][] }

export function resolve(world: World, ev: WorldEvent): Resolved {
  const r: Resolved = { ev, cap: [], dem: [], edge: [], lead: [] };
  for (const fx of ev.effects) {
    const m = fx.multiplier;
    const nodes: SimNode[] = [];
    const edges: Edge[] = [];
    if (fx.nodeIds || fx.edgeIds) {
      const want = new Set(fx.edgeIds ?? []);
      for (const id of fx.nodeIds ?? []) { const n = world.nodeById.get(id); if (n) nodes.push(n); }
      if (want.size) for (const e of world.edges) if (want.has(e.id)) edges.push(e);
    } else for (const id of fx.targetIds) {
      if (fx.targetType === 'sector') { const n = world.nodeById.get(id); if (n) nodes.push(n); }
      else if (fx.targetType === 'trade_edge') { const e = world.edges.find((x) => x.id === id); if (e) edges.push(e); }
      else {
        nodes.push(...world.nodes.filter((n) => n.countryId === id));
        edges.push(...world.edges.filter((e) => {
          const s = world.nodes[e.supplier].countryId;
          const b = world.nodes[e.buyer].countryId;
          return s !== b && (s === id || b === id);
        }));
      }
    }
    if (fx.metric === 'production_capacity') for (const n of nodes) if (n.kind === 'sector') r.cap.push([n.idx, m]);
    if (fx.metric === 'demand') for (const n of nodes) if (n.kind === 'households') r.dem.push([n.idx, m]);
    if (fx.metric === 'trade_capacity') for (const e of edges) r.edge.push([e.idx, m]);
    if (fx.metric === 'lead_time') for (const e of edges) r.lead.push([e.idx, m]);
  }
  return r;
}

export function simulate(world: World, allEvents: WorldEvent[], scenario: ScenarioKind, horizon = HORIZON): Run {
  const { nodes, edges, countries } = world;
  const N = nodes.length;
  const E = edges.length;
  const C = countries.length;
  const T = horizon;
  const events = scenario === 'baseline' ? [] : allEvents.map((e) => resolve(world, e));
  const adaptive = scenario === 'adaptive';
  const countryIdx = new Map(countries.map((c, i) => [c.id, i]));

  const run: Run = {
    scenario, horizon: T, nNodes: N, nEdges: E, nCountries: C,
    nodeRatio: new Float32Array((T + 1) * N).fill(1),
    nodeCover: new Float32Array((T + 1) * N),
    nodePrice: new Float32Array((T + 1) * N).fill(1),
    edgeFlow: new Float32Array((T + 1) * E),
    countryStress: new Float32Array((T + 1) * C),
    metrics: {
      fulfillment: new Float32Array(T + 1).fill(1), production: new Float32Array(T + 1).fill(1),
      price: new Float32Array(T + 1).fill(1), coverage: new Float32Array(T + 1),
      trade: new Float32Array(T + 1).fill(1), unmet: new Float32Array(T + 1),
    },
    log: [],
    shipments: { n: 0, edge: new Int32Array(0), dispatch: new Float32Array(0), arrival: new Float32Array(0), qty: new Float32Array(0) },
  };

  // ── state ────────────────────────────────────────────────────────────────
  const safety: number[] = nodes.map((n) => (n.kind === 'households' ? SAFETY_HOUSEHOLD : SAFETY_SECTOR));
  const inv = nodes.map((n, i) => n.inputs.map((inp) => inp.need * safety[i]));
  const transit = nodes.map((n) => n.inputs.map((inp) => inp.edges.reduce((s, e) => s + edges[e].baseFlow * edges[e].leadTime, 0)));
  const outInv = nodes.map((n) => n.baseOutput * OUTPUT_STOCK_DAYS);
  const ema = nodes.map((n) => n.baseOutput);
  const share = edges.map((e) => e.share0);
  const price = new Float64Array(N).fill(1);
  const prod = new Float64Array(N);
  const order = new Float64Array(E);
  const capM = new Float64Array(N);
  const demM = new Float64Array(N);
  const edgeM = new Float64Array(E);
  const leadM = new Float64Array(E);
  const ordAcc = new Float64Array(E);
  const shipAcc = new Float64Array(E);
  const reqAcc = new Float64Array(N);
  const supShipAcc = new Float64Array(N);
  const arrivals = new Map<number, [number, number][]>();
  const sh = { edge: [] as number[], dispatch: [] as number[], arrival: [] as number[], qty: [] as number[] };
  let pending: (() => void)[] = [];

  const lowProd = new Uint8Array(N);
  const shortInput = nodes.map((n) => n.inputs.map(() => null as Id | null));
  const problemRec: (Id | null)[] = nodes.map(() => null);
  const eventRec = new Map<Id, Id>();
  const nodeEvents: Id[][] = nodes.map(() => []);
  const edgeEvents: Id[][] = edges.map(() => []);

  let seq = 0;
  function record(tick: number, type: RecordType, entityIds: Id[], text: string, detail: string | undefined, causeIds: (Id | null | undefined)[]): Id {
    const id = `${scenario}-${seq}`;
    const countryIds = [...new Set(entityIds.map((e) => e.split(/[:>]/)[0]).filter((c) => countryIdx.has(c)))];
    run.log.push({ id, sequence: seq++, tick, type, entityIds, countryIds, text, detail, causeIds: [...new Set(causeIds.filter((c): c is Id => !!c))] });
    return id;
  }
  function dispatch(e: number, q: number, t0: number, t1: number) {
    sh.edge.push(e); sh.dispatch.push(t0); sh.arrival.push(t1); sh.qty.push(q);
    if (!arrivals.has(t1)) arrivals.set(t1, []);
    arrivals.get(t1)!.push([e, q]);
  }

  for (const e of edges) {
    if (e.baseFlow <= 0) continue;
    for (let d = 1; d <= e.leadTime; d++) dispatch(e.idx, e.baseFlow, d - e.leadTime, d);
  }
  for (const n of nodes) run.nodeCover[n.idx] = safety[n.idx];
  for (const e of edges) run.edgeFlow[e.idx] = e.baseFlow;
  const coverNodes = nodes.filter((n) => n.inputs.length > 0);
  run.metrics.coverage[0] = coverNodes.reduce((s, n) => s + safety[n.idx], 0) / coverNodes.length;

  const totalBaseOutput = nodes.reduce((s, n) => s + n.baseOutput, 0);
  const totalBaseFlow = edges.reduce((s, e) => s + e.baseFlow, 0);
  let unmetCum = 0;

  const use = (n: SimNode, j: number) =>
    n.kind === 'households'
      ? n.inputs[j].need * demM[n.idx]
      : n.inputs[j].need * clamp(n.baseOutput > 0 ? ema[n.idx] / n.baseOutput : 1, 0.5, 1.6);
  const inputCauses = (n: SimNode, j: number): (Id | null | undefined)[] => {
    const out: (Id | null | undefined)[] = [];
    for (const ei of n.inputs[j].edges) {
      if (share[ei] <= 0.01) continue;
      out.push(problemRec[edges[ei].supplier]);
      for (const evId of edgeEvents[ei]) out.push(eventRec.get(evId));
      for (const evId of nodeEvents[edges[ei].supplier]) out.push(eventRec.get(evId));
    }
    return out;
  };

  // ── tick loop ────────────────────────────────────────────────────────────
  for (let t = 1; t <= T; t++) {
    // 1–2. events → effective parameters
    capM.fill(1); demM.fill(1); edgeM.fill(1); leadM.fill(1);
    for (const l of nodeEvents) l.length = 0;
    for (const l of edgeEvents) l.length = 0;
    for (const r of events) {
      const { ev } = r;
      const affected = () => [...new Set([...r.cap, ...r.dem].map(([i]) => nodes[i].id))];
      if (t === Math.max(1, ev.startTick)) {
        eventRec.set(ev.id, record(t, 'event_started', affected(), `Event begins: ${ev.title}`,
          ev.effects.map((f) => `${f.metric.replace('_', ' ')} ×${f.multiplier.toFixed(2)} on ${f.label ?? f.targetIds.join(', ')}`).join(' · '), []));
      }
      if (t === ev.endTickExclusive) record(t, 'event_ended', affected(), `Event ends: ${ev.title}`, undefined, [eventRec.get(ev.id)]);
      if (t < ev.startTick || t >= ev.endTickExclusive) continue;
      for (const [i, m] of r.cap) { capM[i] *= m; nodeEvents[i].push(ev.id); }
      for (const [i, m] of r.dem) { demM[i] *= m; nodeEvents[i].push(ev.id); }
      for (const [i, m] of r.edge) { edgeM[i] *= m; edgeEvents[i].push(ev.id); }
      for (const [i, m] of r.lead) { leadM[i] *= m; edgeEvents[i].push(ev.id); }
    }
    for (let i = 0; i < N; i++) { capM[i] = clamp(capM[i], 0, 2); demM[i] = clamp(demM[i], 0, 3); }
    for (let i = 0; i < E; i++) { edgeM[i] = clamp(edgeM[i], 0, 2); leadM[i] = clamp(leadM[i], 0.25, 5); }

    // 3. receive shipments
    for (const [ei, q] of arrivals.get(t) ?? []) {
      const e = edges[ei];
      inv[e.buyer][e.buyerInput] += q;
      transit[e.buyer][e.buyerInput] = Math.max(0, transit[e.buyer][e.buyerInput] - q);
    }

    // 4. actions approved last cycle
    for (const apply of pending) apply();
    pending = [];

    // 5. production and final consumption
    let demandTotal = 0;
    let fulfilledTotal = 0;
    const limiting = new Int16Array(N).fill(-2); // -2 none, -1 capacity, ≥0 input index
    const hhShort: string[][] = nodes.map(() => []);
    for (const n of nodes) {
      const i = n.idx;
      if (n.kind === 'households') {
        let d = 0;
        let f = 0;
        n.inputs.forEach((inp, j) => {
          const want = inp.need * demM[i];
          const got = Math.min(want, inv[i][j]);
          inv[i][j] -= got;
          d += want; f += got;
          if (want > 0 && got / want < 0.97) hhShort[i].push(SECTOR_LABEL[inp.commodity].toLowerCase());
        });
        prod[i] = d > 0 ? f / d : 1;
        demandTotal += d; fulfilledTotal += f;
        continue;
      }
      const ref = Math.max(n.baseOutput, ema[i]);
      if (ref <= 1e-9) { prod[i] = 0; continue; }
      const desired = ema[i] + (ref * OUTPUT_STOCK_DAYS - outInv[i]) / 3;
      const cap = n.capacity * capM[i];
      let p = clamp(desired, 0, cap);
      if (cap < Math.min(desired, n.baseOutput)) limiting[i] = -1;
      n.inputs.forEach((inp, j) => {
        const lim = inv[i][j] / inp.coef;
        if (lim < p) { p = lim; limiting[i] = j; }
      });
      n.inputs.forEach((inp, j) => { inv[i][j] = Math.max(0, inv[i][j] - p * inp.coef); });
      outInv[i] += p;
      prod[i] = p;
    }

    // 6. orders
    order.fill(0);
    for (const n of nodes) {
      n.inputs.forEach((inp, j) => {
        const u = use(n, j);
        let pipeline = 0;
        for (const ei of inp.edges) pipeline += u * share[ei] * Math.max(0, Math.round(edges[ei].leadTime * leadM[ei]) - 1);
        const corr = (u * safety[n.idx] - inv[n.idx][j] - (transit[n.idx][j] - pipeline)) / ADJUST_DAYS;
        const total = Math.max(0, u + corr);
        for (const ei of inp.edges) {
          const limit = u * share[ei] * (edgeM[ei] < 1 ? edgeM[ei] : EDGE_HEADROOM);
          order[ei] = Math.min(total * share[ei], limit);
        }
      });
    }

    // 7. allocation and dispatch (pro-rata when a supplier is short)
    let shippedTotal = 0;
    const fillOf = new Float64Array(N).fill(1);
    for (const n of nodes) {
      if (n.kind !== 'sector') continue;
      let requested = 0;
      for (const ei of n.outEdges) requested += order[ei];
      const ratio = requested > outInv[n.idx] ? outInv[n.idx] / Math.max(requested, 1e-9) : 1;
      fillOf[n.idx] = ratio;
      for (const ei of n.outEdges) {
        const q = order[ei] * ratio;
        ordAcc[ei] += order[ei]; shipAcc[ei] += q;
        run.edgeFlow[t * E + ei] = q;
        if (q <= 1e-9) continue;
        const e = edges[ei];
        const lead = Math.max(1, Math.round(e.leadTime * leadM[ei]));
        dispatch(ei, q, t, t + lead);
        transit[e.buyer][e.buyerInput] += q;
        outInv[n.idx] -= q;
        shippedTotal += q;
      }
      outInv[n.idx] = Math.max(0, outInv[n.idx]);
      reqAcc[n.idx] += requested; supShipAcc[n.idx] += requested * ratio;
      ema[n.idx] = 0.7 * ema[n.idx] + 0.3 * requested;
      // 8. scarcity price index
      const target = 1 + PRICE_SENSITIVITY * (1 - ratio);
      price[n.idx] = clamp(price[n.idx] + PRICE_SMOOTHING * (target - price[n.idx]), 0.5, 4);
    }

    // 8–9. indicators, records, snapshot
    let prodTotal = 0;
    let priceSum = 0;
    let coverSum = 0;
    const cDemand = new Float64Array(C);
    const cMet = new Float64Array(C);
    const cBase = new Float64Array(C);
    const cProd = new Float64Array(C);
    for (const n of nodes) {
      const i = n.idx;
      const ci = countryIdx.get(n.countryId)!;
      let cover = n.inputs.length ? Infinity : 30;
      n.inputs.forEach((_, j) => { const u = use(n, j); if (u > 1e-9) cover = Math.min(cover, inv[i][j] / u); });
      cover = Math.min(cover, 30);
      run.nodeCover[t * N + i] = cover;
      if (n.inputs.length) coverSum += cover;

      if (n.kind === 'households') {
        run.nodeRatio[t * N + i] = prod[i];
        const d = n.inputs.reduce((s, inp) => s + inp.need * demM[i], 0);
        cDemand[ci] += d; cMet[ci] += d * prod[i];
        if (!lowProd[i] && prod[i] < 0.97) {
          lowProd[i] = 1;
          const causes = n.inputs.flatMap((inp, j) => (hhShort[i].includes(SECTOR_LABEL[inp.commodity].toLowerCase()) ? inputCauses(n, j) : []));
          problemRec[i] = record(t, 'shortage_detected', [n.id], `${nodeLabel(world, n)}: ${pct(prod[i])} of demand met`, `Short of ${hhShort[i].join(', ')}`, causes);
        } else if (lowProd[i] && prod[i] > 0.995) {
          lowProd[i] = 0;
          record(t, 'recovered', [n.id], `${nodeLabel(world, n)}: demand fully met again`, undefined, [problemRec[i]]);
          problemRec[i] = null;
        }
        continue;
      }

      const ratio = n.baseOutput > 0 ? prod[i] / n.baseOutput : 1;
      run.nodeRatio[t * N + i] = ratio;
      run.nodePrice[t * N + i] = price[i];
      prodTotal += prod[i];
      priceSum += price[i] * n.baseOutput;
      cBase[ci] += n.baseOutput; cProd[ci] += Math.min(prod[i], n.baseOutput);

      n.inputs.forEach((inp, j) => {
        const u = use(n, j);
        const days = u > 1e-9 ? inv[i][j] / u : 30;
        if (!shortInput[i][j] && days < 1.5) {
          shortInput[i][j] = record(t, 'shortage_detected', [n.id], `${nodeLabel(world, n)}: ${SECTOR_LABEL[inp.commodity].toLowerCase()} stock down to ${days.toFixed(1)} days`, undefined, inputCauses(n, j));
        } else if (shortInput[i][j] && days > 4) shortInput[i][j] = null;
      });
      if (!lowProd[i] && ratio < 0.85) {
        lowProd[i] = 1;
        const lim = limiting[i];
        const why = lim === -1 ? `Capacity limited to ${pct(capM[i])}` : lim >= 0 ? `Limited by ${SECTOR_LABEL[n.inputs[lim].commodity].toLowerCase()} input` : 'Order book fell';
        const causes = lim === -1 ? nodeEvents[i].map((id) => eventRec.get(id)) : lim >= 0 ? [shortInput[i][lim], ...inputCauses(n, lim)] : [];
        problemRec[i] = record(t, 'production_changed', [n.id], `${nodeLabel(world, n)}: output down to ${pct(ratio)}`, why, causes);
      } else if (lowProd[i] && ratio > 0.97) {
        lowProd[i] = 0;
        record(t, 'recovered', [n.id], `${nodeLabel(world, n)}: output back to ${pct(ratio)}`, undefined, [problemRec[i]]);
        problemRec[i] = null;
      }
    }
    for (let c = 0; c < C; c++) {
      const hh = cDemand[c] > 0 ? 1 - cMet[c] / cDemand[c] : 0;
      const pr = cBase[c] > 0 ? 1 - cProd[c] / cBase[c] : 0;
      run.countryStress[t * C + c] = clamp(Math.max(hh, 0.7 * pr), 0, 1);
    }
    unmetCum += demandTotal - fulfilledTotal;
    const m = run.metrics;
    m.fulfillment[t] = demandTotal > 0 ? fulfilledTotal / demandTotal : 1;
    m.production[t] = prodTotal / totalBaseOutput;
    m.price[t] = priceSum / totalBaseOutput;
    m.coverage[t] = coverSum / coverNodes.length;
    m.trade[t] = shippedTotal / totalBaseFlow;
    m.unmet[t] = unmetCum;

    // 10. agent decisions for the next tick
    if (t % DECISION_INTERVAL !== 0) continue;
    if (adaptive && t < T) {
      const committed = new Float64Array(N);
      const healthy = (s: number) => (reqAcc[s] > 1e-9 ? supShipAcc[s] / reqAcc[s] : 1) >= 0.95 && capM[s] >= 0.9;
      const fill = (ei: number) => (ordAcc[ei] > 1e-9 ? shipAcc[ei] / ordAcc[ei] : null);
      for (const agent of world.agents) {
        for (const nodeId of agent.controlledNodeIds) {
          const n = world.nodeById.get(nodeId);
          if (!n) continue;
          n.inputs.forEach((inp, j) => {
            const what = SECTOR_LABEL[inp.commodity].toLowerCase();
            const u = use(n, j);
            let weak = -1;
            let weakFill = 0.8;
            for (const ei of inp.edges) {
              const f = fill(ei);
              if (share[ei] > 0.05 && f !== null && f < weakFill) { weak = ei; weakFill = f; }
            }
            if (weak >= 0) {
              const from = nodes[edges[weak].supplier];
              const alts = inp.edges.filter((ei) => ei !== weak && healthy(edges[ei].supplier) && edgeM[ei] >= 0.9 && (fill(ei) ?? 1) >= 0.95);
              const spareOf = (ei: number) => { const s = edges[ei].supplier; return nodes[s].capacity * capM[s] - prod[s] - committed[s]; };
              alts.sort((a, b) => spareOf(b) - spareOf(a) || a - b);
              if (alts.length) {
                const alt = alts[0];
                const to = nodes[edges[alt].supplier];
                const move = share[weak] * 0.6;
                const q = u * move;
                const spare = spareOf(alt);
                const head = `${agent.name} · switch_supplier: ${qty(q)}/day of ${what} from ${from.place} to ${to.place}`;
                const why = `${from.place} filled ${pct(weakFill)} of orders over the last ${DECISION_INTERVAL} days; ${to.place} is filling in full.`;
                if (spare >= q) {
                  committed[to.idx] += q;
                  pending.push(() => { share[weak] -= move; share[alt] += move; });
                  record(t, 'action_applied', [n.id, to.id, from.id], head, `${why} Validated: ${qty(spare)}/day spare capacity. Effective day ${t + 1}.`, [problemRec[from.idx], shortInput[n.idx][j]]);
                } else {
                  record(t, 'action_rejected', [n.id, to.id], head, `${why} Rejected by engine: ${to.place} has ${qty(Math.max(0, spare))}/day spare capacity, ${qty(q)}/day requested.`, [problemRec[from.idx]]);
                }
              } else if (inv[n.idx][j] / Math.max(u, 1e-9) < 4 && safety[n.idx] < 14) {
                const days = Math.min(14, safety[n.idx] + 3);
                pending.push(() => { safety[n.idx] = days; });
                record(t, 'action_applied', [n.id], `${agent.name} · set_safety_stock: ${days} days at ${nodeLabel(world, n)}`,
                  `${from.place} filled ${pct(weakFill)} of ${what} orders and no healthy alternative supplier is available. Effective day ${t + 1}.`, [problemRec[from.idx], shortInput[n.idx][j]]);
              }
            } else if (inp.edges.some((ei) => Math.abs(share[ei] - edges[ei].share0) > 0.01)
              && inp.edges.every((ei) => edges[ei].share0 <= 0 || (healthy(edges[ei].supplier) && edgeM[ei] >= 0.9 && capM[edges[ei].supplier] >= 0.99))) {
              pending.push(() => { for (const ei of inp.edges) share[ei] = edges[ei].share0; safety[n.idx] = n.kind === 'households' ? SAFETY_HOUSEHOLD : SAFETY_SECTOR; });
              record(t, 'action_applied', [n.id], `${agent.name} · adjust_order: restore baseline ${what} sourcing at ${nodeLabel(world, n)}`,
                `Original suppliers are filling orders in full again. Effective day ${t + 1}.`, []);
            }
          });
        }
      }
    }
    ordAcc.fill(0); shipAcc.fill(0); reqAcc.fill(0); supShipAcc.fill(0);
  }

  run.shipments = {
    n: sh.edge.length, edge: Int32Array.from(sh.edge), dispatch: Float32Array.from(sh.dispatch),
    arrival: Float32Array.from(sh.arrival), qty: Float32Array.from(sh.qty),
  };
  assertInvariants(run);
  return run;
}

function assertInvariants(run: Run) {
  for (const arr of [run.nodeRatio, run.nodeCover, run.nodePrice, run.edgeFlow, run.countryStress, ...Object.values(run.metrics)]) {
    for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i]) || arr[i] < 0) throw new Error(`engine invariant violated (${run.scenario})`);
  }
}

export function runAll(world: World, events: WorldEvent[]): RunSet {
  return {
    events,
    runs: {
      baseline: simulate(world, events, 'baseline'),
      disrupted: simulate(world, events, 'disrupted'),
      adaptive: simulate(world, events, 'adaptive'),
    },
  };
}

/** Days from the first event until final demand is ≥98 % met for the rest of the run. */
export function recoveryTime(run: Run, events: WorldEvent[]): number | null | 'open' {
  if (!events.length) return null;
  const start = Math.min(...events.map((e) => e.startTick));
  let last = -1;
  for (let t = start; t <= run.horizon; t++) if (run.metrics.fulfillment[t] < 0.98) last = t;
  if (last < 0) return null;
  if (last === run.horizon) return 'open';
  return last + 1 - start;
}

export type { SimulationRecord };

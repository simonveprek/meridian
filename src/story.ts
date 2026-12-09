// Story beats for the cinematic playback: where the camera goes and what the caption says.
// Two sources: the engine's own log (always available, deterministic) and the backend's
// LLM analyst, whose findings cite record ids the backend has verified against the run.
import { tickDate } from './sim/scenarios';
import type { LonLat, Run, RunSet, ScenarioKind, SimulationRecord, World, WorldEvent } from './sim/types';

export interface Beat {
  id: string;
  kind: 'title' | 'beat' | 'outro';
  tick: number;
  kicker: string;
  /** What this moment is ("The shock") and where it happens, for the location stamp. */
  label?: string;
  where?: string;
  countryId?: string;
  text: string;
  lonLat: LonLat | null;
  /** Outro only: headline numbers of the run. */
  stats?: { label: string; value: string; note?: string }[];
}

export interface Story {
  beats: Beat[];
  /** Who wrote the captions: a model name, or the engine's log. */
  source: string;
  llm: boolean;
}

/** A finding from the backend analyst (POST /api/runs/{id}/explain). */
export interface Finding { text: string; recordIds: string[]; ticks: number[]; entityIds: string[] }

const day = (t: number) => `Day ${t} · ${tickDate(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;

function place(world: World, entityId: string | undefined): { lonLat: LonLat | null; name: string; id?: string } {
  if (!entityId) return { lonLat: null, name: '' };
  const first = entityId.split('>')[0];
  const node = world.nodeById.get(first);
  if (node) return { lonLat: node.lonLat, name: world.countryById.get(node.countryId)?.name ?? node.countryId, id: node.countryId };
  const country = world.countryById.get(first.split(':')[0]);
  return country ? { lonLat: country.coordinates, name: country.name, id: country.id } : { lonLat: null, name: '' };
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

function frame(world: World, runSet: RunSet, view: ScenarioKind, events: WorldEvent[]): { title: Beat; outro: Beat } {
  const run = runSet.runs[view];
  const T = run.horizon;
  const low = (r: Run) => { let m = 1, at = 0; r.metrics.fulfillment.forEach((v, t) => { if (v < m) { m = v; at = t; } }); return { m, at }; };
  const peak = (r: Run) => Math.max(...r.metrics.price);
  const a = runSet.runs.adaptive, d = runSet.runs.disrupted;
  const unmetA = a.metrics.unmet[T], unmetD = d.metrics.unmet[T];
  const first = events[0];
  const where = place(world, first?.effects.flatMap((f) => f.nodeIds ?? [])[0] ?? first?.effects[0]?.targetIds[0]);
  return {
    title: {
      id: 'title', kind: 'title', tick: 0, lonLat: where.lonLat,
      kicker: `${T} days · ${view} run`,
      text: events.map((e) => e.title).join(' + '),
    },
    outro: {
      id: 'outro', kind: 'outro', tick: T, lonLat: null, kicker: `Day ${T} · the result`,
      text: unmetD <= 1e-6 ? 'The shock never reached consumers.'
        : unmetA <= unmetD ? `Agents rerouting supply avoided ${Math.round((1 - unmetA / unmetD) * 100)}% of the lost consumer demand.`
          : `Agents competing for scarce goods made the loss ${Math.round((unmetA / unmetD - 1) * 100)}% larger than doing nothing.`,
      stats: [
        { label: 'Lowest demand met', value: pct(low(run).m), note: `day ${low(run).at}` },
        { label: 'Peak price index', value: (peak(run) * 100).toFixed(1), note: 'baseline 100' },
        { label: 'Unmet demand', value: run.metrics.unmet[T].toFixed(1), note: `disrupted ${unmetD.toFixed(1)} · adaptive ${unmetA.toFixed(1)}` },
      ],
    },
  };
}

/** Keep beats apart so the camera has time to travel and the caption time to be read. */
function spaced(beats: Beat[], gap = 4): Beat[] {
  const out: Beat[] = [];
  for (const b of beats.sort((x, y) => x.tick - y.tick)) {
    if (out.length && b.tick - out[out.length - 1].tick < gap) continue;
    out.push(b);
  }
  return out;
}

const METRIC_WORD: Record<string, string> = {
  production_capacity: 'production capacity', demand: 'demand', trade_capacity: 'trade capacity', lead_time: 'transit time', transport_cost: 'transport cost',
};

/** The opening beat: what the event is and how hard it hits, in the event's own numbers. */
function shock(world: World, events: WorldEvent[], rec: SimulationRecord | undefined): Beat | null {
  if (!rec) return null;
  const ev = events.find((e) => rec.causeIds.includes(e.id)) ?? events[0];
  if (!ev) return null;
  const fx = ev.effects[0];
  const change = fx ? `${METRIC_WORD[fx.metric][0].toUpperCase()}${METRIC_WORD[fx.metric].slice(1)} ${fx.multiplier < 1 ? 'falls' : 'rises'} to ${Math.round(fx.multiplier * 100)}%${fx.label ? ` on ${fx.label}` : ''}, for ${ev.endTickExclusive - ev.startTick} days.` : '';
  const lead = (ev.description && ev.description !== ev.title ? ev.description : ev.title).replace(/\.?$/, '.');
  return { id: rec.id, kind: 'beat', tick: rec.tick, kicker: `${day(rec.tick)} · the shock`, label: 'The shock', where: place(world, rec.entityIds[0]).name, countryId: place(world, rec.entityIds[0]).id, text: `${lead} ${change}`.trim(), lonLat: place(world, rec.entityIds[0]).lonLat };
}

/** Beats taken straight from the engine's log. */
export function engineStory(world: World, runSet: RunSet, view: ScenarioKind): Story {
  const run = runSet.runs[view];
  const events = runSet.events;
  const { title, outro } = frame(world, runSet, view, events);
  const log = run.log;
  const first = (pred: (r: SimulationRecord) => boolean) => log.find(pred);
  const last = (pred: (r: SimulationRecord) => boolean) => [...log].reverse().find(pred);
  const from = (r: SimulationRecord | undefined, kicker: string): Beat | null => {
    if (!r) return null;
    const p = place(world, r.entityIds[0]);
    return { id: r.id, kind: 'beat', tick: r.tick, kicker: `${day(r.tick)} · ${kicker}`, label: kicker[0].toUpperCase() + kicker.slice(1), where: p.name, countryId: p.id, text: r.text, lonLat: p.lonLat };
  };

  let lowAt = 0, lowV = 1;
  run.metrics.fulfillment.forEach((v, t) => { if (v < lowV) { lowV = v; lowAt = t; } });
  let worst: LonLat | null = null, worstName = 'Worldwide', worstId: string | undefined, stress = 0;
  world.countries.forEach((c, ci) => { const s = run.countryStress[lowAt * run.nCountries + ci]; if (s > stress) { stress = s; worst = c.coordinates; worstName = c.name; worstId = c.id; } });

  const picked = [
    shock(world, events, first((r) => r.type === 'event_started')),
    from(first((r) => r.type === 'production_changed'), 'first factories hit'),
    from(first((r) => r.type === 'action_applied'), 'agents respond'),
    from(first((r) => r.type === 'shortage_detected'), 'shelves run short'),
    lowV < 0.999 ? { id: 'low', kind: 'beat', tick: lowAt, kicker: `${day(lowAt)} · the low point`, label: 'The low point', where: worstName, countryId: worstId, lonLat: worst,
      text: `${pct(lowV)} of household demand is met worldwide, with prices ${((run.metrics.price[lowAt] - 1) * 100).toFixed(0)}% above normal.` } as Beat : null,
    from(first((r) => r.type === 'event_ended'), 'the shock ends'),
    from(last((r) => r.type === 'recovered'), 'recovery'),
  ].filter((b): b is Beat => !!b && b.tick > 0 && b.tick < run.horizon);

  return { beats: [title, ...spaced(picked), outro], source: 'engine log', llm: false };
}

/** The question sent to the analyst. One call per simulation. */
export const NARRATION_PROMPT = [
  'Narrate this simulation for a live audience watching it play out on a globe.',
  'Return 6 to 8 key findings in chronological order, one per turning point: the shock starting, the first producers hit,',
  'how it spreads downstream, what the agents did, when consumers feel it, the worst day, and the recovery.',
  'Each finding text is one or two short, vivid, present-tense sentences of at most 28 words in plain language,',
  'using only numbers from the data. Name countries and sectors in words, never raw ids.',
  'Each finding must cite its record ids, exactly one tick (the day it happens) and the main entity id it is about.',
].join(' ');

/** Beats written by the LLM analyst. Falls back to null when its findings are not usable. */
export function llmStory(world: World, runSet: RunSet, view: ScenarioKind, findings: Finding[], model: string): Story | null {
  const run = runSet.runs[view];
  const byId = new Map(run.log.map((r) => [r.id, r]));
  const origin = runSet.events.flatMap((e) => e.effects.flatMap((x) => x.nodeIds ?? []));
  const beats: Beat[] = [];
  findings.forEach((f, i) => {
    const cited = f.recordIds.map((id) => byId.get(id)).find(Boolean);
    const tick = f.ticks[0] ?? cited?.tick;
    if (tick === undefined || tick <= 0 || tick >= run.horizon || !f.text.trim()) return;
    // The model does not always name an entity we can place: fall back to what its citations are about, then to the event.
    const cites = f.recordIds.flatMap((id) => byId.get(id)?.entityIds ?? []);
    const p = [...f.entityIds, ...cites, ...origin].map((id) => place(world, id)).find((x) => x.lonLat) ?? place(world, undefined);
    beats.push({ id: `llm-${i}`, kind: 'beat', tick, kicker: p.name ? `${day(tick)} · ${p.name}` : day(tick), where: p.name, countryId: p.id, text: f.text.trim(), lonLat: p.lonLat });
  });
  if (beats.length < 3) return null;
  const { title, outro } = frame(world, runSet, view, runSet.events);
  return { beats: [title, ...spaced(beats, 3), outro], source: model, llm: true };
}

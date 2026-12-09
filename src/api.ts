// Client for the CASCADE backend (backend/, contract in shared/). `connect()` runs once
// before the app renders. If the backend cannot be reached the app falls back to the
// in-browser mock engine and says so, instead of showing an empty globe.
import type { Explanation } from '../shared/types/Explanation';
import type { ComparisonCreated } from '../shared/types/ComparisonCreated';
import type { ComparisonInfo } from '../shared/types/ComparisonInfo';
import type { EventValidation } from '../shared/types/EventValidation';
import type { HealthResponse } from '../shared/types/HealthResponse';
import type { InterpretResult } from '../shared/types/InterpretResult';
import type { ReplayResponse } from '../shared/types/ReplayResponse';
import type { RunCreated } from '../shared/types/RunCreated';
import type { RunInfo } from '../shared/types/RunInfo';
import type { ScenarioPreset } from '../shared/types/ScenarioPreset';
import type { World as WireWorld } from '../shared/types/World';
import type { WorldEvent as WireEvent } from '../shared/types/WorldEvent';
import { fromWireEvent, toRun, toWireEvent, toWorld } from './backend/adapt';
import { HORIZON, runAll } from './sim/engine';
import { interpret } from './sim/interpret';
import type { Interpretation } from './sim/interpret';
import { PRESETS } from './sim/scenarios';
import type { Preset } from './sim/scenarios';
import type { Run, RunSet, World, WorldEvent } from './sim/types';
import { world as mockWorld } from './sim/world';
import { PRESENTING, RECORDING, hasTape, loadTape, recordCall, replayCall } from './presentation';

const API = ((import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const USE_MOCK = import.meta.env.VITE_USE_MOCK === '1';
const SEED = 42;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function call<T>(path: string, body?: unknown, timeoutMs = 0): Promise<T> {
  // Presenting: the answer comes from the recording, and the backend is never contacted.
  if (PRESENTING && hasTape()) return replayCall<T>(path, body);
  const res = await fetch(API + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try { const e = await res.json() as { error?: string; details?: string[] }; if (e.error) message = [e.error, ...(e.details ?? [])].join(' '); } catch { /* not JSON */ }
    throw new HttpError(res.status, message);
  }
  const answer = await res.json() as T;
  if (RECORDING) recordCall(path, body, answer);
  return answer;
}

export interface Engine {
  source: 'backend' | 'mock';
  /** One line for the UI: which engine and which agent policy is answering. */
  label: string;
  llm: boolean;
  /** Whether adaptive runs use LLM agents (false: rule-based agents). */
  llmAgents: boolean;
  /** Why the mock is in use, when it is. */
  reason?: string;
  /** True when the answers come from a recorded session (presentation mode), not a live backend. */
  recorded?: boolean;
}

// Live bindings, set by connect() before the first render.
export let world: World = mockWorld;
export let presets: Preset[] = PRESETS;
export let engine: Engine = { source: 'mock', label: 'Mock engine (in browser)', llm: false, llmAgents: false };

let chokepoints = new Map<string, string>();
let baseline: Run | null = null;

const validate = (event: WireEvent) => call<EventValidation>('/api/events/validate', { event, horizonDays: HORIZON });

async function adopt(ev: WireEvent): Promise<{ event: WorldEvent; validation: EventValidation }> {
  const validation = await validate(ev);
  return { event: fromWireEvent(world, chokepoints, ev, validation), validation };
}

export async function connect(): Promise<void> {
  if (USE_MOCK) { engine = { ...engine, reason: 'VITE_USE_MOCK=1' }; return; }
  const taped = await loadTape();
  try {
    const health = await call<HealthResponse>('/api/health', undefined, 2500);
    const wire = await call<WireWorld>('/api/worlds/global-mvp-v1');
    const llmAgents = health.llmConfigured && health.agentModel !== 'rule-based';
    world = toWorld(wire, llmAgents);
    chokepoints = new Map(wire.chokepoints.map((c) => [c.id, c.name]));
    const list = await call<ScenarioPreset[]>('/api/scenarios');
    presets = await Promise.all(list.map(async (p): Promise<Preset> => {
      const events = await Promise.all(p.events.map(async (e) => (await adopt(e)).event));
      return { id: p.id, title: p.title, blurb: p.summary.split(/[;:.]\s/)[0], events: () => events };
    }));
    engine = {
      source: 'backend', llm: health.llmConfigured, llmAgents,
      label: `CASCADE ${health.engineVersion} · ${llmAgents ? `LLM agents (${health.agentModel})` : 'rule-based agents'}`,
      recorded: taped,
    };
  } catch (err) {
    world = mockWorld; presets = PRESETS;
    engine = { source: 'mock', llm: false, llmAgents: false, label: 'Mock engine (backend offline)', reason: `${API}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** POST /api/events/interpret, or keyword rules checked by /api/events/validate when no LLM key is set. */
export async function interpretEvent(text: string, currentTick: number): Promise<Interpretation> {
  if (engine.source === 'mock') {
    await new Promise((r) => setTimeout(r, 300));
    return interpret(world, text, currentTick);
  }
  let why = 'the backend has no OPENAI_API_KEY, so the LLM interpreter is off';
  if (engine.llm) {
    try {
      const r = await call<InterpretResult>('/api/events/interpret', { text, horizonDays: HORIZON });
      if (!r.validation.valid) return { event: null, note: `The interpreter's event was rejected by the engine: ${r.validation.errors.join(' ')}` };
      const event = fromWireEvent(world, chokepoints, r.event, r.validation);
      event.assumptions = [...event.assumptions, ...r.clarifications.map((c) => `Unclear from the text: ${c}`), ...r.validation.warnings, `Interpreted by ${r.model}, validated by the engine.`];
      event.sourceText = text.trim();
      return { event, note: text.trim() };
    } catch (err) {
      why = `the LLM interpreter failed (${err instanceof Error ? err.message : String(err)})`;
    }
  }
  const local = interpret(world, text, currentTick, `Parsed by keyword rules because ${why}. Validated by the engine.`);
  if (!local.event) return local;
  try {
    const { event, validation } = await adopt(toWireEvent(local.event));
    if (!validation.valid) return { event: null, note: `The engine rejected this event: ${validation.errors.join(' ')}` };
    event.assumptions = [...event.assumptions, ...validation.warnings];
    event.sourceText = text.trim();
    return { event, note: local.note };
  } catch (err) {
    return { event: null, note: `Could not validate the event: ${err instanceof Error ? err.message : String(err)}` };
  }
}

const DONE = new Set(['completed', 'failed', 'cancelled']);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function replay(runId: string, scenario: Run['scenario']): Promise<Run> {
  return toRun(world, await call<ReplayResponse>(`/api/runs/${runId}/replay?detail=full&includeWorld=false`), scenario);
}

async function baselineRun(): Promise<Run> {
  if (baseline) return baseline;
  const created = await call<RunCreated>('/api/runs', { scenario: 'baseline', horizonDays: HORIZON, seed: SEED });
  for (;;) {
    const info = await call<RunInfo>(`/api/runs/${created.runId}`);
    if (info.status === 'completed') break;
    if (DONE.has(info.status)) throw new Error(`Baseline run ${info.status}: ${info.error ?? 'no reason given'}`);
    await pause(150);
  }
  baseline = await replay(created.runId, 'baseline');
  return baseline;
}

/**
 * Baseline, disrupted and adaptive runs of the same world, seed and events
 * (POST /api/comparisons). `onProgress` gets 0..1 while the backend simulates.
 */
export async function createRuns(events: WorldEvent[], onProgress?: (done: number) => void): Promise<RunSet> {
  if (engine.source === 'mock') return { ...runAll(world, events), events, adaptivePolicy: 'mock' };

  const base = await baselineRun();
  if (!events.length) return { events, runs: { baseline: base, disrupted: base, adaptive: base } };

  const created = await call<ComparisonCreated>('/api/comparisons', {
    events: events.map(toWireEvent), horizonDays: HORIZON, seed: SEED, includeLlm: engine.llmAgents,
  });
  let runs: RunInfo[] = [];
  for (;;) {
    runs = (await call<ComparisonInfo>(`/api/comparisons/${created.comparisonId}`)).runs;
    onProgress?.(runs.reduce((a, r) => a + (DONE.has(r.status) ? HORIZON : r.progressTick), 0) / Math.max(1, runs.length * HORIZON));
    if (runs.length && runs.every((r) => DONE.has(r.status))) break;
    await pause(250);
  }
  const ok = (scenario: string) => runs.find((r) => r.scenario === scenario && r.status === 'completed');
  const disrupted = ok('disrupted');
  const llm = ok('adaptive_llm');
  const adaptive = llm ?? ok('adaptive_rules');
  if (!disrupted || !adaptive) {
    const failed = runs.find((r) => r.status !== 'completed');
    throw new Error(`The simulation did not finish: ${failed?.scenario ?? 'run'} ${failed?.status ?? 'missing'}${failed?.error ? ` (${failed.error})` : ''}`);
  }
  const [d, a] = await Promise.all([replay(disrupted.id, 'disrupted'), replay(adaptive.id, 'adaptive')]);
  return {
    events, runs: { baseline: base, disrupted: d, adaptive: a }, adaptivePolicy: llm ? 'llm' : 'rules',
    runIds: { disrupted: disrupted.id, adaptive: adaptive.id },
  };
}

/**
 * Ask the backend's LLM analyst to narrate a run (POST /api/runs/{id}/explain, one LLM call).
 * Returns null when no model answered: the backend then only has its deterministic causal trace,
 * and the app narrates from the engine log instead.
 */
export async function narrate(runId: string, question: string): Promise<{ findings: Explanation['keyFindings']; model: string } | null> {
  if (engine.source !== 'backend' || !engine.llm) return null;
  try {
    const ex = await call<Explanation>(`/api/runs/${runId}/explain`, { question, tick: null, entityId: null, language: 'en' }, 150000);
    return ex.source === 'llm' ? { findings: ex.keyFindings, model: ex.model ?? 'LLM' } : null;
  } catch {
    return null;
  }
}

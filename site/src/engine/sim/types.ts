// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
// Shared schema. Mirrors the Cascade spec (§5, §7, §8, §13) so the mock engine
// can be swapped for the real backend without touching the UI.

export type Id = string;
export type SectorId = 'energy' | 'metals' | 'electronics' | 'automotive' | 'food' | 'consumer';
export type Mode = 'sea' | 'air' | 'land';
export type ScenarioKind = 'baseline' | 'disrupted' | 'adaptive';
export type LonLat = [number, number];

export const SECTORS: SectorId[] = ['energy', 'metals', 'electronics', 'automotive', 'food', 'consumer'];

export const SECTOR_LABEL: Record<SectorId, string> = {
  energy: 'Energy',
  metals: 'Metals',
  electronics: 'Electronics',
  automotive: 'Automotive',
  food: 'Food',
  consumer: 'Consumer goods',
};

export interface Country {
  id: Id; // ISO alpha-3
  num: string; // ISO numeric, matches world-atlas feature ids
  name: string;
  coordinates: LonLat; // demand centre (capital)
  population: number; // relative weight, not people
}

export interface NodeInput {
  commodity: SectorId;
  need: number; // baseline daily use
  coef: number; // units of input per unit of output (1 for households)
  edges: number[]; // edge indices that can supply this input
}

export interface SimNode {
  idx: number;
  id: Id; // "TWN:electronics" | "TWN:households"
  countryId: Id;
  kind: 'sector' | 'households';
  sector?: SectorId;
  place: string;
  lonLat: LonLat;
  weight: number;
  baseOutput: number;
  capacity: number;
  inputs: NodeInput[];
  outEdges: number[];
}

export interface Edge {
  idx: number;
  id: Id;
  supplier: number;
  buyer: number;
  buyerInput: number; // index into buyer.inputs
  commodity: SectorId;
  baseFlow: number;
  share0: number;
  candidate: boolean; // allowed alternative with no baseline flow
  leadTime: number; // days
  mode: Mode;
  distanceKm: number;
  path: LonLat[]; // surface polyline (sea / land) or endpoints (air)
  via: string[]; // sea waypoints crossed, used for chokepoint events
  hidden?: boolean; // not drawn on the globe (domestic relations)
  transport?: string; // the backend's exact mode (road, rail, pipeline, domestic…)
  chokepoints?: string[]; // backend chokepoint ids on this lane
}

export interface Agent {
  id: Id;
  name: string;
  kind: 'manufacturer' | 'supplier' | 'retailer' | 'logistics';
  controlledNodeIds: Id[];
  objectives: string[];
  decisionIntervalTicks: number;
  policy: 'llm' | 'rule_based';
}

export interface World {
  id: Id;
  countries: Country[];
  nodes: SimNode[];
  edges: Edge[];
  agents: Agent[];
  nodeById: Map<Id, SimNode>;
  countryById: Map<Id, Country>;
  countryByNum: Map<string, Country>;
  /** Where the model lives: the CASCADE backend or the in-browser mock. */
  source?: 'backend' | 'mock';
}

export type EffectMetric = 'production_capacity' | 'demand' | 'trade_capacity' | 'lead_time' | 'transport_cost';

export interface EconomicEffect {
  targetType: 'sector' | 'trade_edge' | 'country' | 'transport_mode' | 'chokepoint';
  targetIds: Id[];
  metric: EffectMetric;
  multiplier: number;
  label?: string; // human summary of the targets, e.g. "Suez Canal lanes"
  /** Backend filter, passed through untouched. */
  filter?: { commodities: string[]; modes: string[]; countries: string[]; direction: string };
  /** What the backend's validator says this effect touches. When present it wins over local resolution. */
  nodeIds?: Id[];
  edgeIds?: Id[];
}

export interface WorldEvent {
  id: Id;
  title: string;
  description?: string;
  /** The sentence the user typed, when the event came from the composer. */
  sourceText?: string;
  startTick: number;
  endTickExclusive: number;
  effects: EconomicEffect[];
  provenance: 'hypothetical' | 'historical' | 'reported';
  assumptions: string[];
  sourceUrls?: string[];
}

export type AgentAction =
  | { type: 'adjust_order'; edgeId: Id; dailyQuantity: number }
  | { type: 'switch_supplier'; fromEdgeId: Id; toEdgeId: Id; dailyQuantity: number }
  | { type: 'set_safety_stock'; nodeId: Id; days: number }
  | { type: 'adjust_production_plan'; nodeId: Id; dailyQuantity: number }
  | { type: 'hold' };

export type RecordType =
  | 'event_started'
  | 'event_ended'
  | 'action_applied'
  | 'action_rejected'
  | 'production_changed'
  | 'shortage_detected'
  | 'recovered'
  | 'agent_proposed'
  | 'agent_fallback'
  | 'shipment_delayed';

export interface SimulationRecord {
  id: Id;
  sequence: number;
  tick: number;
  type: RecordType;
  entityIds: Id[];
  countryIds: Id[];
  text: string;
  detail?: string;
  causeIds: Id[];
}

export interface Metrics {
  fulfillment: Float32Array;
  production: Float32Array;
  price: Float32Array;
  coverage: Float32Array;
  trade: Float32Array;
  unmet: Float32Array; // cumulative
}

export type MetricKey = keyof Metrics;

/** One complete simulation run. Per-tick arrays are flat: index = tick * count + i. */
export interface Run {
  scenario: ScenarioKind;
  horizon: number;
  nNodes: number;
  nEdges: number;
  nCountries: number;
  nodeRatio: Float32Array; // production / baseline, or demand fulfilment for households
  nodeCover: Float32Array; // days of the scarcest input
  nodePrice: Float32Array; // relative price index
  edgeFlow: Float32Array; // shipped quantity (absolute)
  countryStress: Float32Array; // 0..1
  metrics: Metrics;
  log: SimulationRecord[];
  shipments: { n: number; edge: Int32Array; dispatch: Float32Array; arrival: Float32Array; qty: Float32Array };
}

export interface RunSet {
  events: WorldEvent[];
  runs: Record<ScenarioKind, Run>;
  /** Which agent policy produced the adaptive run. */
  adaptivePolicy?: 'llm' | 'rules' | 'mock';
  /** Backend run ids, for follow-up calls about a run. */
  runIds?: Partial<Record<ScenarioKind, string>>;
}

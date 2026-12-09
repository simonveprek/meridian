//! The deterministic tick loop.
//!
//! Order of operations inside one tick (spec §6.5):
//! 1. activate / expire events and recompute effective multipliers
//! 2. receive shipments that are due
//! 3. apply validated agent actions scheduled for this tick
//! 4. production and input consumption (Leontief, capacity-bounded)
//! 5. household final consumption
//! 6. ordering (order-up-to policy with pipeline) and proportional allocation + dispatch
//! 7. prices (shortage + cost pass-through, smoothed and clamped)
//! 8. status changes, causal records, invariants, frame

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;
use ts_rs::TS;
use utoipa::ToSchema;

use crate::actions::{ActionOutcome, AgentAction, AgentDecision, ProposedDecision};
use crate::events::{Metric, Resolved, WorldEvent, resolve, validate_event};
use crate::metrics::{
    CommodityFrame, CountryFrame, EdgeFrame, Frame, Indicators, NodeFrame, NodeStatus, ratio,
};
use crate::model::{AgentKind, AgentSpec, TransportMode, World};
use crate::observe::{AgentObservation, ObservedEdge, ObservedEvent, ObservedInput, ObservedNode};
use crate::records::{RecordKind, Severity, SimulationRecord};
use crate::rng::SplitMix64;
use crate::world::OUTPUT_BUFFER_DAYS;

const EPS: f64 = 1e-9;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct SimConfig {
    pub horizon_days: u32,
    pub seed: u64,
    /// Days over which inventory gaps are closed by the ordering policy.
    pub adjustment_days: f64,
    /// Orders are capped at this multiple of expected daily use.
    pub max_order_multiple: f64,
    /// EWMA factor for producers' demand estimate.
    pub demand_smoothing: f64,
    pub price_sensitivity: f64,
    pub price_smoothing: f64,
    /// Share of input cost changes passed on to output prices.
    pub cost_pass_through: f64,
    /// Household price elasticity of demand (positive number).
    pub price_elasticity: f64,
    pub min_price: f64,
    pub max_price: f64,
    /// Random extra lead time as a fraction of the lead time (0 = fully deterministic lanes).
    pub lead_time_jitter: f64,
}

impl Default for SimConfig {
    fn default() -> Self {
        Self {
            horizon_days: 90,
            seed: 42,
            adjustment_days: 4.0,
            max_order_multiple: 3.0,
            demand_smoothing: 0.3,
            price_sensitivity: 1.5,
            price_smoothing: 0.25,
            cost_pass_through: 0.6,
            price_elasticity: 0.3,
            min_price: 0.5,
            max_price: 5.0,
            lead_time_jitter: 0.0,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SimError {
    #[error("event '{id}' is invalid: {}", errors.join("; "))]
    InvalidEvent { id: String, errors: Vec<String> },
    #[error("invalid configuration: {0}")]
    InvalidConfig(String),
    #[error("unknown agent '{0}'")]
    UnknownAgent(String),
    #[error("simulation already reached its horizon")]
    Finished,
    #[error("invariant violated at tick {tick}: {message}")]
    Invariant { tick: u32, message: String },
}

#[derive(Debug, Clone)]
struct NodeState {
    inventory: Vec<f64>,
    safety_days: f64,
    plan_override: Option<f64>,
    plan: f64,
    cap_mult: f64,
    demand_mult: Vec<f64>,
    demand_estimate: f64,
    production: f64,
    requested: f64,
    dispatched: f64,
    price: f64,
    /// Delivered input price index per commodity.
    input_price: Vec<f64>,
    consumer_price: Vec<f64>,
    fd_requested: Vec<f64>,
    fd_fulfilled: Vec<f64>,
    expected_use: Vec<f64>,
    limited_by: Option<String>,
    status: NodeStatus,
    last_status_record: Option<String>,
}

#[derive(Debug, Clone)]
struct EdgeState {
    enabled: bool,
    target_flow: f64,
    cap_mult: f64,
    lead_mult: f64,
    cost_mult: f64,
    ordered: f64,
    dispatched: f64,
    in_transit: f64,
}

#[derive(Debug, Clone)]
struct Shipment {
    edge: usize,
    quantity: f64,
    arrival_tick: u32,
}

#[derive(Debug, Clone)]
struct ResolvedEffect {
    metric: Metric,
    multiplier: f64,
    targets: Resolved,
    /// Commodity indices for demand effects (empty = all).
    commodities: Vec<usize>,
}

#[derive(Debug, Clone)]
struct EventState {
    event: WorldEvent,
    effects: Vec<ResolvedEffect>,
    nodes: BTreeSet<usize>,
    edges: BTreeSet<usize>,
    started: bool,
    ended: bool,
}

#[derive(Debug, Clone)]
struct Scheduled {
    tick: u32,
    action: AgentAction,
}

/// A running simulation. Construct with [`Simulation::new`], advance with [`Simulation::step`].
#[derive(Debug, Clone)]
pub struct Simulation {
    world: Arc<World>,
    config: SimConfig,
    tick: u32,
    commodity_index: BTreeMap<String, usize>,
    node_index: BTreeMap<String, usize>,
    node_out: Vec<Option<usize>>,
    node_coefs: Vec<Vec<(usize, f64)>>,
    node_fd: Vec<Vec<(usize, f64)>>,
    in_edges: Vec<Vec<Vec<usize>>>,
    out_edges: Vec<Vec<usize>>,
    edge_commodity: Vec<usize>,
    edge_supplier: Vec<usize>,
    edge_buyer: Vec<usize>,
    nodes: Vec<NodeState>,
    edges: Vec<EdgeState>,
    shipments: Vec<Shipment>,
    events: Vec<EventState>,
    scheduled: Vec<Scheduled>,
    records: Vec<SimulationRecord>,
    tick_record_start: usize,
    cumulative_unmet: f64,
    rng: SplitMix64,
}

impl Simulation {
    pub fn new(
        world: Arc<World>,
        config: SimConfig,
        mut events: Vec<WorldEvent>,
    ) -> Result<Self, SimError> {
        if config.horizon_days == 0 || config.horizon_days > 730 {
            return Err(SimError::InvalidConfig(
                "horizonDays must be within 1..=730".into(),
            ));
        }
        if !(config.adjustment_days >= 1.0 && config.max_order_multiple >= 1.0) {
            return Err(SimError::InvalidConfig(
                "adjustmentDays and maxOrderMultiple must be >= 1".into(),
            ));
        }
        events.sort_by(|a, b| {
            a.start_tick
                .cmp(&b.start_tick)
                .then_with(|| a.id.cmp(&b.id))
        });
        let mut seen = BTreeSet::new();
        for e in &events {
            if !seen.insert(e.id.clone()) {
                return Err(SimError::InvalidEvent {
                    id: e.id.clone(),
                    errors: vec!["duplicate event id".into()],
                });
            }
            let v = validate_event(&world, e, config.horizon_days);
            if !v.valid {
                return Err(SimError::InvalidEvent {
                    id: e.id.clone(),
                    errors: v.errors,
                });
            }
        }

        let commodity_index: BTreeMap<String, usize> = world
            .commodities
            .iter()
            .enumerate()
            .map(|(i, c)| (c.id.clone(), i))
            .collect();
        let nc = world.commodities.len();
        let node_index: BTreeMap<String, usize> = world
            .nodes
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.clone(), i))
            .collect();
        let ci = |id: &str| commodity_index[id];

        let node_out: Vec<Option<usize>> = world
            .nodes
            .iter()
            .map(|n| n.output_commodity.as_deref().map(ci))
            .collect();
        let node_coefs: Vec<Vec<(usize, f64)>> = world
            .nodes
            .iter()
            .map(|n| {
                n.input_requirements
                    .iter()
                    .filter(|(_, v)| **v > 0.0)
                    .map(|(k, v)| (ci(k), *v))
                    .collect()
            })
            .collect();
        let node_fd: Vec<Vec<(usize, f64)>> = world
            .nodes
            .iter()
            .map(|n| {
                n.final_demand
                    .iter()
                    .filter(|(_, v)| **v > 0.0)
                    .map(|(k, v)| (ci(k), *v))
                    .collect()
            })
            .collect();

        let mut in_edges = vec![vec![Vec::new(); nc]; world.nodes.len()];
        let mut out_edges = vec![Vec::new(); world.nodes.len()];
        let mut edge_commodity = Vec::with_capacity(world.edges.len());
        let mut edge_supplier = Vec::with_capacity(world.edges.len());
        let mut edge_buyer = Vec::with_capacity(world.edges.len());
        for (i, e) in world.edges.iter().enumerate() {
            let s = node_index[&e.supplier_id];
            let b = node_index[&e.buyer_id];
            let c = ci(&e.commodity_id);
            in_edges[b][c].push(i);
            out_edges[s].push(i);
            edge_commodity.push(c);
            edge_supplier.push(s);
            edge_buyer.push(b);
        }

        let nodes: Vec<NodeState> = world
            .nodes
            .iter()
            .enumerate()
            .map(|(i, n)| {
                let mut inventory = vec![0.0; nc];
                for (k, v) in &n.initial_inventory {
                    inventory[ci(k)] = *v;
                }
                let mut expected_use = vec![0.0; nc];
                for &(c, coef) in &node_coefs[i] {
                    expected_use[c] = coef * n.baseline_daily_output;
                }
                let mut fd = vec![0.0; nc];
                for &(c, q) in &node_fd[i] {
                    fd[c] = q;
                    expected_use[c] = q;
                }
                NodeState {
                    inventory,
                    safety_days: n.safety_stock_days,
                    plan_override: None,
                    plan: n.baseline_daily_output,
                    cap_mult: 1.0,
                    demand_mult: vec![1.0; nc],
                    demand_estimate: n.baseline_daily_output,
                    production: n.baseline_daily_output,
                    requested: n.baseline_daily_output,
                    dispatched: n.baseline_daily_output,
                    price: 1.0,
                    input_price: vec![1.0; nc],
                    consumer_price: vec![1.0; nc],
                    fd_requested: fd.clone(),
                    fd_fulfilled: fd,
                    expected_use,
                    limited_by: None,
                    status: NodeStatus::Ok,
                    last_status_record: None,
                }
            })
            .collect();

        let mut edges: Vec<EdgeState> = world
            .edges
            .iter()
            .map(|e| EdgeState {
                enabled: e.enabled,
                target_flow: if e.enabled {
                    e.baseline_daily_flow
                } else {
                    0.0
                },
                cap_mult: 1.0,
                lead_mult: 1.0,
                cost_mult: 1.0,
                ordered: if e.enabled {
                    e.baseline_daily_flow
                } else {
                    0.0
                },
                dispatched: if e.enabled {
                    e.baseline_daily_flow
                } else {
                    0.0
                },
                in_transit: 0.0,
            })
            .collect();

        // Pre-fill pipelines so the baseline starts in steady state.
        let mut shipments = Vec::new();
        for (i, e) in world.edges.iter().enumerate() {
            if !e.enabled || e.baseline_daily_flow <= 0.0 {
                continue;
            }
            let lead = e.lead_time_days.max(1);
            for arrival in 1..=lead {
                shipments.push(Shipment {
                    edge: i,
                    quantity: e.baseline_daily_flow,
                    arrival_tick: arrival,
                });
                edges[i].in_transit += e.baseline_daily_flow;
            }
        }

        let mut event_states = Vec::new();
        for e in events {
            let mut effects = Vec::new();
            let mut ns = BTreeSet::new();
            let mut es = BTreeSet::new();
            for eff in &e.effects {
                let targets = resolve(&world, eff).map_err(|err| SimError::InvalidEvent {
                    id: e.id.clone(),
                    errors: vec![err],
                })?;
                ns.extend(targets.nodes.iter().copied());
                es.extend(targets.edges.iter().copied());
                let commodities = eff
                    .filter
                    .commodities
                    .iter()
                    .filter_map(|c| commodity_index.get(c).copied())
                    .collect();
                effects.push(ResolvedEffect {
                    metric: eff.metric,
                    multiplier: eff.multiplier,
                    targets,
                    commodities,
                });
            }
            event_states.push(EventState {
                event: e,
                effects,
                nodes: ns,
                edges: es,
                started: false,
                ended: false,
            });
        }

        let rng = SplitMix64::new(config.seed);
        Ok(Self {
            world,
            config,
            tick: 0,
            commodity_index,
            node_index,
            node_out,
            node_coefs,
            node_fd,
            in_edges,
            out_edges,
            edge_commodity,
            edge_supplier,
            edge_buyer,
            nodes,
            edges,
            shipments,
            events: event_states,
            scheduled: Vec::new(),
            records: Vec::new(),
            tick_record_start: 0,
            cumulative_unmet: 0.0,
            rng,
        })
    }

    pub const fn tick(&self) -> u32 {
        self.tick
    }

    pub fn world(&self) -> &Arc<World> {
        &self.world
    }

    pub const fn config(&self) -> &SimConfig {
        &self.config
    }

    pub const fn is_finished(&self) -> bool {
        self.tick >= self.config.horizon_days
    }

    pub fn records(&self) -> &[SimulationRecord] {
        &self.records
    }

    pub fn events(&self) -> Vec<&WorldEvent> {
        self.events.iter().map(|e| &e.event).collect()
    }

    pub fn date(&self, tick: u32) -> String {
        crate::model::add_days(&self.world.start_date, tick)
            .unwrap_or_else(|| format!("day {tick}"))
    }

    /// Advance one day and return the new frame.
    pub fn step(&mut self) -> Result<Frame, SimError> {
        if self.is_finished() {
            return Err(SimError::Finished);
        }
        self.tick += 1;
        let t = self.tick;
        self.tick_record_start = self.records.len();
        self.apply_events(t);
        self.receive_shipments(t);
        self.apply_scheduled(t);
        self.produce();
        self.consume_final_demand();
        self.order_and_dispatch(t);
        self.update_prices();
        self.detect_status_changes(t);
        self.check_invariants()?;
        Ok(self.frame())
    }

    // ---------------------------------------------------------------- 1. events

    fn apply_events(&mut self, t: u32) {
        for n in &mut self.nodes {
            n.cap_mult = 1.0;
            n.demand_mult.iter_mut().for_each(|m| *m = 1.0);
        }
        for e in &mut self.edges {
            e.cap_mult = 1.0;
            e.lead_mult = 1.0;
            e.cost_mult = 1.0;
        }
        let nc = self.commodity_index.len();
        let mut new_records = Vec::new();
        for ev in &mut self.events {
            let active = ev.event.is_active(t);
            if active && !ev.started {
                ev.started = true;
                new_records.push((
                    RecordKind::EventStarted,
                    ev.event.id.clone(),
                    ev.event.title.clone(),
                    ev.nodes.clone(),
                    ev.edges.clone(),
                ));
            }
            if !active && ev.started && !ev.ended && t >= ev.event.end_tick_exclusive {
                ev.ended = true;
                new_records.push((
                    RecordKind::EventEnded,
                    ev.event.id.clone(),
                    ev.event.title.clone(),
                    ev.nodes.clone(),
                    ev.edges.clone(),
                ));
            }
            if !active {
                continue;
            }
            for eff in &ev.effects {
                match eff.metric {
                    Metric::ProductionCapacity => {
                        for &i in &eff.targets.nodes {
                            self.nodes[i].cap_mult *= eff.multiplier;
                        }
                    }
                    Metric::Demand => {
                        for &i in &eff.targets.nodes {
                            if eff.commodities.is_empty() {
                                for m in self.nodes[i].demand_mult.iter_mut().take(nc) {
                                    *m *= eff.multiplier;
                                }
                            } else {
                                for &c in &eff.commodities {
                                    self.nodes[i].demand_mult[c] *= eff.multiplier;
                                }
                            }
                        }
                    }
                    Metric::TradeCapacity => {
                        for &i in &eff.targets.edges {
                            self.edges[i].cap_mult *= eff.multiplier;
                        }
                    }
                    Metric::LeadTime => {
                        for &i in &eff.targets.edges {
                            self.edges[i].lead_mult *= eff.multiplier;
                        }
                    }
                    Metric::TransportCost => {
                        for &i in &eff.targets.edges {
                            self.edges[i].cost_mult *= eff.multiplier;
                        }
                    }
                }
            }
        }
        let clamp = |v: f64, m: Metric| {
            let (lo, hi) = m.range();
            v.clamp(lo, hi)
        };
        for n in &mut self.nodes {
            n.cap_mult = clamp(n.cap_mult, Metric::ProductionCapacity);
            n.demand_mult
                .iter_mut()
                .for_each(|m| *m = clamp(*m, Metric::Demand));
        }
        for e in &mut self.edges {
            e.cap_mult = clamp(e.cap_mult, Metric::TradeCapacity);
            e.lead_mult = clamp(e.lead_mult, Metric::LeadTime);
            e.cost_mult = clamp(e.cost_mult, Metric::TransportCost);
        }
        for (kind, id, title, nodes, edges) in new_records {
            let started = kind == RecordKind::EventStarted;
            let mut entity_ids: Vec<String> = nodes
                .iter()
                .map(|&i| self.world.nodes[i].id.clone())
                .collect();
            entity_ids.extend(edges.iter().map(|&i| self.world.edges[i].id.clone()));
            let message = if started {
                format!("Event started: {title}")
            } else {
                format!("Event ended: {title}")
            };
            let severity = if started {
                Severity::Warning
            } else {
                Severity::Info
            };
            self.push_record(
                t,
                kind,
                severity,
                message,
                entity_ids,
                vec![id.clone()],
                json!({ "eventId": id }),
            );
        }
    }

    // ---------------------------------------------------------------- 2. shipments

    fn receive_shipments(&mut self, t: u32) {
        let mut keep = Vec::with_capacity(self.shipments.len());
        for s in std::mem::take(&mut self.shipments) {
            if s.arrival_tick <= t {
                let b = self.edge_buyer[s.edge];
                let c = self.edge_commodity[s.edge];
                self.nodes[b].inventory[c] += s.quantity;
                let e = &mut self.edges[s.edge];
                e.in_transit = (e.in_transit - s.quantity).max(0.0);
            } else {
                keep.push(s);
            }
        }
        self.shipments = keep;
    }

    // ---------------------------------------------------------------- 3. actions

    fn apply_scheduled(&mut self, t: u32) {
        let (due, rest): (Vec<Scheduled>, Vec<Scheduled>) = std::mem::take(&mut self.scheduled)
            .into_iter()
            .partition(|s| s.tick <= t);
        self.scheduled = rest;
        for s in due {
            match s.action {
                AgentAction::AdjustOrder {
                    edge_id,
                    daily_quantity,
                } => {
                    if let Some(i) = self.edge_idx(&edge_id) {
                        self.edges[i].target_flow = daily_quantity.max(0.0);
                    }
                }
                AgentAction::SwitchSupplier {
                    from_edge_id,
                    to_edge_id,
                    daily_quantity,
                } => {
                    if let (Some(f), Some(to)) =
                        (self.edge_idx(&from_edge_id), self.edge_idx(&to_edge_id))
                    {
                        let q = daily_quantity.min(self.edges[f].target_flow).max(0.0);
                        self.edges[f].target_flow -= q;
                        self.edges[to].target_flow += q;
                        self.edges[to].enabled = true;
                    }
                }
                AgentAction::SetSafetyStock { node_id, days } => {
                    if let Some(&i) = self.node_index.get(&node_id) {
                        self.nodes[i].safety_days = days;
                    }
                }
                AgentAction::AdjustProductionPlan {
                    node_id,
                    daily_quantity,
                } => {
                    if let Some(&i) = self.node_index.get(&node_id) {
                        self.nodes[i].plan_override = daily_quantity;
                    }
                }
                AgentAction::Hold => {}
            }
        }
    }

    // ---------------------------------------------------------------- 4. production

    fn produce(&mut self) {
        let adj = self.config.adjustment_days;
        for i in 0..self.nodes.len() {
            let Some(out) = self.node_out[i] else {
                continue;
            };
            let spec = &self.world.nodes[i];
            let n = &mut self.nodes[i];
            let cap = spec.max_daily_capacity * n.cap_mult;
            let target_out = OUTPUT_BUFFER_DAYS * n.demand_estimate;
            let auto_plan = n.demand_estimate + (target_out - n.inventory[out]) / adj;
            let plan_raw = n.plan_override.unwrap_or(auto_plan).max(0.0);
            let plan = plan_raw.min(cap);
            let mut input_limit = f64::INFINITY;
            let mut binding: Option<usize> = None;
            for &(c, coef) in &self.node_coefs[i] {
                let lim = n.inventory[c] / coef;
                if lim < input_limit {
                    input_limit = lim;
                    binding = Some(c);
                }
            }
            let production = plan.min(input_limit).max(0.0);
            n.limited_by = if input_limit + EPS < plan {
                binding.map(|c| format!("input:{}", self.world.commodities[c].id))
            } else if plan_raw > cap + EPS {
                Some("capacity".to_string())
            } else {
                None
            };
            for &(c, coef) in &self.node_coefs[i] {
                n.inventory[c] = (n.inventory[c] - coef * production).max(0.0);
                n.expected_use[c] = coef * plan;
            }
            n.inventory[out] += production;
            n.production = production;
            n.plan = plan;
        }
    }

    // ---------------------------------------------------------------- 5. final demand

    fn consume_final_demand(&mut self) {
        let eps = self.config.price_elasticity;
        for i in 0..self.nodes.len() {
            if self.node_fd[i].is_empty() {
                continue;
            }
            let n = &mut self.nodes[i];
            for &(c, base) in &self.node_fd[i] {
                let price_factor = n.consumer_price[c].max(1e-6).powf(-eps);
                let demand = base * n.demand_mult[c] * price_factor;
                let fulfilled = demand.min(n.inventory[c]).max(0.0);
                n.inventory[c] -= fulfilled;
                n.fd_requested[c] = demand;
                n.fd_fulfilled[c] = fulfilled;
                n.expected_use[c] = demand;
                self.cumulative_unmet += demand - fulfilled;
            }
        }
    }

    // ---------------------------------------------------------------- 6. orders & dispatch

    fn effective_lead(&self, e: usize) -> u32 {
        let base = f64::from(self.world.edges[e].lead_time_days.max(1));
        ((base * self.edges[e].lead_mult).round() as u32).max(1)
    }

    fn order_and_dispatch(&mut self, t: u32) {
        let adj = self.config.adjustment_days;
        let max_mult = self.config.max_order_multiple;
        for e in &mut self.edges {
            e.ordered = 0.0;
            e.dispatched = 0.0;
        }
        // Orders.
        for b in 0..self.nodes.len() {
            let uses: Vec<usize> = if self.node_fd[b].is_empty() {
                self.node_coefs[b].iter().map(|(c, _)| *c).collect()
            } else {
                self.node_fd[b].iter().map(|(c, _)| *c).collect()
            };
            for c in uses {
                let use_ = self.nodes[b].expected_use[c];
                let edges = &self.in_edges[b][c];
                let w: f64 = edges
                    .iter()
                    .filter(|&&e| self.edges[e].enabled)
                    .map(|&e| self.edges[e].target_flow)
                    .sum();
                if w <= EPS {
                    continue;
                }
                let mut pipeline_target = 0.0;
                let mut in_transit = 0.0;
                for &e in edges {
                    in_transit += self.edges[e].in_transit;
                    if self.edges[e].enabled {
                        let lead = f64::from(self.effective_lead(e));
                        pipeline_target += self.edges[e].target_flow / w * use_ * (lead - 1.0);
                    }
                }
                let target_position = use_ * self.nodes[b].safety_days + pipeline_target;
                let position = self.nodes[b].inventory[c] + in_transit;
                let total = (use_ + (target_position - position) / adj).clamp(0.0, max_mult * use_);
                for &e in edges {
                    if !self.edges[e].enabled {
                        continue;
                    }
                    let cap = self.world.edges[e].daily_capacity * self.edges[e].cap_mult;
                    self.edges[e].ordered =
                        (total * self.edges[e].target_flow / w).min(cap).max(0.0);
                }
            }
        }
        // Allocation and dispatch: proportional rationing when requests exceed stock.
        let alpha = self.config.demand_smoothing;
        for s in 0..self.nodes.len() {
            let Some(out) = self.node_out[s] else {
                continue;
            };
            let requested: f64 = self.out_edges[s]
                .iter()
                .map(|&e| self.edges[e].ordered)
                .sum();
            let available = self.nodes[s].inventory[out];
            let ratio = if requested > available && requested > 0.0 {
                available / requested
            } else {
                1.0
            };
            let mut dispatched = 0.0;
            for k in 0..self.out_edges[s].len() {
                let e = self.out_edges[s][k];
                let q = self.edges[e].ordered * ratio;
                if q <= EPS {
                    continue;
                }
                let mut lead = self.effective_lead(e);
                if self.config.lead_time_jitter > 0.0 {
                    let extra =
                        self.rng.next_f64() * self.config.lead_time_jitter * f64::from(lead);
                    lead += extra.round() as u32;
                }
                self.shipments.push(Shipment {
                    edge: e,
                    quantity: q,
                    arrival_tick: t + lead,
                });
                self.edges[e].dispatched = q;
                self.edges[e].in_transit += q;
                dispatched += q;
            }
            let n = &mut self.nodes[s];
            n.inventory[out] = (n.inventory[out] - dispatched).max(0.0);
            n.requested = requested;
            n.dispatched = dispatched;
            n.demand_estimate += alpha * (requested - n.demand_estimate);
        }
    }

    // ---------------------------------------------------------------- 7. prices

    fn delivered_index(&self, b: usize, c: usize) -> Option<f64> {
        let mut num = 0.0;
        let mut den = 0.0;
        for &e in &self.in_edges[b][c] {
            let es = &self.edges[e];
            if !es.enabled || es.target_flow <= EPS {
                continue;
            }
            let uc = self.world.edges[e].unit_transport_cost;
            let sp = self.nodes[self.edge_supplier[e]].price;
            num += es.target_flow * (sp + uc * es.cost_mult);
            den += es.target_flow * (1.0 + uc);
        }
        ratio(num, den)
    }

    fn update_prices(&mut self) {
        let cfg = &self.config;
        let nc = self.commodity_index.len();
        let mut new_input: Vec<Vec<f64>> = Vec::with_capacity(self.nodes.len());
        for b in 0..self.nodes.len() {
            let mut v = self.nodes[b].input_price.clone();
            for (c, slot) in v.iter_mut().enumerate().take(nc) {
                if let Some(p) = self.delivered_index(b, c) {
                    *slot = p;
                }
            }
            new_input.push(v);
        }
        let mut new_price = Vec::with_capacity(self.nodes.len());
        for i in 0..self.nodes.len() {
            let n = &self.nodes[i];
            if self.node_out[i].is_none() {
                new_price.push(n.price);
                continue;
            }
            let shortage = ratio((n.requested - n.dispatched).max(0.0), n.requested).unwrap_or(0.0);
            let coef_sum: f64 = self.node_coefs[i].iter().map(|(_, k)| k).sum();
            let input_index = if coef_sum > 0.0 {
                self.node_coefs[i]
                    .iter()
                    .map(|&(c, k)| k * new_input[i][c])
                    .sum::<f64>()
                    / coef_sum
            } else {
                1.0
            };
            let target = (1.0 + cfg.price_sensitivity * shortage)
                * (1.0 + cfg.cost_pass_through * coef_sum.min(1.0) * (input_index - 1.0));
            let p = (n.price + cfg.price_smoothing * (target - n.price))
                .clamp(cfg.min_price, cfg.max_price);
            new_price.push(p);
        }
        for i in 0..self.nodes.len() {
            let fd = self.node_fd[i].clone();
            let n = &mut self.nodes[i];
            n.input_price = std::mem::take(&mut new_input[i]);
            n.price = new_price[i];
            for (c, _) in fd {
                let unmet = ratio(
                    (n.fd_requested[c] - n.fd_fulfilled[c]).max(0.0),
                    n.fd_requested[c],
                )
                .unwrap_or(0.0);
                let target = n.input_price[c] * (1.0 + cfg.price_sensitivity * unmet);
                n.consumer_price[c] = (n.consumer_price[c]
                    + cfg.price_smoothing * (target - n.consumer_price[c]))
                    .clamp(cfg.min_price, cfg.max_price);
            }
        }
    }

    // ---------------------------------------------------------------- 8. status & causes

    fn household_fulfillment(&self, i: usize) -> Option<f64> {
        let req: f64 = self.nodes[i].fd_requested.iter().sum();
        let ful: f64 = self.nodes[i].fd_fulfilled.iter().sum();
        ratio(ful, req)
    }

    fn compute_status(&self, i: usize) -> NodeStatus {
        let spec = &self.world.nodes[i];
        let n = &self.nodes[i];
        if spec.is_household() {
            return match self.household_fulfillment(i) {
                Some(f) if f < 0.85 => NodeStatus::Critical,
                Some(f) if f < 0.97 => NodeStatus::Warning,
                _ => NodeStatus::Ok,
            };
        }
        let pi = ratio(n.production, spec.baseline_daily_output).unwrap_or(1.0);
        let fill = ratio(n.dispatched, n.requested).unwrap_or(1.0);
        let bottleneck = n.limited_by.is_some();
        if (bottleneck && pi < 0.6) || fill < 0.6 {
            NodeStatus::Critical
        } else if (bottleneck && pi < 0.95) || fill < 0.9 {
            NodeStatus::Warning
        } else {
            NodeStatus::Ok
        }
    }

    /// Commodities in which node `i` is short this tick.
    fn short_commodities(&self, i: usize) -> Vec<usize> {
        let n = &self.nodes[i];
        if self.world.nodes[i].is_household() {
            return self.node_fd[i]
                .iter()
                .filter(|(c, _)| {
                    ratio(n.fd_fulfilled[*c], n.fd_requested[*c]).is_some_and(|r| r < 0.97)
                })
                .map(|(c, _)| *c)
                .collect();
        }
        match n
            .limited_by
            .as_deref()
            .and_then(|l| l.strip_prefix("input:"))
        {
            Some(com) => self.commodity_index.get(com).copied().into_iter().collect(),
            None => Vec::new(),
        }
    }

    fn causes_for(&self, i: usize, t: u32) -> Vec<String> {
        let mut causes: BTreeSet<String> = BTreeSet::new();
        for ev in self.events.iter().filter(|e| e.event.is_active(t)) {
            if ev.nodes.contains(&i) {
                causes.insert(ev.event.id.clone());
            }
        }
        for c in self.short_commodities(i) {
            for &e in &self.in_edges[i][c] {
                let es = &self.edges[e];
                if !es.enabled && es.in_transit <= EPS {
                    continue;
                }
                let disrupted = es.cap_mult < 1.0 - EPS || es.lead_mult > 1.0 + EPS;
                if disrupted {
                    for ev in self
                        .events
                        .iter()
                        .filter(|x| x.event.is_active(t) && x.edges.contains(&e))
                    {
                        causes.insert(ev.event.id.clone());
                    }
                }
                let s = self.edge_supplier[e];
                let sup = &self.nodes[s];
                if (sup.status != NodeStatus::Ok || es.dispatched + EPS < es.ordered * 0.95)
                    && let Some(r) = &sup.last_status_record
                    && sup.status != NodeStatus::Ok
                {
                    causes.insert(r.clone());
                }
            }
        }
        causes.into_iter().collect()
    }

    fn detect_status_changes(&mut self, t: u32) {
        for i in 0..self.nodes.len() {
            let new = self.compute_status(i);
            let old = self.nodes[i].status;
            if new == old {
                continue;
            }
            let spec = &self.world.nodes[i];
            let n = &self.nodes[i];
            let worse = new > old;
            let (kind, message, payload) = if spec.is_household() {
                let f = self.household_fulfillment(i).unwrap_or(1.0);
                let short: Vec<String> = self
                    .short_commodities(i)
                    .iter()
                    .map(|&c| {
                        let r = ratio(n.fd_fulfilled[c], n.fd_requested[c]).unwrap_or(1.0);
                        format!("{} {:.0}%", self.world.commodities[c].id, r * 100.0)
                    })
                    .collect();
                let kind = if new == NodeStatus::Ok {
                    RecordKind::Recovered
                } else {
                    RecordKind::ShortageDetected
                };
                let msg = if new == NodeStatus::Ok {
                    format!("{}: consumer demand fully served again", spec.id)
                } else {
                    format!(
                        "{}: consumer demand fulfilment {:.0}% ({})",
                        spec.id,
                        f * 100.0,
                        short.join(", ")
                    )
                };
                (kind, msg, json!({ "fulfillment": f, "status": new }))
            } else {
                let pi = ratio(n.production, spec.baseline_daily_output).unwrap_or(1.0);
                let fill = ratio(n.dispatched, n.requested).unwrap_or(1.0);
                let kind = if new == NodeStatus::Ok {
                    RecordKind::Recovered
                } else if n.limited_by.is_some() {
                    RecordKind::ProductionChanged
                } else {
                    RecordKind::ShortageDetected
                };
                let limit = n
                    .limited_by
                    .as_deref()
                    .map(|l| format!(", limited by {}", l.trim_start_matches("input:")))
                    .unwrap_or_default();
                let msg = if new == NodeStatus::Ok {
                    format!(
                        "{}: production back to normal ({:.0}% of baseline)",
                        spec.id,
                        pi * 100.0
                    )
                } else {
                    format!(
                        "{}: production {:.0}% of baseline, orders filled {:.0}%{limit}",
                        spec.id,
                        pi * 100.0,
                        fill * 100.0
                    )
                };
                (
                    kind,
                    msg,
                    json!({ "productionIndex": pi, "fillRatio": fill, "limitedBy": n.limited_by, "status": new }),
                )
            };
            let severity = match new {
                NodeStatus::Ok => Severity::Info,
                NodeStatus::Warning => Severity::Warning,
                NodeStatus::Critical => Severity::Critical,
            };
            let causes = if worse || new != NodeStatus::Ok {
                self.causes_for(i, t)
            } else {
                Vec::new()
            };
            let id = self.push_record(
                t,
                kind,
                severity,
                message,
                vec![spec.id.clone()],
                causes,
                payload,
            );
            let n = &mut self.nodes[i];
            n.status = new;
            n.last_status_record = Some(id);
        }
    }

    fn check_invariants(&self) -> Result<(), SimError> {
        let fail = |message: String| {
            Err(SimError::Invariant {
                tick: self.tick,
                message,
            })
        };
        for (i, n) in self.nodes.iter().enumerate() {
            let id = &self.world.nodes[i].id;
            if n.inventory.iter().any(|v| !v.is_finite() || *v < -EPS) {
                return fail(format!("{id}: negative or non-finite inventory"));
            }
            if !n.price.is_finite() || n.consumer_price.iter().any(|p| !p.is_finite()) {
                return fail(format!("{id}: non-finite price"));
            }
            let cap = self.world.nodes[i].max_daily_capacity * n.cap_mult;
            if self.node_out[i].is_some() && n.production > cap + 1e-6 {
                return fail(format!(
                    "{id}: production {} exceeds capacity {cap}",
                    n.production
                ));
            }
            if n.dispatched > n.requested + 1e-6 {
                return fail(format!("{id}: dispatched more than requested"));
            }
        }
        for (i, e) in self.edges.iter().enumerate() {
            if !e.in_transit.is_finite() || e.in_transit < -1e-6 || !e.target_flow.is_finite() {
                return fail(format!("{}: invalid edge state", self.world.edges[i].id));
            }
        }
        Ok(())
    }

    // ---------------------------------------------------------------- records

    #[allow(clippy::too_many_arguments)]
    fn push_record(
        &mut self,
        tick: u32,
        kind: RecordKind,
        severity: Severity,
        message: String,
        entity_ids: Vec<String>,
        cause_ids: Vec<String>,
        payload: serde_json::Value,
    ) -> String {
        let sequence = self.records.len() as u64 + 1;
        let id = format!("r{sequence}");
        self.records.push(SimulationRecord {
            id: id.clone(),
            sequence,
            tick,
            kind,
            severity,
            message,
            entity_ids,
            cause_ids,
            payload,
        });
        id
    }

    // ---------------------------------------------------------------- frames

    /// Current state as a frame (tick 0 gives the initial state).
    pub fn frame(&self) -> Frame {
        let w = &*self.world;
        let mut nodes = Vec::with_capacity(self.nodes.len());
        for (i, n) in self.nodes.iter().enumerate() {
            let spec = &w.nodes[i];
            let household = spec.is_household();
            let mut inventory = BTreeMap::new();
            let mut coverage = BTreeMap::new();
            let commodities: Vec<usize> = if household {
                self.node_fd[i].iter().map(|(c, _)| *c).collect()
            } else {
                self.node_coefs[i]
                    .iter()
                    .map(|(c, _)| *c)
                    .chain(self.node_out[i])
                    .collect()
            };
            for c in commodities {
                let id = w.commodities[c].id.clone();
                inventory.insert(id.clone(), n.inventory[c]);
                if Some(c) != self.node_out[i]
                    && let Some(d) = ratio(n.inventory[c], n.expected_use[c])
                {
                    coverage.insert(id, d);
                }
            }
            let mut demand_requested = BTreeMap::new();
            let mut demand_fulfilled = BTreeMap::new();
            let mut consumer_prices = BTreeMap::new();
            for &(c, _) in &self.node_fd[i] {
                let id = &w.commodities[c].id;
                demand_requested.insert(id.clone(), n.fd_requested[c]);
                demand_fulfilled.insert(id.clone(), n.fd_fulfilled[c]);
                consumer_prices.insert(id.clone(), n.consumer_price[c]);
            }
            nodes.push(NodeFrame {
                id: spec.id.clone(),
                status: n.status,
                production: n.production,
                effective_capacity: spec.max_daily_capacity * n.cap_mult,
                production_index: if household {
                    None
                } else {
                    ratio(n.production, spec.baseline_daily_output)
                },
                limited_by: n.limited_by.clone(),
                price: n.price,
                requested: n.requested,
                dispatched: n.dispatched,
                fulfillment: if household {
                    self.household_fulfillment(i)
                } else {
                    ratio(n.dispatched, n.requested)
                },
                safety_stock_days: n.safety_days,
                inventory,
                coverage_days: coverage,
                demand_requested,
                demand_fulfilled,
                consumer_prices,
            });
        }

        let mut edges = Vec::new();
        for (i, e) in self.edges.iter().enumerate() {
            if !e.enabled && e.in_transit <= EPS {
                continue;
            }
            let spec = &w.edges[i];
            edges.push(EdgeFrame {
                id: spec.id.clone(),
                enabled: e.enabled,
                target_flow: e.target_flow,
                ordered: e.ordered,
                flow: e.dispatched,
                flow_index: ratio(e.dispatched, spec.baseline_daily_flow),
                effective_capacity: spec.daily_capacity * e.cap_mult,
                in_transit: e.in_transit,
                lead_time_days: self.effective_lead(i),
                disrupted: e.cap_mult < 1.0 - EPS
                    || e.lead_mult > 1.0 + EPS
                    || e.cost_mult > 1.0 + EPS,
            });
        }

        // Global indicators.
        let mut fd_req = 0.0;
        let mut fd_ful = 0.0;
        let mut cpi_num = 0.0;
        let mut cpi_den = 0.0;
        let mut prod = 0.0;
        let mut prod_base = 0.0;
        let mut inv = 0.0;
        let mut use_base = 0.0;
        for (i, n) in self.nodes.iter().enumerate() {
            let spec = &w.nodes[i];
            for &(c, base) in &self.node_fd[i] {
                fd_req += n.fd_requested[c];
                fd_ful += n.fd_fulfilled[c];
                cpi_num += base * n.consumer_price[c];
                cpi_den += base;
            }
            if self.node_out[i].is_some() {
                prod += n.production;
                prod_base += spec.baseline_daily_output;
                for &(c, coef) in &self.node_coefs[i] {
                    inv += n.inventory[c];
                    use_base += coef * spec.baseline_daily_output;
                }
            }
        }
        let mut trade = 0.0;
        let mut trade_base = 0.0;
        let mut cost = 0.0;
        let mut cost_base = 0.0;
        for (i, e) in self.edges.iter().enumerate() {
            let spec = &w.edges[i];
            if spec.mode == TransportMode::Domestic {
                continue;
            }
            trade += e.dispatched;
            trade_base += spec.baseline_daily_flow;
            cost += e.dispatched * spec.unit_transport_cost * e.cost_mult;
            cost_base += spec.baseline_daily_flow * spec.unit_transport_cost;
        }
        let indicators = Indicators {
            demand_fulfillment: ratio(fd_ful, fd_req),
            production_index: ratio(prod, prod_base),
            price_index: ratio(cpi_num, cpi_den),
            inventory_coverage_days: ratio(inv, use_base),
            trade_volume_index: ratio(trade, trade_base),
            logistics_cost_index: ratio(cost, cost_base),
            unmet_demand: (fd_req - fd_ful).max(0.0),
            cumulative_unmet_demand: self.cumulative_unmet,
        };

        let countries = w
            .countries
            .iter()
            .map(|country| {
                let mut req = 0.0;
                let mut ful = 0.0;
                let mut cpi_n = 0.0;
                let mut cpi_d = 0.0;
                let mut p = 0.0;
                let mut pb = 0.0;
                for (i, spec) in w
                    .nodes
                    .iter()
                    .enumerate()
                    .filter(|(_, s)| s.country_id == country.id)
                {
                    let n = &self.nodes[i];
                    for &(c, base) in &self.node_fd[i] {
                        req += n.fd_requested[c];
                        ful += n.fd_fulfilled[c];
                        cpi_n += base * n.consumer_price[c];
                        cpi_d += base;
                    }
                    if self.node_out[i].is_some() {
                        p += n.production;
                        pb += spec.baseline_daily_output;
                    }
                }
                let df = ratio(ful, req);
                let pi = ratio(p, pb);
                let status = if df.is_some_and(|d| d < 0.85) || pi.is_some_and(|x| x < 0.7) {
                    NodeStatus::Critical
                } else if df.is_some_and(|d| d < 0.97) || pi.is_some_and(|x| x < 0.93) {
                    NodeStatus::Warning
                } else {
                    NodeStatus::Ok
                };
                CountryFrame {
                    id: country.id.clone(),
                    status,
                    demand_fulfillment: df,
                    production_index: pi,
                    price_index: ratio(cpi_n, cpi_d),
                }
            })
            .collect();

        let commodities = w
            .commodities
            .iter()
            .enumerate()
            .map(|(c, com)| {
                let mut pn = 0.0;
                let mut pd = 0.0;
                let mut req = 0.0;
                let mut ful = 0.0;
                for (i, n) in self.nodes.iter().enumerate() {
                    if self.node_out[i] == Some(c) {
                        pn += n.price * w.nodes[i].baseline_daily_output;
                        pd += w.nodes[i].baseline_daily_output;
                    }
                    req += n.fd_requested[c];
                    ful += n.fd_fulfilled[c];
                }
                CommodityFrame {
                    id: com.id.clone(),
                    price_index: ratio(pn, pd),
                    fulfillment: ratio(ful, req),
                }
            })
            .collect();

        Frame {
            tick: self.tick,
            date: self.date(self.tick),
            indicators,
            countries,
            commodities,
            nodes,
            edges,
            active_event_ids: self
                .events
                .iter()
                .filter(|e| self.tick > 0 && e.event.is_active(self.tick))
                .map(|e| e.event.id.clone())
                .collect(),
            record_ids: self.records[self.tick_record_start.min(self.records.len())..]
                .iter()
                .filter(|r| r.tick == self.tick)
                .map(|r| r.id.clone())
                .collect(),
        }
    }

    // ---------------------------------------------------------------- agents

    fn edge_idx(&self, id: &str) -> Option<usize> {
        self.world
            .edges
            .binary_search_by(|e| e.id.as_str().cmp(id))
            .ok()
    }

    fn observe_edge(&self, e: usize) -> ObservedEdge {
        let spec = &self.world.edges[e];
        let es = &self.edges[e];
        let s = self.edge_supplier[e];
        let sup_spec = &self.world.nodes[s];
        let sup = &self.nodes[s];
        ObservedEdge {
            id: spec.id.clone(),
            buyer_id: spec.buyer_id.clone(),
            supplier_id: spec.supplier_id.clone(),
            supplier_country: sup_spec.country_id.clone(),
            commodity: spec.commodity_id.clone(),
            mode: spec.mode,
            enabled: es.enabled,
            baseline_flow: spec.baseline_daily_flow,
            target_flow: es.target_flow,
            ordered: es.ordered,
            delivered_dispatch: es.dispatched,
            fill_ratio: ratio(es.dispatched, es.ordered),
            base_capacity: spec.daily_capacity,
            effective_capacity: spec.daily_capacity * es.cap_mult,
            headroom: (spec.daily_capacity - es.target_flow).max(0.0),
            lead_time_days: self.effective_lead(e),
            unit_transport_cost: spec.unit_transport_cost * es.cost_mult,
            disrupted: es.cap_mult < 1.0 - EPS
                || es.lead_mult > 1.0 + EPS
                || es.cost_mult > 1.0 + EPS,
            supplier_status: sup.status,
            supplier_price: sup.price,
            supplier_spare_capacity: (sup_spec.max_daily_capacity * sup.cap_mult - sup.production)
                .max(0.0),
        }
    }

    /// The local view of the world for one agent.
    pub fn observe(&self, agent_id: &str) -> Result<AgentObservation, SimError> {
        let agent = self
            .world
            .agent(agent_id)
            .ok_or_else(|| SimError::UnknownAgent(agent_id.into()))?
            .clone();
        let controlled: Vec<usize> = agent
            .controlled_node_ids
            .iter()
            .filter_map(|id| self.node_index.get(id).copied())
            .collect();
        let mut nodes = Vec::new();
        let mut inbound = Vec::new();
        let mut alternatives = Vec::new();
        let mut related_nodes: BTreeSet<usize> = controlled.iter().copied().collect();
        let mut related_edges: BTreeSet<usize> = BTreeSet::new();
        for &i in &controlled {
            let spec = &self.world.nodes[i];
            let n = &self.nodes[i];
            let used: Vec<usize> = if spec.is_household() {
                self.node_fd[i].iter().map(|(c, _)| *c).collect()
            } else {
                self.node_coefs[i].iter().map(|(c, _)| *c).collect()
            };
            let mut inputs = Vec::new();
            for c in used {
                let edges = &self.in_edges[i][c];
                inputs.push(ObservedInput {
                    commodity: self.world.commodities[c].id.clone(),
                    inventory: n.inventory[c],
                    expected_daily_use: n.expected_use[c],
                    coverage_days: ratio(n.inventory[c], n.expected_use[c]),
                    in_transit: edges.iter().map(|&e| self.edges[e].in_transit).sum(),
                    ordered_last_tick: edges.iter().map(|&e| self.edges[e].ordered).sum(),
                    dispatched_to_me_last_tick: edges
                        .iter()
                        .map(|&e| self.edges[e].dispatched)
                        .sum(),
                });
                for &e in edges {
                    related_edges.insert(e);
                    related_nodes.insert(self.edge_supplier[e]);
                    if self.edges[e].enabled {
                        inbound.push(self.observe_edge(e));
                    } else {
                        alternatives.push(self.observe_edge(e));
                    }
                }
            }
            nodes.push(ObservedNode {
                id: spec.id.clone(),
                sector: spec.sector,
                country_id: spec.country_id.clone(),
                status: n.status,
                production: n.production,
                baseline_output: spec.baseline_daily_output,
                effective_capacity: spec.max_daily_capacity * n.cap_mult,
                max_capacity: spec.max_daily_capacity,
                production_plan_override: n.plan_override,
                default_safety_stock_days: spec.safety_stock_days,
                limited_by: n.limited_by.clone(),
                safety_stock_days: n.safety_days,
                price: n.price,
                orders_received: n.requested,
                dispatched: n.dispatched,
                fulfillment: if spec.is_household() {
                    self.household_fulfillment(i)
                } else {
                    ratio(n.dispatched, n.requested)
                },
                inputs,
            });
        }
        let frame = self.frame();
        let events = self
            .events
            .iter()
            .filter(|e| e.started || e.event.start_tick <= self.tick + 1)
            .map(|e| ObservedEvent {
                id: e.event.id.clone(),
                title: e.event.title.clone(),
                start_tick: e.event.start_tick,
                end_tick_exclusive: e.event.end_tick_exclusive,
                active: e.event.is_active(self.tick),
                affects_me: e.nodes.iter().any(|n| related_nodes.contains(n))
                    || e.edges.iter().any(|x| related_edges.contains(x)),
            })
            .collect();
        let related_ids: BTreeSet<&str> = related_nodes
            .iter()
            .map(|&i| self.world.nodes[i].id.as_str())
            .collect();
        let recent_records = self
            .records
            .iter()
            .rev()
            .filter(|r| {
                r.entity_ids
                    .iter()
                    .any(|id| related_ids.contains(id.as_str()))
                    || r.kind == RecordKind::EventStarted
            })
            .take(12)
            .cloned()
            .collect();
        Ok(AgentObservation {
            agent,
            tick: self.tick,
            date: self.date(self.tick),
            nodes,
            inbound,
            alternatives,
            market: frame.commodities,
            global: frame.indicators,
            events,
            recent_records,
        })
    }

    /// True if any of the agent's nodes is not `Ok` (used for event-driven decisions).
    pub fn agent_in_trouble(&self, agent: &AgentSpec) -> bool {
        agent
            .controlled_node_ids
            .iter()
            .filter_map(|id| self.node_index.get(id))
            .any(|&i| self.nodes[i].status != NodeStatus::Ok)
    }

    /// Validate proposed decisions, schedule accepted actions for the next tick and log
    /// everything. Proposals are processed in agent-id order so results are stable.
    pub fn submit_decisions(&mut self, mut proposals: Vec<ProposedDecision>) -> Vec<AgentDecision> {
        proposals.sort_by(|a, b| a.agent_id.cmp(&b.agent_id));
        let t = self.tick;
        let effective = t + 1;
        let mut projected: BTreeMap<usize, f64> = BTreeMap::new();
        let mut edge_owner: BTreeMap<usize, String> = BTreeMap::new();
        let mut node_owner: BTreeMap<(usize, &'static str), String> = BTreeMap::new();
        let mut decisions = Vec::new();
        for p in proposals {
            let agent = self.world.agent(&p.agent_id).cloned();
            let rationale: String = p.rationale.chars().take(600).collect();
            let decision_record = self.push_record(
                t,
                RecordKind::AgentProposed,
                Severity::Info,
                format!("{} proposed {} action(s): {}", p.agent_id, p.actions.len(), rationale.chars().take(160).collect::<String>()),
                agent.as_ref().map(|a| a.controlled_node_ids.clone()).unwrap_or_default(),
                Vec::new(),
                json!({ "agentId": p.agent_id, "policy": p.policy, "actions": p.actions, "rationale": rationale }),
            );
            if let Some(reason) = &p.fallback_reason {
                self.push_record(
                    t,
                    RecordKind::AgentFallback,
                    Severity::Warning,
                    format!("{} fell back to rule-based policy: {reason}", p.agent_id),
                    vec![p.agent_id.clone()],
                    vec![decision_record.clone()],
                    json!({ "agentId": p.agent_id, "reason": reason }),
                );
            }
            let mut outcomes = Vec::new();
            for action in p.actions {
                let verdict = match &agent {
                    None => Err(format!("unknown agent '{}'", p.agent_id)),
                    Some(a) => self.validate_action(
                        a,
                        &action,
                        &mut projected,
                        &mut edge_owner,
                        &mut node_owner,
                    ),
                };
                let (accepted, reason, record_id) = match verdict {
                    Ok(summary) => {
                        let id = if matches!(action, AgentAction::Hold) {
                            decision_record.clone()
                        } else {
                            self.scheduled.push(Scheduled {
                                tick: effective,
                                action: action.clone(),
                            });
                            self.push_record(
                                t,
                                RecordKind::ActionApplied,
                                Severity::Info,
                                format!("{}: {summary} (effective day {effective})", p.agent_id),
                                action_entities(&action),
                                vec![decision_record.clone()],
                                json!({ "agentId": p.agent_id, "action": action, "effectiveTick": effective }),
                            )
                        };
                        (true, None, id)
                    }
                    Err(reason) => {
                        let id = self.push_record(
                            t,
                            RecordKind::ActionRejected,
                            Severity::Warning,
                            format!("{}: {} rejected – {reason}", p.agent_id, action.kind()),
                            action_entities(&action),
                            vec![decision_record.clone()],
                            json!({ "agentId": p.agent_id, "action": action, "reason": reason }),
                        );
                        (false, Some(reason), id)
                    }
                };
                outcomes.push(ActionOutcome {
                    action,
                    accepted,
                    reason,
                    record_id,
                });
            }
            decisions.push(AgentDecision {
                agent_id: p.agent_id,
                observed_tick: t,
                effective_tick: effective,
                policy: p.policy,
                rationale,
                outcomes,
                model: p.model,
                fallback_reason: p.fallback_reason,
                latency_ms: p.latency_ms,
                tool_calls: p.tool_calls,
                record_id: decision_record,
            });
        }
        decisions
    }

    fn validate_action(
        &self,
        agent: &AgentSpec,
        action: &AgentAction,
        projected: &mut BTreeMap<usize, f64>,
        edge_owner: &mut BTreeMap<usize, String>,
        node_owner: &mut BTreeMap<(usize, &'static str), String>,
    ) -> Result<String, String> {
        let owns = |node_id: &str| agent.controlled_node_ids.iter().any(|n| n == node_id);
        let claim_edge = |e: usize, owner: &mut BTreeMap<usize, String>| -> Result<(), String> {
            match owner.get(&e) {
                Some(other) if other != &agent.id => Err(format!(
                    "conflicts with an earlier action by {other} on the same edge this round"
                )),
                _ => {
                    owner.insert(e, agent.id.clone());
                    Ok(())
                }
            }
        };
        let finite_nonneg = |q: f64, what: &str| {
            if q.is_finite() && q >= 0.0 {
                Ok(())
            } else {
                Err(format!("{what} must be a finite non-negative number"))
            }
        };
        match action {
            AgentAction::Hold => Ok("hold".into()),
            AgentAction::AdjustOrder {
                edge_id,
                daily_quantity,
            } => {
                if agent.kind == AgentKind::Logistics {
                    return Err("logistics agents may only switch transport modes".into());
                }
                let e = self
                    .edge_idx(edge_id)
                    .ok_or_else(|| format!("unknown edge '{edge_id}'"))?;
                let spec = &self.world.edges[e];
                if !owns(&spec.buyer_id) {
                    return Err(format!("agent does not control buyer {}", spec.buyer_id));
                }
                if !self.edges[e].enabled {
                    return Err(
                        "edge is an inactive candidate relation; use switch_supplier".into(),
                    );
                }
                finite_nonneg(*daily_quantity, "dailyQuantity")?;
                if *daily_quantity > spec.daily_capacity + EPS {
                    return Err(format!(
                        "dailyQuantity {daily_quantity:.2} exceeds edge capacity {:.2}",
                        spec.daily_capacity
                    ));
                }
                claim_edge(e, edge_owner)?;
                projected.insert(e, *daily_quantity);
                Ok(format!(
                    "planned volume on {edge_id} set to {daily_quantity:.2}/day"
                ))
            }
            AgentAction::SwitchSupplier {
                from_edge_id,
                to_edge_id,
                daily_quantity,
            } => {
                let f = self
                    .edge_idx(from_edge_id)
                    .ok_or_else(|| format!("unknown edge '{from_edge_id}'"))?;
                let to = self
                    .edge_idx(to_edge_id)
                    .ok_or_else(|| format!("unknown edge '{to_edge_id}'"))?;
                if f == to {
                    return Err("fromEdgeId and toEdgeId must differ".into());
                }
                let (fs, ts) = (&self.world.edges[f], &self.world.edges[to]);
                if fs.buyer_id != ts.buyer_id || fs.commodity_id != ts.commodity_id {
                    return Err(
                        "both edges must deliver the same commodity to the same buyer".into(),
                    );
                }
                if !owns(&fs.buyer_id) {
                    return Err(format!("agent does not control buyer {}", fs.buyer_id));
                }
                if agent.kind == AgentKind::Logistics && fs.supplier_id != ts.supplier_id {
                    return Err(
                        "logistics agents may only switch the transport mode, not the supplier"
                            .into(),
                    );
                }
                if !self.edges[f].enabled {
                    return Err(format!("{from_edge_id} is not an active relation"));
                }
                finite_nonneg(*daily_quantity, "dailyQuantity")?;
                if *daily_quantity <= EPS {
                    return Err("dailyQuantity must be positive".into());
                }
                let from_now = *projected.get(&f).unwrap_or(&self.edges[f].target_flow);
                let to_now = *projected.get(&to).unwrap_or(&self.edges[to].target_flow);
                if *daily_quantity > from_now + 1e-6 {
                    return Err(format!(
                        "only {from_now:.2}/day is planned on {from_edge_id}"
                    ));
                }
                if to_now + daily_quantity > ts.daily_capacity + 1e-6 {
                    return Err(format!(
                        "target edge capacity is {:.2}/day and {to_now:.2} is already planned",
                        ts.daily_capacity
                    ));
                }
                claim_edge(f, edge_owner)?;
                claim_edge(to, edge_owner)?;
                projected.insert(f, from_now - daily_quantity);
                projected.insert(to, to_now + daily_quantity);
                Ok(format!(
                    "moving {daily_quantity:.2}/day from {from_edge_id} to {to_edge_id}"
                ))
            }
            AgentAction::SetSafetyStock { node_id, days } => {
                if agent.kind == AgentKind::Logistics {
                    return Err("logistics agents cannot change safety stock".into());
                }
                if !owns(node_id) {
                    return Err(format!("agent does not control {node_id}"));
                }
                if !days.is_finite() || !(1.0..=60.0).contains(days) {
                    return Err("days must be within 1..=60".into());
                }
                let i = self.node_index[node_id];
                claim_node(i, "safety", agent, node_owner)?;
                Ok(format!("safety stock of {node_id} set to {days:.1} days"))
            }
            AgentAction::AdjustProductionPlan {
                node_id,
                daily_quantity,
            } => {
                if matches!(agent.kind, AgentKind::Logistics | AgentKind::Retailer) {
                    return Err("only manufacturers and suppliers plan production".into());
                }
                if !owns(node_id) {
                    return Err(format!("agent does not control {node_id}"));
                }
                let i = self.node_index[node_id];
                let spec = &self.world.nodes[i];
                if spec.output_commodity.is_none() {
                    return Err(format!("{node_id} does not produce anything"));
                }
                if let Some(q) = daily_quantity {
                    finite_nonneg(*q, "dailyQuantity")?;
                    if *q > spec.max_daily_capacity + EPS {
                        return Err(format!(
                            "dailyQuantity exceeds max capacity {:.2}",
                            spec.max_daily_capacity
                        ));
                    }
                }
                claim_node(i, "plan", agent, node_owner)?;
                Ok(match daily_quantity {
                    Some(q) => format!("production plan of {node_id} fixed at {q:.2}/day"),
                    None => format!("production plan of {node_id} back to automatic"),
                })
            }
        }
    }
}

fn claim_node(
    i: usize,
    what: &'static str,
    agent: &AgentSpec,
    owner: &mut BTreeMap<(usize, &'static str), String>,
) -> Result<(), String> {
    if let Some(other) = owner.get(&(i, what)) {
        Err(format!("{other} already changed this setting this round"))
    } else {
        owner.insert((i, what), agent.id.clone());
        Ok(())
    }
}

fn action_entities(a: &AgentAction) -> Vec<String> {
    match a {
        AgentAction::AdjustOrder { edge_id, .. } => vec![edge_id.clone()],
        AgentAction::SwitchSupplier {
            from_edge_id,
            to_edge_id,
            ..
        } => vec![from_edge_id.clone(), to_edge_id.clone()],
        AgentAction::SetSafetyStock { node_id, .. }
        | AgentAction::AdjustProductionPlan { node_id, .. } => {
            vec![node_id.clone()]
        }
        AgentAction::Hold => vec![],
    }
}

/// Run a simulation to its horizon without agents. Returns all frames including tick 0.
pub fn run_without_agents(
    world: Arc<World>,
    config: SimConfig,
    events: Vec<WorldEvent>,
) -> Result<(Vec<Frame>, Vec<SimulationRecord>), SimError> {
    let mut sim = Simulation::new(world, config, events)?;
    let mut frames = vec![sim.frame()];
    while !sim.is_finished() {
        frames.push(sim.step()?);
    }
    Ok((frames, sim.records().to_vec()))
}

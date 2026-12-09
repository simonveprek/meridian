//! Deterministic rule-based adaptive policy.
//!
//! Used as the `adaptive_rules` scenario (to isolate the value of the LLM from adaptation as
//! such) and as the fallback whenever an LLM call fails.

use std::collections::BTreeMap;

use cascade_engine::model::AgentKind;
use cascade_engine::observe::{AgentObservation, ObservedEdge, ObservedNode};
use cascade_engine::{AgentAction, DecisionPolicy, NodeStatus, ProposedDecision};

const MAX_SWITCHES_PER_NODE: usize = 4;
const MIN_MOVE_SHARE: f64 = 0.02;

/// Volume an inbound edge is expected to fail to deliver relative to its plan.
fn deficit(e: &ObservedEdge) -> f64 {
    let capacity_gap = (e.target_flow - e.effective_capacity).max(0.0);
    let fill_gap = match e.fill_ratio {
        Some(f) if f < 0.85 && e.ordered > 0.0 => e.target_flow * (1.0 - f),
        _ => 0.0,
    };
    capacity_gap.max(fill_gap)
}

fn impaired(e: &ObservedEdge) -> bool {
    e.target_flow > 0.0
        && (deficit(e) > e.target_flow * MIN_MOVE_SHARE
            || e.supplier_status == NodeStatus::Critical)
}

struct Planner<'a> {
    obs: &'a AgentObservation,
    planned: BTreeMap<String, f64>,
    actions: Vec<AgentAction>,
    notes: Vec<String>,
}

impl<'a> Planner<'a> {
    fn new(obs: &'a AgentObservation) -> Self {
        let planned = obs
            .inbound
            .iter()
            .chain(&obs.alternatives)
            .map(|e| (e.id.clone(), e.target_flow))
            .collect();
        Self {
            obs,
            planned,
            actions: Vec::new(),
            notes: Vec::new(),
        }
    }

    fn edges_for<'b>(&'b self, node: &ObservedNode, commodity: &str) -> Vec<&'a ObservedEdge> {
        self.obs
            .inbound
            .iter()
            .chain(&self.obs.alternatives)
            .filter(|e| e.buyer_id == node.id && e.commodity == commodity)
            .collect()
    }

    fn planned(&self, e: &ObservedEdge) -> f64 {
        self.planned.get(&e.id).copied().unwrap_or(e.target_flow)
    }

    /// Plan a switch. Returns false (and plans nothing) if the rounded quantity is zero.
    fn switch(&mut self, from: &ObservedEdge, to: &ObservedEdge, q: f64) -> bool {
        let q = round(q);
        if q <= 0.0 {
            return false;
        }
        let from_now = self.planned(from);
        let to_now = self.planned(to);
        self.planned.insert(from.id.clone(), from_now - q);
        self.planned.insert(to.id.clone(), to_now + q);
        self.actions.push(AgentAction::SwitchSupplier {
            from_edge_id: from.id.clone(),
            to_edge_id: to.id.clone(),
            daily_quantity: q,
        });
        true
    }

    fn adapt_node(&mut self, node: &ObservedNode) {
        let logistics = self.obs.agent.kind == AgentKind::Logistics;
        let mut switches = 0;
        let mut any_impaired = false;
        for input in &node.inputs {
            let edges = self.edges_for(node, &input.commodity);
            let mut broken: Vec<&ObservedEdge> = edges
                .iter()
                .copied()
                .filter(|e| e.enabled && impaired(e))
                .collect();
            broken.sort_by(|a, b| {
                deficit(b)
                    .total_cmp(&deficit(a))
                    .then_with(|| a.id.cmp(&b.id))
            });
            if !broken.is_empty() {
                any_impaired = true;
            }
            let urgent = input.coverage_days.is_some_and(|d| d < 5.0);
            for from in broken {
                let mut need = deficit(from).max(if from.supplier_status == NodeStatus::Critical {
                    self.planned(from) * 0.5
                } else {
                    0.0
                });
                need = need.min(self.planned(from));
                let mut alts: Vec<&ObservedEdge> = edges
                    .iter()
                    .copied()
                    .filter(|a| {
                        a.id != from.id && !a.disrupted && a.supplier_status != NodeStatus::Critical
                    })
                    .filter(|a| {
                        if logistics {
                            a.supplier_id == from.supplier_id
                        } else {
                            a.supplier_id != from.supplier_id
                        }
                    })
                    .collect();
                alts.sort_by(|a, b| {
                    let key = |e: &ObservedEdge| {
                        if urgent {
                            f64::from(e.lead_time_days) + e.unit_transport_cost
                        } else {
                            e.supplier_price
                                + e.unit_transport_cost
                                + f64::from(e.lead_time_days) * 0.002
                        }
                    };
                    key(a).total_cmp(&key(b)).then_with(|| a.id.cmp(&b.id))
                });
                for to in alts {
                    if switches >= MAX_SWITCHES_PER_NODE
                        || need <= from.target_flow * MIN_MOVE_SHARE
                    {
                        break;
                    }
                    let room = (to.base_capacity - self.planned(to)).max(0.0);
                    let spare = if logistics {
                        f64::INFINITY
                    } else {
                        to.supplier_spare_capacity.max(0.05 * to.base_capacity)
                    };
                    let q = need.min(room).min(spare) * 0.98;
                    if q <= from.target_flow * MIN_MOVE_SHARE {
                        continue;
                    }
                    if !self.switch(from, to, q) {
                        continue;
                    }
                    self.notes.push(format!(
                        "{}: move {:.2}/day of {} from {} ({:?}) to {} ({:?}, {} days)",
                        node.id,
                        q,
                        input.commodity,
                        from.supplier_id,
                        from.mode,
                        to.supplier_id,
                        to.mode,
                        to.lead_time_days
                    ));
                    need -= q;
                    switches += 1;
                }
            }
            if !any_impaired && !self.obs.events.iter().any(|e| e.active && e.affects_me) {
                self.revert(node, &input.commodity, &edges, logistics);
            }
        }
        if !logistics {
            let default = node.default_safety_stock_days;
            if any_impaired && node.safety_stock_days < default * 1.5 {
                let days = (default * 1.5).min(21.0);
                self.actions.push(AgentAction::SetSafetyStock {
                    node_id: node.id.clone(),
                    days,
                });
                self.notes
                    .push(format!("{}: raise safety stock to {days:.0} days", node.id));
            } else if !any_impaired
                && node.safety_stock_days > default + 0.5
                && !self.obs.events.iter().any(|e| e.active && e.affects_me)
            {
                self.actions.push(AgentAction::SetSafetyStock {
                    node_id: node.id.clone(),
                    days: default,
                });
                self.notes.push(format!(
                    "{}: disruption over, safety stock back to {default:.0} days",
                    node.id
                ));
            }
        }
    }

    /// After a disruption, move volume back from substitute relations to the original ones.
    fn revert(
        &mut self,
        node: &ObservedNode,
        commodity: &str,
        edges: &[&ObservedEdge],
        logistics: bool,
    ) {
        let donors: Vec<&ObservedEdge> = edges
            .iter()
            .copied()
            .filter(|e| e.enabled && self.planned(e) > e.baseline_flow * 1.05 + 1e-6)
            .collect();
        let recipients: Vec<&ObservedEdge> = edges
            .iter()
            .copied()
            .filter(|e| e.enabled && !e.disrupted && e.supplier_status == NodeStatus::Ok)
            .filter(|e| self.planned(e) < e.baseline_flow * 0.95)
            .collect();
        for to in recipients {
            for from in &donors {
                if logistics && from.supplier_id != to.supplier_id {
                    continue;
                }
                let surplus = self.planned(from) - from.baseline_flow;
                let gap = to.baseline_flow - self.planned(to);
                let q = surplus.min(gap);
                if q > to.baseline_flow * MIN_MOVE_SHARE && self.switch(from, to, q) {
                    self.notes.push(format!(
                        "{}: return {:.2}/day of {commodity} to {}",
                        node.id, q, to.supplier_id
                    ));
                }
            }
        }
    }
}

fn round(x: f64) -> f64 {
    (x * 1000.0).floor() / 1000.0
}

/// Decide with the rule-based policy.
pub fn decide(obs: &AgentObservation) -> ProposedDecision {
    let mut p = Planner::new(obs);
    for node in &obs.nodes {
        p.adapt_node(node);
    }
    let rationale = if p.notes.is_empty() {
        "No supply impairment detected; holding.".to_string()
    } else {
        p.notes.join("; ")
    };
    let actions = if p.actions.is_empty() {
        vec![AgentAction::Hold]
    } else {
        p.actions
    };
    ProposedDecision {
        agent_id: obs.agent.id.clone(),
        policy: DecisionPolicy::RuleBased,
        actions,
        rationale,
        model: None,
        fallback_reason: None,
        latency_ms: None,
        tool_calls: 0,
    }
}

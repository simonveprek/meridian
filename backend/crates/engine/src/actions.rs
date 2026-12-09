//! Typed agent actions and decision records.
//!
//! Agents never write state. They propose actions, the engine validates each one against the
//! current state and either schedules it for the next tick or rejects it with a reason.

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::model::Id;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum AgentAction {
    /// Set the planned daily volume ordered over one inbound edge.
    #[serde(rename_all = "camelCase")]
    AdjustOrder {
        edge_id: Id,
        daily_quantity: f64,
    },
    /// Move planned daily volume from one inbound edge to another for the same commodity.
    /// The target may be a disabled candidate relation; it gets enabled.
    #[serde(rename_all = "camelCase")]
    SwitchSupplier {
        from_edge_id: Id,
        to_edge_id: Id,
        daily_quantity: f64,
    },
    /// Change the safety stock target (days of input cover) of a controlled node.
    #[serde(rename_all = "camelCase")]
    SetSafetyStock {
        node_id: Id,
        days: f64,
    },
    /// Fix the daily production plan of a controlled producer; `null` returns to automatic planning.
    #[serde(rename_all = "camelCase")]
    AdjustProductionPlan {
        node_id: Id,
        daily_quantity: Option<f64>,
    },
    Hold,
}

impl AgentAction {
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::AdjustOrder { .. } => "adjust_order",
            Self::SwitchSupplier { .. } => "switch_supplier",
            Self::SetSafetyStock { .. } => "set_safety_stock",
            Self::AdjustProductionPlan { .. } => "adjust_production_plan",
            Self::Hold => "hold",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum DecisionPolicy {
    Llm,
    RuleBased,
    /// LLM was requested but failed; the rule-based policy decided instead.
    FallbackRuleBased,
    /// Actions re-applied from a stored run without calling any model.
    Replay,
}

/// A decision as proposed by an agent policy, before engine validation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProposedDecision {
    pub agent_id: Id,
    pub policy: DecisionPolicy,
    pub actions: Vec<AgentAction>,
    pub rationale: String,
    pub model: Option<String>,
    pub fallback_reason: Option<String>,
    pub latency_ms: Option<u64>,
    /// Number of read-only tool calls the agent made before deciding.
    #[serde(default)]
    pub tool_calls: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ActionOutcome {
    pub action: AgentAction,
    pub accepted: bool,
    pub reason: Option<String>,
    /// Record id of the `action_applied` / `action_rejected` entry.
    pub record_id: Id,
}

/// A validated decision as stored in the run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AgentDecision {
    pub agent_id: Id,
    pub observed_tick: u32,
    pub effective_tick: u32,
    pub policy: DecisionPolicy,
    pub rationale: String,
    pub outcomes: Vec<ActionOutcome>,
    pub model: Option<String>,
    pub fallback_reason: Option<String>,
    pub latency_ms: Option<u64>,
    pub tool_calls: u32,
    pub record_id: Id,
}

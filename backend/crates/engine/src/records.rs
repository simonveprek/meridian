//! Append-only simulation event log with causal links.

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::model::Id;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum RecordKind {
    EventStarted,
    EventEnded,
    AgentProposed,
    ActionApplied,
    ActionRejected,
    /// Agent fell back to the rule-based policy (LLM error, timeout, invalid output).
    AgentFallback,
    ProductionChanged,
    ShortageDetected,
    Recovered,
    ShipmentDelayed,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Severity {
    Info,
    Warning,
    Critical,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SimulationRecord {
    /// `r{sequence}`; referenced by `causeIds` of later records.
    pub id: Id,
    pub sequence: u64,
    pub tick: u32,
    pub kind: RecordKind,
    pub severity: Severity,
    /// Human-readable one-line summary (numbers come from the engine).
    pub message: String,
    pub entity_ids: Vec<Id>,
    /// Ids of records or world events that caused this record.
    pub cause_ids: Vec<Id>,
    #[schema(value_type = Object)]
    #[ts(type = "Record<string, unknown>")]
    pub payload: serde_json::Value,
}

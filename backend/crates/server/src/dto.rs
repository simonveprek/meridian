//! Request and response types of the HTTP API (exported to `OpenAPI` and TypeScript).

use std::collections::BTreeMap;

use cascade_agents::orchestrator::{AgentPolicyKind, OrchestratorConfig};
use cascade_engine::metrics::{EdgeFrame, NodeFrame, RunSummary};
use cascade_engine::model::{SectorNode, TradeEdge};
use cascade_engine::{AgentDecision, SimConfig, SimulationRecord, WorldEvent};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use utoipa::{IntoParams, ToSchema};

pub const DEFAULT_WORLD: &str = cascade_engine::world::WORLD_ID;

fn default_world() -> String {
    DEFAULT_WORLD.to_string()
}
const fn default_horizon() -> u32 {
    90
}
const fn default_seed() -> u64 {
    42
}
const fn default_true() -> bool {
    true
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ScenarioKind {
    /// No shock, standard rule-based ordering.
    Baseline,
    /// Shock, no extraordinary adaptation.
    Disrupted,
    /// Shock with deterministic rule-based adaptive agents.
    AdaptiveRules,
    /// Shock with LLM agents (falls back to rules per decision if the LLM fails).
    AdaptiveLlm,
}

impl ScenarioKind {
    pub const ALL: [Self; 4] = [
        Self::Baseline,
        Self::Disrupted,
        Self::AdaptiveRules,
        Self::AdaptiveLlm,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Baseline => "baseline",
            Self::Disrupted => "disrupted",
            Self::AdaptiveRules => "adaptive_rules",
            Self::AdaptiveLlm => "adaptive_llm",
        }
    }

    pub const fn agent_policy(self) -> AgentPolicyKind {
        match self {
            Self::Baseline | Self::Disrupted => AgentPolicyKind::None,
            Self::AdaptiveRules => AgentPolicyKind::RuleBased,
            Self::AdaptiveLlm => AgentPolicyKind::Llm,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum RunStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl RunStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "queued" => Self::Queued,
            "running" => Self::Running,
            "completed" => Self::Completed,
            "cancelled" => Self::Cancelled,
            _ => Self::Failed,
        }
    }

    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunRequest {
    #[serde(default = "default_world")]
    pub world_id: String,
    pub scenario: ScenarioKind,
    #[serde(default = "default_horizon")]
    pub horizon_days: u32,
    #[serde(default = "default_seed")]
    pub seed: u64,
    /// Custom events (e.g. from `/api/events/interpret`). Ignored for `baseline`.
    #[serde(default)]
    pub events: Vec<WorldEvent>,
    /// Add the events of a preset scenario (see `/api/scenarios`).
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub decision_interval_days: Option<u32>,
    /// Override engine coefficients (all fields optional).
    #[serde(default)]
    pub config: Option<SimConfig>,
    #[serde(default)]
    pub orchestration: Option<OrchestratorConfig>,
    /// Re-run another run's stored agent actions without calling any model.
    #[serde(default)]
    pub replay_of_run_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunCreated {
    pub run_id: String,
    pub status: RunStatus,
    pub stream_url: String,
    pub replay_url: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunInfo {
    pub id: String,
    pub comparison_id: Option<String>,
    pub world_id: String,
    pub scenario: ScenarioKind,
    pub agent_policy: AgentPolicyKind,
    pub label: Option<String>,
    pub status: RunStatus,
    pub seed: u64,
    pub horizon_days: u32,
    pub engine_version: String,
    pub dataset_version: String,
    pub replay_of: Option<String>,
    pub progress_tick: u32,
    pub events: Vec<WorldEvent>,
    pub summary: Option<RunSummary>,
    /// SHA-256 of all frames; equal digests mean bit-identical runs.
    pub digest: Option<String>,
    pub error: Option<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ComparisonRequest {
    #[serde(default = "default_world")]
    pub world_id: String,
    #[serde(default = "default_horizon")]
    pub horizon_days: u32,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default)]
    pub events: Vec<WorldEvent>,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub decision_interval_days: Option<u32>,
    /// Include the `adaptive_llm` scenario (default true).
    #[serde(default = "default_true")]
    pub include_llm: bool,
    #[serde(default)]
    pub config: Option<SimConfig>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ComparisonCreated {
    pub comparison_id: String,
    /// Scenario -> run id.
    pub runs: BTreeMap<String, String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ComparisonInfo {
    pub id: String,
    pub world_id: String,
    pub created_at: String,
    pub runs: Vec<RunInfo>,
    /// Aligned indicator series per scenario (one entry per tick).
    #[schema(value_type = Object)]
    #[ts(type = "Record<string, Array<Record<string, unknown>>>")]
    pub series: Value,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum FrameDetail {
    /// Compact frames for animation: core node and edge fields only.
    #[default]
    Lite,
    Full,
}

#[derive(Debug, Clone, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query)]
pub struct ReplayQuery {
    #[serde(default)]
    pub detail: FrameDetail,
    /// Include the static world graph in the response.
    #[serde(default)]
    pub include_world: bool,
}

#[derive(Debug, Clone, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query)]
pub struct SnapshotQuery {
    pub tick: u32,
    #[serde(default = "full_detail")]
    pub detail: FrameDetail,
}

const fn full_detail() -> FrameDetail {
    FrameDetail::Full
}

#[derive(Debug, Clone, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query)]
pub struct RecordsQuery {
    /// Filter by record kind (e.g. `shortage_detected`).
    pub kind: Option<String>,
    /// Records touching this node / edge id.
    pub entity_id: Option<String>,
    pub from_tick: Option<u32>,
    pub to_tick: Option<u32>,
    /// Minimum severity: info | warning | critical.
    pub min_severity: Option<String>,
}

#[derive(Debug, Clone, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query)]
pub struct ExploreQuery {
    /// Node id such as `DEU:automotive`.
    pub entity_id: String,
    /// Defaults to the last tick.
    pub tick: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query)]
pub struct ListRunsQuery {
    pub limit: Option<u32>,
    pub comparison_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ReplayResponse {
    pub run: RunInfo,
    #[schema(value_type = Option<Object>)]
    #[ts(type = "import('./World').World | null")]
    pub world: Option<Value>,
    /// Frames in tick order (tick 0 = initial state). Shape depends on `detail`.
    #[schema(value_type = Vec<Object>)]
    #[ts(type = "Array<import('./Frame').Frame>")]
    pub frames: Vec<Value>,
    pub records: Vec<SimulationRecord>,
    pub decisions: Vec<AgentDecision>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MetricsResponse {
    pub run_id: String,
    pub summary: Option<RunSummary>,
    /// One entry per tick: `{ tick, date, ...Indicators }`.
    #[schema(value_type = Vec<Object>)]
    #[ts(type = "Array<Record<string, unknown>>")]
    pub series: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InterpretRequest {
    pub text: String,
    #[serde(default = "default_world")]
    pub world_id: String,
    #[serde(default = "default_horizon")]
    pub horizon_days: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ValidateEventRequest {
    pub event: WorldEvent,
    #[serde(default = "default_world")]
    pub world_id: String,
    #[serde(default = "default_horizon")]
    pub horizon_days: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExplainRequest {
    pub question: String,
    pub tick: Option<u32>,
    pub entity_id: Option<String>,
    /// Answer language, e.g. `cs` or `en` (default `en`).
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EdgeDetail {
    pub edge: TradeEdge,
    pub frame: Option<EdgeFrame>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExploreResponse {
    pub run_id: String,
    pub tick: u32,
    pub node: SectorNode,
    pub frame: Option<NodeFrame>,
    /// Inbound relations (suppliers), largest planned flow first.
    pub upstream: Vec<EdgeDetail>,
    /// Outbound relations (customers), largest planned flow first.
    pub downstream: Vec<EdgeDetail>,
    /// Records about this node up to `tick` plus their causal ancestors.
    pub causal_chain: Vec<SimulationRecord>,
    pub decisions: Vec<AgentDecision>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VerifyResponse {
    pub run_id: String,
    pub original_digest: Option<String>,
    pub replay_digest: String,
    pub identical: bool,
    pub ticks: u32,
    pub llm_calls: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HealthResponse {
    pub status: String,
    pub engine_version: String,
    pub dataset_version: String,
    pub llm_configured: bool,
    pub model: String,
    pub agent_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WorldSummary {
    pub id: String,
    pub name: String,
    pub version: String,
    pub synthetic: bool,
    pub description: String,
    pub countries: usize,
    pub nodes: usize,
    pub edges: usize,
    pub agents: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ErrorBody {
    pub error: String,
    pub details: Vec<String>,
}

/// Messages sent over `/api/runs/{id}/stream` (SSE `event:` names in brackets).
#[allow(clippy::large_enum_variant)] // short-lived broadcast messages, wrapped in Arc
#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum StreamMessage {
    /// [status] run status change.
    Status {
        status: RunStatus,
        progress_tick: u32,
    },
    /// [frame] lite frame for one tick.
    Frame {
        #[schema(value_type = Object)]
        #[ts(type = "import('./Frame').Frame")]
        frame: Value,
    },
    /// [records] records created during a tick.
    Records { records: Vec<SimulationRecord> },
    /// [decisions] validated agent decisions of a round.
    Decisions { decisions: Vec<AgentDecision> },
    /// [done] final state.
    Done {
        status: RunStatus,
        summary: Option<RunSummary>,
        digest: Option<String>,
        error: Option<String>,
    },
}

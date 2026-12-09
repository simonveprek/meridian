//! Run orchestrator: drives the engine tick by tick and collects agent decisions.
//!
//! All agents due in a round observe the same snapshot. LLM calls run in parallel (bounded),
//! results are applied in stable agent-id order. Any LLM failure falls back to the rule-based
//! policy and is logged. Replays re-apply stored actions without calling any model.

use std::collections::BTreeMap;
use std::sync::Arc;

use cascade_engine::metrics::{RunSummary, frames_digest, summarize};
use cascade_engine::{
    AgentAction, AgentDecision, DecisionPolicy, Frame, ProposedDecision, SimConfig, SimError,
    Simulation, SimulationRecord, World, WorldEvent,
};
use futures::StreamExt;
use futures::stream::FuturesUnordered;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;
use utoipa::ToSchema;

use crate::openai::OpenAiClient;
use crate::{llm_agent, rules};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AgentPolicyKind {
    /// No adaptive agents (baseline and disrupted scenarios).
    None,
    RuleBased,
    Llm,
}

/// How agents decide in this run.
#[derive(Debug, Clone)]
pub enum Decider {
    None,
    RuleBased,
    Llm(Arc<OpenAiClient>),
    /// Stored proposals keyed by observed tick.
    Replay(BTreeMap<u32, Vec<ProposedDecision>>),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct OrchestratorConfig {
    pub decision_interval_days: u32,
    /// Minimum days between event-driven (out-of-schedule) decisions of one agent.
    pub cooldown_days: u32,
    /// Allow out-of-schedule decisions when an agent's nodes are in trouble.
    pub event_driven: bool,
}

impl Default for OrchestratorConfig {
    fn default() -> Self {
        Self {
            decision_interval_days: 7,
            cooldown_days: 4,
            event_driven: true,
        }
    }
}

/// Receives progress while a run executes (e.g. to stream frames over SSE).
pub trait RunSink: Send {
    fn on_frame(&mut self, frame: &Frame, new_records: &[SimulationRecord]);
    fn on_decisions(&mut self, decisions: &[AgentDecision]);
}

/// A sink that ignores progress.
#[derive(Debug, Default)]
pub struct NullSink;

impl RunSink for NullSink {
    fn on_frame(&mut self, _: &Frame, _: &[SimulationRecord]) {}
    fn on_decisions(&mut self, _: &[AgentDecision]) {}
}

#[derive(Debug, Clone)]
pub struct RunOutput {
    pub frames: Vec<Frame>,
    pub records: Vec<SimulationRecord>,
    pub decisions: Vec<AgentDecision>,
    /// Proposals exactly as submitted to the engine (source for replays).
    pub proposals: Vec<(u32, ProposedDecision)>,
    pub summary: RunSummary,
    pub digest: String,
    pub cancelled: bool,
}

async fn collect(decider: &Decider, sim: &Simulation, due: &[String]) -> Vec<ProposedDecision> {
    let observe = |id: &String| sim.observe(id).ok();
    match decider {
        Decider::None | Decider::Replay(_) => Vec::new(),
        Decider::RuleBased => due
            .iter()
            .filter_map(observe)
            .map(|o| rules::decide(&o))
            .collect(),
        Decider::Llm(client) => {
            let sem = Arc::new(Semaphore::new(client.config.max_concurrency.max(1)));
            let mut tasks = FuturesUnordered::new();
            for obs in due.iter().filter_map(observe) {
                let client = client.clone();
                let sem = sem.clone();
                tasks.push(async move {
                    let _permit = sem.acquire().await;
                    let started = std::time::Instant::now();
                    match llm_agent::decide(&client, &obs).await {
                        Ok(d) => d,
                        Err(e) => {
                            tracing::warn!(agent = %obs.agent.id, error = %e, "LLM agent failed, using rule-based fallback");
                            let mut d = rules::decide(&obs);
                            d.policy = DecisionPolicy::FallbackRuleBased;
                            d.fallback_reason = Some(e.to_string());
                            d.model = Some(client.config.agent_model.clone());
                            d.latency_ms = Some(started.elapsed().as_millis() as u64);
                            d
                        }
                    }
                });
            }
            let mut out = Vec::new();
            while let Some(d) = tasks.next().await {
                out.push(d);
            }
            out.sort_by(|a, b| a.agent_id.cmp(&b.agent_id));
            out
        }
    }
}

/// Execute a run to its horizon (or until cancelled).
pub async fn run(
    world: Arc<World>,
    config: SimConfig,
    events: Vec<WorldEvent>,
    decider: Decider,
    orchestration: OrchestratorConfig,
    sink: &mut dyn RunSink,
    cancel: CancellationToken,
) -> Result<RunOutput, SimError> {
    let mut sim = Simulation::new(world.clone(), config, events)?;
    let mut frames = vec![sim.frame()];
    sink.on_frame(&frames[0], &[]);
    let mut decisions: Vec<AgentDecision> = Vec::new();
    let mut proposals: Vec<(u32, ProposedDecision)> = Vec::new();
    let interval = orchestration.decision_interval_days.max(1);
    let mut last_decision: BTreeMap<String, u32> = BTreeMap::new();
    let mut seen_records = 0usize;
    let mut cancelled = false;

    while !sim.is_finished() {
        if cancel.is_cancelled() {
            cancelled = true;
            break;
        }
        let frame = sim.step()?;
        let t = frame.tick;
        let new_records = &sim.records()[seen_records..];
        sink.on_frame(&frame, new_records);
        seen_records = sim.records().len();
        frames.push(frame);
        if sim.is_finished() {
            break;
        }

        let round: Vec<ProposedDecision> = match &decider {
            Decider::None => Vec::new(),
            Decider::Replay(stored) => stored.get(&t).cloned().unwrap_or_default(),
            _ => {
                let due: Vec<String> = world
                    .agents
                    .iter()
                    .filter(|a| {
                        let last = last_decision.get(&a.id).copied();
                        let scheduled = t % interval == 0;
                        let urgent = orchestration.event_driven
                            && sim.agent_in_trouble(a)
                            && last.is_none_or(|l| t >= l + orchestration.cooldown_days);
                        scheduled || urgent
                    })
                    .map(|a| a.id.clone())
                    .collect();
                if due.is_empty() {
                    Vec::new()
                } else {
                    tokio::select! {
                        () = cancel.cancelled() => { cancelled = true; break; }
                        r = collect(&decider, &sim, &due) => r,
                    }
                }
            }
        };
        if round.is_empty() {
            continue;
        }
        for p in &round {
            last_decision.insert(p.agent_id.clone(), t);
            proposals.push((t, p.clone()));
        }
        let batch = sim.submit_decisions(round);
        sink.on_decisions(&batch);
        decisions.extend(batch);
    }

    let summary = summarize(&frames, 0.98);
    let digest = frames_digest(&frames);
    Ok(RunOutput {
        frames,
        records: sim.records().to_vec(),
        decisions,
        proposals,
        summary,
        digest,
        cancelled,
    })
}

/// Group stored proposals for a replay.
pub fn replay_plan(
    proposals: impl IntoIterator<Item = (u32, ProposedDecision)>,
) -> BTreeMap<u32, Vec<ProposedDecision>> {
    let mut map: BTreeMap<u32, Vec<ProposedDecision>> = BTreeMap::new();
    for (t, p) in proposals {
        map.entry(t).or_default().push(p);
    }
    map
}

/// True when a decision did something other than hold.
pub fn is_active(d: &AgentDecision) -> bool {
    d.outcomes
        .iter()
        .any(|o| o.accepted && !matches!(o.action, AgentAction::Hold))
}

//! Creates runs from API requests and executes them in background workers.

use std::collections::BTreeSet;
use std::sync::Arc;

use cascade_agents::orchestrator::{
    self, AgentPolicyKind, Decider, OrchestratorConfig, RunSink, replay_plan,
};
use cascade_engine::events::validate_event;
use cascade_engine::{
    AgentDecision, Frame, SimConfig, SimulationRecord, World, WorldEvent, scenarios,
};
use serde_json::Value;
use tokio::sync::{broadcast, mpsc};
use tokio_util::sync::CancellationToken;

use crate::db;
use crate::dto::{FrameDetail, RunCreated, RunRequest, RunStatus, ScenarioKind, StreamMessage};
use crate::error::{ApiError, ApiResult};
use crate::state::{RunHandle, SharedState};
use crate::util::{frame_view, round_floats};

/// Everything needed to execute a run, resolved from a request.
#[derive(Debug, Clone)]
pub struct Prepared {
    pub world: Arc<World>,
    pub request: RunRequest,
    pub events: Vec<WorldEvent>,
    pub config: SimConfig,
    pub orchestration: OrchestratorConfig,
    pub warnings: Vec<String>,
}

/// Resolve presets, validate events and build engine/orchestrator configuration.
pub fn prepare(state: &SharedState, mut req: RunRequest) -> ApiResult<Prepared> {
    let world = state.world(&req.world_id)?;
    if !(1..=365).contains(&req.horizon_days) {
        return Err(ApiError::bad("horizonDays must be within 1..=365"));
    }
    let mut warnings = Vec::new();
    let mut events: Vec<WorldEvent> = Vec::new();
    if req.scenario != ScenarioKind::Baseline {
        if let Some(pid) = &req.preset_id {
            let preset = scenarios::preset(pid)
                .ok_or_else(|| ApiError::bad(format!("unknown preset '{pid}'")))?;
            events.extend(preset.events);
        }
        events.extend(req.events.iter().cloned());
        if events.is_empty() {
            warnings.push("no events given: this run is equivalent to the baseline".into());
        }
    }
    let mut ids = BTreeSet::new();
    let mut details = Vec::new();
    for e in &events {
        if !ids.insert(e.id.clone()) {
            details.push(format!("duplicate event id '{}'", e.id));
        }
        let v = validate_event(&world, e, req.horizon_days);
        details.extend(v.errors.iter().map(|err| format!("{}: {err}", e.id)));
        warnings.extend(v.warnings.iter().map(|w| format!("{}: {w}", e.id)));
    }
    if !details.is_empty() {
        return Err(ApiError::BadRequest {
            message: "invalid events".into(),
            details,
        });
    }
    let mut config = req.config.clone().unwrap_or_default();
    config.horizon_days = req.horizon_days;
    config.seed = req.seed;
    let mut orchestration = req.orchestration.unwrap_or_default();
    if let Some(d) = req.decision_interval_days {
        orchestration.decision_interval_days = d.clamp(1, 90);
    }
    if req.scenario == ScenarioKind::AdaptiveLlm
        && !state.llm.is_configured()
        && req.replay_of_run_id.is_none()
    {
        warnings.push("OPENAI_API_KEY is not set: every LLM decision falls back to the rule-based policy (logged)".into());
    }
    // Store the fully resolved request so replays are exact.
    req.events.clone_from(&events);
    req.preset_id = None;
    req.config = Some(config.clone());
    req.orchestration = Some(orchestration);
    Ok(Prepared {
        world,
        request: req,
        events,
        config,
        orchestration,
        warnings,
    })
}

/// Create and start a run.
pub async fn create_run(
    state: &SharedState,
    req: RunRequest,
    comparison_id: Option<&str>,
) -> ApiResult<RunCreated> {
    let (prepared, decider, replay_of) = if let Some(src) = req.replay_of_run_id.clone() {
        let original = db::get_run(&state.db, &src)
            .await?
            .ok_or_else(|| ApiError::NotFound(format!("run '{src}' not found")))?;
        if original.status != RunStatus::Completed {
            return Err(ApiError::Conflict(format!(
                "run '{src}' is {:?}; only completed runs can be replayed",
                original.status
            )));
        }
        let stored = db::get_run_request(&state.db, &src)
            .await?
            .ok_or_else(|| ApiError::NotFound(src.clone()))?;
        let mut original_req: RunRequest = serde_json::from_value(stored)?;
        original_req.replay_of_run_id = Some(src.clone());
        original_req.label = req
            .label
            .clone()
            .or_else(|| Some(format!("replay of {src}")));
        let proposals = db::get_proposals(&state.db, &src).await?;
        let prepared = prepare(state, original_req)?;
        (prepared, Decider::Replay(replay_plan(proposals)), Some(src))
    } else {
        let prepared = prepare(state, req)?;
        let decider = match prepared.request.scenario.agent_policy() {
            AgentPolicyKind::None => Decider::None,
            AgentPolicyKind::RuleBased => Decider::RuleBased,
            AgentPolicyKind::Llm => Decider::Llm(state.llm.clone()),
        };
        (prepared, decider, None)
    };

    let id = uuid::Uuid::now_v7().to_string();
    let request_json = serde_json::to_value(&prepared.request)?;
    db::insert_run(
        &state.db,
        &db::NewRun {
            id: &id,
            comparison_id,
            world_id: &prepared.world.id,
            scenario: prepared.request.scenario,
            agent_policy: prepared.request.scenario.agent_policy(),
            label: prepared.request.label.as_deref(),
            request: &request_json,
            events: &prepared.events,
            seed: prepared.config.seed,
            horizon_days: prepared.config.horizon_days,
            dataset_version: &prepared.world.version,
            replay_of: replay_of.as_deref(),
        },
    )
    .await?;
    let warnings = prepared.warnings.clone();
    spawn(state.clone(), id.clone(), prepared, decider);
    Ok(RunCreated {
        stream_url: format!("/api/runs/{id}/stream"),
        replay_url: format!("/api/runs/{id}/replay"),
        run_id: id,
        status: RunStatus::Queued,
        warnings,
    })
}

enum Persist {
    Tick(Box<Frame>, Vec<SimulationRecord>),
    Decisions(Vec<AgentDecision>),
}

struct ChannelSink(mpsc::UnboundedSender<Persist>);

impl RunSink for ChannelSink {
    fn on_frame(&mut self, frame: &Frame, new_records: &[SimulationRecord]) {
        let _ = self
            .0
            .send(Persist::Tick(Box::new(frame.clone()), new_records.to_vec()));
    }

    fn on_decisions(&mut self, decisions: &[AgentDecision]) {
        let _ = self.0.send(Persist::Decisions(decisions.to_vec()));
    }
}

fn send(tx: &broadcast::Sender<Arc<StreamMessage>>, msg: StreamMessage) {
    // No subscribers is fine.
    let _ = tx.send(Arc::new(msg));
}

/// Persist progress, then broadcast it (so SSE readers that load from the DB never miss data).
async fn writer(
    state: SharedState,
    run_id: String,
    mut rx: mpsc::UnboundedReceiver<Persist>,
    tx: broadcast::Sender<Arc<StreamMessage>>,
) -> anyhow::Result<()> {
    let mut decision_seq = 0i64;
    while let Some(msg) = rx.recv().await {
        match msg {
            Persist::Tick(frame, records) => {
                db::save_tick(&state.db, &run_id, &frame, &records).await?;
                let mut v = serde_json::to_value(&frame)?;
                round_floats(&mut v, db::FRAME_DECIMALS);
                let progress_tick = frame.tick;
                send(
                    &tx,
                    StreamMessage::Frame {
                        frame: frame_view(v, FrameDetail::Lite),
                    },
                );
                if !records.is_empty() {
                    send(&tx, StreamMessage::Records { records });
                }
                if progress_tick % 10 == 0 {
                    send(
                        &tx,
                        StreamMessage::Status {
                            status: RunStatus::Running,
                            progress_tick,
                        },
                    );
                }
            }
            Persist::Decisions(decisions) => {
                db::save_decisions(&state.db, &run_id, decision_seq, &decisions, &[], &[], 0)
                    .await?;
                decision_seq += decisions.len() as i64;
                send(&tx, StreamMessage::Decisions { decisions });
            }
        }
    }
    Ok(())
}

fn spawn(state: SharedState, run_id: String, prepared: Prepared, decider: Decider) {
    let (tx, _) = broadcast::channel(4096);
    let cancel = CancellationToken::new();
    state.register(
        &run_id,
        RunHandle {
            cancel: cancel.clone(),
            tx: tx.clone(),
        },
    );
    tokio::spawn(async move {
        let permit = state.run_slots.clone().acquire_owned().await;
        if let Err(e) = db::mark_running(&state.db, &run_id).await {
            tracing::error!(run = %run_id, error = %e, "cannot mark run as running");
        }
        send(
            &tx,
            StreamMessage::Status {
                status: RunStatus::Running,
                progress_tick: 0,
            },
        );
        tracing::info!(run = %run_id, scenario = ?prepared.request.scenario, "run started");

        let (ptx, prx) = mpsc::unbounded_channel();
        let writer_task = tokio::spawn(writer(state.clone(), run_id.clone(), prx, tx.clone()));
        let mut sink = ChannelSink(ptx);
        let result = orchestrator::run(
            prepared.world.clone(),
            prepared.config.clone(),
            prepared.events.clone(),
            decider,
            prepared.orchestration,
            &mut sink,
            cancel,
        )
        .await;
        drop(sink);
        let writer_result = writer_task.await;

        let (status, summary, digest, error) = match (result, writer_result) {
            (Ok(out), Ok(Ok(()))) => {
                if let Err(e) =
                    db::save_decisions(&state.db, &run_id, 0, &[], &[], &out.proposals, 0).await
                {
                    tracing::error!(run = %run_id, error = %e, "cannot store proposals");
                }
                let status = if out.cancelled {
                    RunStatus::Cancelled
                } else {
                    RunStatus::Completed
                };
                (status, Some(out.summary), Some(out.digest), None)
            }
            (Err(e), _) => (RunStatus::Failed, None, None, Some(e.to_string())),
            (_, Ok(Err(e))) => (
                RunStatus::Failed,
                None,
                None,
                Some(format!("persistence failed: {e}")),
            ),
            (_, Err(e)) => (
                RunStatus::Failed,
                None,
                None,
                Some(format!("writer crashed: {e}")),
            ),
        };
        if let Err(e) = db::finish_run(
            &state.db,
            &run_id,
            status,
            summary.as_ref(),
            digest.as_deref(),
            error.as_deref(),
        )
        .await
        {
            tracing::error!(run = %run_id, error = %e, "cannot finish run");
        }
        tracing::info!(run = %run_id, ?status, "run finished");
        send(
            &tx,
            StreamMessage::Done {
                status,
                summary,
                digest,
                error,
            },
        );
        state.unregister(&run_id);
        drop(permit);
    });
}

/// Re-execute a completed run from its stored actions and compare digests (no LLM calls).
pub async fn verify(state: &SharedState, run_id: &str) -> ApiResult<(Option<String>, String, u32)> {
    let run = db::get_run(&state.db, run_id)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("run '{run_id}' not found")))?;
    if run.status != RunStatus::Completed {
        return Err(ApiError::Conflict(
            "only completed runs can be verified".into(),
        ));
    }
    let stored: Value = db::get_run_request(&state.db, run_id)
        .await?
        .ok_or_else(|| ApiError::NotFound(run_id.into()))?;
    let req: RunRequest = serde_json::from_value(stored)?;
    let prepared = prepare(state, req)?;
    let proposals = db::get_proposals(&state.db, run_id).await?;
    let decider = if prepared.request.scenario.agent_policy() == AgentPolicyKind::None {
        Decider::None
    } else {
        Decider::Replay(replay_plan(proposals))
    };
    let out = orchestrator::run(
        prepared.world,
        prepared.config,
        prepared.events,
        decider,
        prepared.orchestration,
        &mut orchestrator::NullSink,
        CancellationToken::new(),
    )
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;
    Ok((
        run.digest,
        out.digest,
        out.frames.last().map_or(0, |f| f.tick),
    ))
}

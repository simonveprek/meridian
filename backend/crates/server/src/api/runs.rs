//! Runs: create, inspect, stream, replay, explore, explain, verify.

use std::collections::BTreeSet;
use std::convert::Infallible;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use cascade_agents::analyst::{self, Explanation};
use cascade_engine::{AgentAction, AgentDecision, Severity, SimulationRecord};
use futures::Stream;
use serde_json::{Value, json};
use tokio::sync::broadcast::error::RecvError;

use crate::db;
use crate::dto::{
    EdgeDetail, ErrorBody, ExplainRequest, ExploreQuery, ExploreResponse, FrameDetail,
    ListRunsQuery, MetricsResponse, RecordsQuery, ReplayQuery, ReplayResponse, RunCreated, RunInfo,
    RunRequest, SnapshotQuery, StreamMessage, VerifyResponse,
};
use crate::error::{ApiError, ApiResult};
use crate::runner;
use crate::state::SharedState;
use crate::util::frame_view;

async fn load_run(state: &SharedState, id: &str) -> ApiResult<RunInfo> {
    db::get_run(&state.db, id)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("run '{id}' not found")))
}

/// Create and start a simulation run.
#[utoipa::path(post, path = "/api/runs", tag = "runs", request_body = RunRequest,
    responses((status = 202, body = RunCreated), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody)))]
pub async fn create(
    State(state): State<SharedState>,
    Json(req): Json<RunRequest>,
) -> ApiResult<(StatusCode, Json<RunCreated>)> {
    let created = runner::create_run(&state, req, None).await?;
    Ok((StatusCode::ACCEPTED, Json(created)))
}

/// List recent runs.
#[utoipa::path(get, path = "/api/runs", tag = "runs", params(ListRunsQuery), responses((status = 200, body = Vec<RunInfo>)))]
pub async fn list(
    State(state): State<SharedState>,
    Query(q): Query<ListRunsQuery>,
) -> ApiResult<Json<Vec<RunInfo>>> {
    Ok(Json(
        db::list_runs(
            &state.db,
            q.limit.unwrap_or(50).min(500),
            q.comparison_id.as_deref(),
        )
        .await?,
    ))
}

/// Run status and metadata.
#[utoipa::path(get, path = "/api/runs/{id}", tag = "runs", params(("id" = String, Path)),
    responses((status = 200, body = RunInfo), (status = 404, body = ErrorBody)))]
pub async fn get(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<Json<RunInfo>> {
    Ok(Json(load_run(&state, &id).await?))
}

/// Cancel a queued or running run.
#[utoipa::path(post, path = "/api/runs/{id}/cancel", tag = "runs", params(("id" = String, Path)),
    responses((status = 202, body = RunInfo), (status = 409, body = ErrorBody)))]
pub async fn cancel(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<(StatusCode, Json<RunInfo>)> {
    let run = load_run(&state, &id).await?;
    let handle = state
        .handle(&id)
        .ok_or_else(|| ApiError::Conflict(format!("run is {:?}", run.status)))?;
    handle.cancel.cancel();
    Ok((StatusCode::ACCEPTED, Json(run)))
}

/// Whole run in one response: frames (lite by default), records and decisions.
#[utoipa::path(get, path = "/api/runs/{id}/replay", tag = "runs", params(("id" = String, Path), ReplayQuery),
    responses((status = 200, body = ReplayResponse), (status = 404, body = ErrorBody)))]
pub async fn replay(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<ReplayQuery>,
) -> ApiResult<Json<ReplayResponse>> {
    let run = load_run(&state, &id).await?;
    let frames = db::get_frames(&state.db, &id, 0)
        .await?
        .into_iter()
        .map(|f| frame_view(f, q.detail))
        .collect();
    let world = if q.include_world {
        Some(serde_json::to_value(&*state.world(&run.world_id)?)?)
    } else {
        None
    };
    Ok(Json(ReplayResponse {
        world,
        frames,
        records: db::get_records(&state.db, &id).await?,
        decisions: db::get_decisions(&state.db, &id).await?,
        run,
    }))
}

/// Snapshot (frame) for one tick; full detail by default.
#[utoipa::path(get, path = "/api/runs/{id}/snapshots", tag = "runs", params(("id" = String, Path), SnapshotQuery),
    responses((status = 200, body = Object, description = "Frame"), (status = 404, body = ErrorBody)))]
pub async fn snapshot(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<SnapshotQuery>,
) -> ApiResult<Json<Value>> {
    let frame = db::get_frame(&state.db, &id, q.tick)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("no snapshot for tick {} (yet)", q.tick)))?;
    Ok(Json(frame_view(frame, q.detail)))
}

fn severity_rank(s: &str) -> Option<Severity> {
    match s {
        "info" => Some(Severity::Info),
        "warning" => Some(Severity::Warning),
        "critical" => Some(Severity::Critical),
        _ => None,
    }
}

/// Event log (append-only records with causal links).
#[utoipa::path(get, path = "/api/runs/{id}/events", tag = "runs", params(("id" = String, Path), RecordsQuery),
    responses((status = 200, body = Vec<SimulationRecord>)))]
pub async fn records(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<RecordsQuery>,
) -> ApiResult<Json<Vec<SimulationRecord>>> {
    load_run(&state, &id).await?;
    let min = q.min_severity.as_deref().and_then(severity_rank);
    let all = db::get_records(&state.db, &id).await?;
    let out = all
        .into_iter()
        .filter(|r| {
            q.kind
                .as_deref()
                .is_none_or(|k| serde_json::to_value(r.kind).is_ok_and(|v| v == k))
        })
        .filter(|r| {
            q.entity_id
                .as_deref()
                .is_none_or(|e| r.entity_ids.iter().any(|x| x == e))
        })
        .filter(|r| {
            q.from_tick.is_none_or(|t| r.tick >= t) && q.to_tick.is_none_or(|t| r.tick <= t)
        })
        .filter(|r| min.is_none_or(|m| r.severity >= m))
        .collect();
    Ok(Json(out))
}

/// Validated agent decisions with outcomes.
#[utoipa::path(get, path = "/api/runs/{id}/decisions", tag = "runs", params(("id" = String, Path)),
    responses((status = 200, body = Vec<AgentDecision>)))]
pub async fn decisions(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<AgentDecision>>> {
    load_run(&state, &id).await?;
    Ok(Json(db::get_decisions(&state.db, &id).await?))
}

/// Indicator time series and run summary.
#[utoipa::path(get, path = "/api/runs/{id}/metrics", tag = "runs", params(("id" = String, Path)),
    responses((status = 200, body = MetricsResponse)))]
pub async fn metrics(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<Json<MetricsResponse>> {
    let run = load_run(&state, &id).await?;
    let series = metric_series(&state, &id).await?;
    Ok(Json(MetricsResponse {
        run_id: id,
        summary: run.summary,
        series,
    }))
}

pub async fn metric_series(state: &SharedState, run_id: &str) -> ApiResult<Vec<Value>> {
    let world = state.worlds.values().next().cloned();
    let start = world.map(|w| w.start_date.clone()).unwrap_or_default();
    Ok(db::get_metrics(&state.db, run_id)
        .await?
        .into_iter()
        .map(|(tick, ind)| {
            let mut v = serde_json::to_value(ind).unwrap_or(Value::Null);
            v["tick"] = json!(tick);
            if let Some(d) = cascade_engine::model::add_days(&start, tick) {
                v["date"] = json!(d);
            }
            v
        })
        .collect())
}

fn action_mentions(a: &AgentAction, entity: &str) -> bool {
    match a {
        AgentAction::AdjustOrder { edge_id, .. } => edge_id.contains(entity),
        AgentAction::SwitchSupplier {
            from_edge_id,
            to_edge_id,
            ..
        } => from_edge_id.contains(entity) || to_edge_id.contains(entity),
        AgentAction::SetSafetyStock { node_id, .. }
        | AgentAction::AdjustProductionPlan { node_id, .. } => node_id == entity,
        AgentAction::Hold => false,
    }
}

/// Dependency explorer: a node's suppliers, customers, causal chain and related agent decisions.
#[utoipa::path(get, path = "/api/runs/{id}/explore", tag = "runs", params(("id" = String, Path), ExploreQuery),
    responses((status = 200, body = ExploreResponse), (status = 404, body = ErrorBody)))]
pub async fn explore(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<ExploreQuery>,
) -> ApiResult<Json<ExploreResponse>> {
    let run = load_run(&state, &id).await?;
    let world = state.world(&run.world_id)?;
    let node = world
        .node(&q.entity_id)
        .ok_or_else(|| ApiError::NotFound(format!("node '{}' not found", q.entity_id)))?
        .clone();
    let tick = q.tick.unwrap_or(run.progress_tick).min(run.progress_tick);
    let frame: Option<cascade_engine::Frame> = db::get_frame(&state.db, &id, tick)
        .await?
        .map(serde_json::from_value)
        .transpose()?;
    let node_frame = frame
        .as_ref()
        .and_then(|f| f.nodes.iter().find(|n| n.id == node.id).cloned());
    let edge_frame = |eid: &str| {
        frame
            .as_ref()
            .and_then(|f| f.edges.iter().find(|e| e.id == eid).cloned())
    };
    let mut upstream: Vec<EdgeDetail> = world
        .edges
        .iter()
        .filter(|e| e.buyer_id == node.id)
        .map(|e| EdgeDetail {
            frame: edge_frame(&e.id),
            edge: e.clone(),
        })
        .filter(|d| d.edge.enabled || d.frame.is_some())
        .collect();
    let mut downstream: Vec<EdgeDetail> = world
        .edges
        .iter()
        .filter(|e| e.supplier_id == node.id)
        .map(|e| EdgeDetail {
            frame: edge_frame(&e.id),
            edge: e.clone(),
        })
        .filter(|d| d.edge.enabled || d.frame.is_some())
        .collect();
    let planned = |d: &EdgeDetail| {
        d.frame
            .as_ref()
            .map_or(d.edge.baseline_daily_flow, |f| f.target_flow)
    };
    upstream.sort_by(|a, b| planned(b).total_cmp(&planned(a)));
    downstream.sort_by(|a, b| planned(b).total_cmp(&planned(a)));

    let records = db::get_records(&state.db, &id).await?;
    let own: Vec<String> = records
        .iter()
        .filter(|r| r.tick <= tick && r.entity_ids.iter().any(|e| e == &node.id))
        .map(|r| r.id.clone())
        .collect();
    let mut causal_chain = analyst::causal_ancestors(&records, &own, 60);
    causal_chain.sort_by_key(|r| r.sequence);
    let decisions = db::get_decisions(&state.db, &id)
        .await?
        .into_iter()
        .filter(|d| d.observed_tick <= tick)
        .filter(|d| {
            world
                .agent(&d.agent_id)
                .is_some_and(|a| a.controlled_node_ids.contains(&node.id))
                || d.outcomes
                    .iter()
                    .any(|o| action_mentions(&o.action, &node.id))
        })
        .collect();
    Ok(Json(ExploreResponse {
        run_id: id,
        tick,
        node,
        frame: node_frame,
        upstream,
        downstream,
        causal_chain,
        decisions,
    }))
}

/// AI analyst explanation of computed results (falls back to a causal trace without a model).
#[utoipa::path(post, path = "/api/runs/{id}/explain", tag = "runs", params(("id" = String, Path)), request_body = ExplainRequest,
    responses((status = 200, body = Explanation), (status = 404, body = ErrorBody)))]
pub async fn explain(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Json(req): Json<ExplainRequest>,
) -> ApiResult<Json<Explanation>> {
    load_run(&state, &id).await?;
    let records = db::get_records(&state.db, &id).await?;
    let frames = db::get_typed_frames(&state.db, &id).await?;
    let decisions = db::get_decisions(&state.db, &id).await?;
    let context = analyst::build_context(
        &frames,
        &records,
        &decisions,
        req.tick,
        req.entity_id.as_deref(),
    );
    let fallback = |reason: String| {
        let mut ex =
            analyst::causal_trace_explanation(&records, req.entity_id.as_deref(), req.tick);
        ex.caveats.push(reason);
        ex
    };
    if !state.llm.is_configured() {
        return Ok(Json(fallback(
            "OPENAI_API_KEY is not set; showing the causal trace from the event log.".into(),
        )));
    }
    let known: BTreeSet<String> = records
        .iter()
        .map(|r| r.id.clone())
        .collect::<BTreeSet<_>>();
    let language = req.language.clone().unwrap_or_else(|| "en".into());
    let log_req = json!({ "question": req.question, "tick": req.tick, "entityId": req.entity_id });
    match analyst::explain(&state.llm, &req.question, &language, &context, &known).await {
        Ok(ex) => {
            db::log_llm_call(
                &state.db,
                "explain",
                Some(&id),
                &log_req,
                Some(&serde_json::to_value(&ex)?),
                None,
            )
            .await;
            Ok(Json(ex))
        }
        Err(e) => {
            db::log_llm_call(
                &state.db,
                "explain",
                Some(&id),
                &log_req,
                None,
                Some(&e.to_string()),
            )
            .await;
            Ok(Json(fallback(format!(
                "LLM analyst unavailable ({e}); showing the causal trace instead."
            ))))
        }
    }
}

/// Re-run from stored actions and check the result is bit-identical (no LLM calls).
#[utoipa::path(post, path = "/api/runs/{id}/verify", tag = "runs", params(("id" = String, Path)),
    responses((status = 200, body = VerifyResponse), (status = 409, body = ErrorBody)))]
pub async fn verify(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<Json<VerifyResponse>> {
    let (original, replay, ticks) = runner::verify(&state, &id).await?;
    Ok(Json(VerifyResponse {
        identical: original.as_deref() == Some(replay.as_str()),
        run_id: id,
        original_digest: original,
        replay_digest: replay,
        ticks,
        llm_calls: 0,
    }))
}

fn sse_event(msg: &StreamMessage) -> Event {
    let name = match msg {
        StreamMessage::Status { .. } => "status",
        StreamMessage::Frame { .. } => "frame",
        StreamMessage::Records { .. } => "records",
        StreamMessage::Decisions { .. } => "decisions",
        StreamMessage::Done { .. } => "done",
    };
    Event::default()
        .event(name)
        .json_data(msg)
        .unwrap_or_else(|_| Event::default().event(name))
}

/// Server-sent events: catch-up from storage, then live frames, records, decisions and `done`.
#[utoipa::path(get, path = "/api/runs/{id}/stream", tag = "runs", params(("id" = String, Path)),
    responses((status = 200, description = "text/event-stream of StreamMessage", body = StreamMessage)))]
pub async fn stream(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let run = load_run(&state, &id).await?;
    let rx = state.handle(&id).map(|h| h.tx.subscribe());
    let frames = db::get_frames(&state.db, &id, 0).await?;
    let records = db::get_records(&state.db, &id).await?;
    let decisions = db::get_decisions(&state.db, &id).await?;
    let db = state.db.clone();
    let stream = async_stream::stream! {
        yield Ok(sse_event(&StreamMessage::Status { status: run.status, progress_tick: run.progress_tick }));
        let mut last_tick: i64 = -1;
        for f in frames {
            last_tick = f["tick"].as_i64().unwrap_or(last_tick);
            yield Ok(sse_event(&StreamMessage::Frame { frame: frame_view(f, FrameDetail::Lite) }));
        }
        let mut last_seq = records.last().map_or(0, |r| r.sequence);
        if !records.is_empty() {
            yield Ok(sse_event(&StreamMessage::Records { records }));
        }
        let mut sent_decisions: BTreeSet<String> = decisions.iter().map(|d| d.record_id.clone()).collect();
        if !decisions.is_empty() {
            yield Ok(sse_event(&StreamMessage::Decisions { decisions }));
        }
        if let Some(mut rx) = rx { loop {
            match rx.recv().await {
                Ok(msg) => {
                    let msg: Arc<StreamMessage> = msg;
                    match &*msg {
                        StreamMessage::Frame { frame } => {
                            let t = frame["tick"].as_i64().unwrap_or(-1);
                            if t <= last_tick { continue; }
                            last_tick = t;
                        }
                        StreamMessage::Records { records } => {
                            let fresh: Vec<SimulationRecord> = records.iter().filter(|r| r.sequence > last_seq).cloned().collect();
                            if fresh.is_empty() { continue; }
                            last_seq = fresh.last().map_or(last_seq, |r| r.sequence);
                            yield Ok(sse_event(&StreamMessage::Records { records: fresh }));
                            continue;
                        }
                        StreamMessage::Decisions { decisions } => {
                            // Skip decisions already sent during catch-up.
                            let fresh: Vec<AgentDecision> = decisions.iter().filter(|d| sent_decisions.insert(d.record_id.clone())).cloned().collect();
                            if fresh.is_empty() { continue; }
                            yield Ok(sse_event(&StreamMessage::Decisions { decisions: fresh }));
                            continue;
                        }
                        _ => {}
                    }
                    let done = matches!(&*msg, StreamMessage::Done { .. });
                    yield Ok(sse_event(&msg));
                    if done { break; }
                }
                Err(RecvError::Lagged(n)) => {
                    tracing::warn!(skipped = n, "SSE client lagging");
                }
                Err(RecvError::Closed) => break,
            }
        } } else {
            let final_run = db::get_run(&db, &id).await.ok().flatten().unwrap_or(run);
            yield Ok(sse_event(&StreamMessage::Done {
                status: final_run.status,
                summary: final_run.summary,
                digest: final_run.digest,
                error: final_run.error,
            }));
        }
    };
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

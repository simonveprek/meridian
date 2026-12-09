//! Worlds, scenario presets and event interpretation / validation.

use axum::Json;
use axum::extract::{Path, State};
use cascade_agents::interpreter::{self, InterpretResult};
use cascade_engine::events::validate_event;
use cascade_engine::scenarios::{self, ScenarioPreset};
use cascade_engine::{EventValidation, World};
use serde_json::json;

use crate::db;
use crate::dto::{ErrorBody, InterpretRequest, ValidateEventRequest, WorldSummary};
use crate::error::{ApiError, ApiResult};
use crate::state::SharedState;

/// Available initial world models.
#[utoipa::path(get, path = "/api/worlds", tag = "worlds", responses((status = 200, body = Vec<WorldSummary>)))]
pub async fn list(State(state): State<SharedState>) -> Json<Vec<WorldSummary>> {
    Json(
        state
            .worlds
            .values()
            .map(|w| WorldSummary {
                id: w.id.clone(),
                name: w.name.clone(),
                version: w.version.clone(),
                synthetic: w.synthetic,
                description: w.description.clone(),
                countries: w.countries.len(),
                nodes: w.nodes.len(),
                edges: w.edges.len(),
                agents: w.agents.len(),
            })
            .collect(),
    )
}

/// Full static world graph: countries (lat/lon), commodities, chokepoints, nodes, edges, agents.
#[utoipa::path(get, path = "/api/worlds/{id}", tag = "worlds", params(("id" = String, Path)),
    responses((status = 200, body = World), (status = 404, body = ErrorBody)))]
pub async fn get(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<Json<World>> {
    Ok(Json((*state.world(&id)?).clone()))
}

/// Preset scenarios (pandemic, war, aviation). Events are editable before running.
#[utoipa::path(get, path = "/api/scenarios", tag = "worlds", responses((status = 200, body = Vec<ScenarioPreset>)))]
pub async fn presets() -> Json<Vec<ScenarioPreset>> {
    Json(scenarios::presets())
}

/// Translate natural-language text into a typed, validated event proposal (LLM).
#[utoipa::path(post, path = "/api/events/interpret", tag = "events", request_body = InterpretRequest,
    responses((status = 200, body = InterpretResult), (status = 503, body = ErrorBody), (status = 502, body = ErrorBody)))]
pub async fn interpret(
    State(state): State<SharedState>,
    Json(req): Json<InterpretRequest>,
) -> ApiResult<Json<InterpretResult>> {
    let world = state.world(&req.world_id)?;
    if req.text.trim().is_empty() {
        return Err(ApiError::bad("text must not be empty"));
    }
    if !state.llm.is_configured() {
        return Err(ApiError::Unavailable(
            "OPENAI_API_KEY is not set; build the event manually and check it with /api/events/validate".into(),
        ));
    }
    let log_req =
        json!({ "text": req.text, "worldId": req.world_id, "horizonDays": req.horizon_days });
    match interpreter::interpret(&state.llm, &world, &req.text, req.horizon_days).await {
        Ok(r) => {
            db::log_llm_call(
                &state.db,
                "interpret",
                None,
                &log_req,
                Some(&serde_json::to_value(&r)?),
                None,
            )
            .await;
            Ok(Json(r))
        }
        Err(e) => {
            db::log_llm_call(
                &state.db,
                "interpret",
                None,
                &log_req,
                None,
                Some(&e.to_string()),
            )
            .await;
            Err(ApiError::Upstream(e.to_string()))
        }
    }
}

/// Validate an event and preview the affected nodes, edges and countries.
#[utoipa::path(post, path = "/api/events/validate", tag = "events", request_body = ValidateEventRequest,
    responses((status = 200, body = EventValidation)))]
pub async fn validate(
    State(state): State<SharedState>,
    Json(req): Json<ValidateEventRequest>,
) -> ApiResult<Json<EventValidation>> {
    let world = state.world(&req.world_id)?;
    Ok(Json(validate_event(&world, &req.event, req.horizon_days)))
}

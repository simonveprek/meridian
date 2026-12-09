//! HTTP routes and the `OpenAPI` document.

pub mod comparisons;
pub mod runs;
pub mod worlds;

use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::routing::{get, post};
use utoipa::OpenApi;
use utoipa_swagger_ui::SwaggerUi;

use crate::dto::HealthResponse;
use crate::state::SharedState;

/// Liveness plus versions and LLM configuration.
#[utoipa::path(get, path = "/api/health", tag = "system", responses((status = 200, body = HealthResponse)))]
pub async fn health(State(state): State<SharedState>) -> Json<HealthResponse> {
    let cfg = &state.llm.config;
    Json(HealthResponse {
        status: "ok".into(),
        engine_version: cascade_engine::ENGINE_VERSION.into(),
        dataset_version: cascade_engine::world::DATASET_VERSION.into(),
        llm_configured: state.llm.is_configured(),
        model: cfg.model.clone(),
        agent_model: cfg.agent_model.clone(),
    })
}

#[derive(Debug, OpenApi)]
#[openapi(
    info(
        title = "CASCADE API",
        description = "Global supply-chain simulator. AI decides, the engine computes. All numbers come from the \
                       deterministic engine; LLM output is validated before it touches state."
    ),
    paths(
        health,
        worlds::list, worlds::get, worlds::presets, worlds::interpret, worlds::validate,
        runs::create, runs::list, runs::get, runs::cancel, runs::replay, runs::snapshot, runs::records,
        runs::decisions, runs::metrics, runs::explore, runs::explain, runs::verify, runs::stream,
        comparisons::create, comparisons::get,
    ),
    components(schemas(cascade_engine::Frame, cascade_engine::model::World)),
    tags(
        (name = "system"), (name = "worlds", description = "World models and preset scenarios"),
        (name = "events", description = "Event interpretation and validation"),
        (name = "runs", description = "Simulation runs"),
        (name = "comparisons", description = "Scenario comparison"),
    )
)]
pub struct ApiDoc;

pub fn router(state: SharedState) -> Router {
    let api = Router::new()
        .route("/api/health", get(health))
        .route("/api/worlds", get(worlds::list))
        .route("/api/worlds/{id}", get(worlds::get))
        .route("/api/scenarios", get(worlds::presets))
        .route("/api/events/interpret", post(worlds::interpret))
        .route("/api/events/validate", post(worlds::validate))
        .route("/api/runs", post(runs::create).get(runs::list))
        .route("/api/runs/{id}", get(runs::get))
        .route("/api/runs/{id}/cancel", post(runs::cancel))
        .route("/api/runs/{id}/replay", get(runs::replay))
        .route("/api/runs/{id}/snapshots", get(runs::snapshot))
        .route("/api/runs/{id}/events", get(runs::records))
        .route("/api/runs/{id}/decisions", get(runs::decisions))
        .route("/api/runs/{id}/metrics", get(runs::metrics))
        .route("/api/runs/{id}/explore", get(runs::explore))
        .route("/api/runs/{id}/explain", post(runs::explain))
        .route("/api/runs/{id}/verify", post(runs::verify))
        .route("/api/runs/{id}/stream", get(runs::stream))
        .route("/api/comparisons", post(comparisons::create))
        .route("/api/comparisons/{id}", get(comparisons::get))
        .with_state(state);
    api.merge(SwaggerUi::new("/docs").url("/api/openapi.json", ApiDoc::openapi()))
}

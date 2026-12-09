//! Scenario comparison: baseline vs disrupted vs adaptive (rules) vs adaptive (LLM).

use std::collections::BTreeMap;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde_json::Value;

use crate::api::runs::metric_series;
use crate::db;
use crate::dto::{
    ComparisonCreated, ComparisonInfo, ComparisonRequest, ErrorBody, RunRequest, ScenarioKind,
};
use crate::error::{ApiError, ApiResult};
use crate::runner;
use crate::state::SharedState;

/// Start comparable runs that share the initial state, seed and exogenous shocks.
#[utoipa::path(post, path = "/api/comparisons", tag = "comparisons", request_body = ComparisonRequest,
    responses((status = 202, body = ComparisonCreated), (status = 400, body = ErrorBody)))]
pub async fn create(
    State(state): State<SharedState>,
    Json(req): Json<ComparisonRequest>,
) -> ApiResult<(StatusCode, Json<ComparisonCreated>)> {
    let scenarios: Vec<ScenarioKind> = ScenarioKind::ALL
        .into_iter()
        .filter(|s| req.include_llm || *s != ScenarioKind::AdaptiveLlm)
        .collect();
    let make = |scenario| RunRequest {
        world_id: req.world_id.clone(),
        scenario,
        horizon_days: req.horizon_days,
        seed: req.seed,
        events: req.events.clone(),
        preset_id: req.preset_id.clone(),
        decision_interval_days: req.decision_interval_days,
        config: req.config.clone(),
        orchestration: None,
        replay_of_run_id: None,
        label: req.label.clone(),
    };
    // Validate once before creating anything.
    runner::prepare(&state, make(ScenarioKind::Disrupted))?;
    let id = uuid::Uuid::now_v7().to_string();
    db::insert_comparison(&state.db, &id, &req.world_id, &serde_json::to_value(&req)?).await?;
    let mut runs = BTreeMap::new();
    let mut warnings = Vec::new();
    for s in scenarios {
        let created = runner::create_run(&state, make(s), Some(&id)).await?;
        warnings.extend(
            created
                .warnings
                .into_iter()
                .map(|w| format!("{}: {w}", s.as_str())),
        );
        runs.insert(s.as_str().to_string(), created.run_id);
    }
    warnings.dedup();
    Ok((
        StatusCode::ACCEPTED,
        Json(ComparisonCreated {
            comparison_id: id,
            runs,
            warnings,
        }),
    ))
}

/// Comparison status with aligned indicator series per scenario.
#[utoipa::path(get, path = "/api/comparisons/{id}", tag = "comparisons", params(("id" = String, Path)),
    responses((status = 200, body = ComparisonInfo), (status = 404, body = ErrorBody)))]
pub async fn get(
    State(state): State<SharedState>,
    Path(id): Path<String>,
) -> ApiResult<Json<ComparisonInfo>> {
    let (world_id, created_at) = db::get_comparison(&state.db, &id)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("comparison '{id}' not found")))?;
    let runs = db::list_runs(&state.db, 10, Some(&id)).await?;
    let mut series = serde_json::Map::new();
    for r in &runs {
        series.insert(
            r.scenario.as_str().to_string(),
            Value::Array(metric_series(&state, &r.id).await?),
        );
    }
    Ok(Json(ComparisonInfo {
        id,
        world_id,
        created_at,
        runs,
        series: Value::Object(series),
    }))
}

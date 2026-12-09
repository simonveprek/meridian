//! End-to-end API tests against a temporary SQLite database.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use cascade_agents::OpenAiConfig;
use cascade_server::config::Config;
use cascade_server::state::AppState;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

async fn app_with(openai: OpenAiConfig) -> Router {
    let path = std::env::temp_dir().join(format!("cascade-test-{}.db", uuid::Uuid::new_v4()));
    let url = format!("sqlite://{}?mode=rwc", path.display());
    let pool = cascade_server::db::connect(&url).await.unwrap();
    let config = Config {
        addr: "127.0.0.1:0".parse().unwrap(),
        database_url: url,
        cors_origins: None,
        max_concurrent_runs: 4,
        json_logs: false,
        openai,
    };
    cascade_server::app(Arc::new(AppState::new(pool, config)))
}

async fn app() -> Router {
    app_with(OpenAiConfig {
        api_key: None,
        ..OpenAiConfig::default()
    })
    .await
}

async fn call(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    let body = match body {
        Some(b) => {
            req = req.header(header::CONTENT_TYPE, "application/json");
            Body::from(b.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let v = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into()));
    (status, v)
}

async fn wait_done(app: &Router, run_id: &str) -> Value {
    for _ in 0..600 {
        let (s, run) = call(app, "GET", &format!("/api/runs/{run_id}"), None).await;
        assert_eq!(s, StatusCode::OK);
        if ["completed", "failed", "cancelled"].contains(&run["status"].as_str().unwrap()) {
            return run;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("run {run_id} did not finish");
}

#[tokio::test]
async fn health_worlds_and_scenarios() {
    let app = app().await;
    let (s, h) = call(&app, "GET", "/api/health", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(h["status"], "ok");
    assert_eq!(h["llmConfigured"], false);

    let (_, worlds) = call(&app, "GET", "/api/worlds", None).await;
    let id = worlds[0]["id"].as_str().unwrap().to_string();
    let (s, world) = call(&app, "GET", &format!("/api/worlds/{id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(world["synthetic"].as_bool().unwrap());
    assert!(world["countries"][0]["lat"].is_number());
    assert!(!world["edges"].as_array().unwrap().is_empty());

    let (s, _) = call(&app, "GET", "/api/worlds/nope", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let (_, presets) = call(&app, "GET", "/api/scenarios", None).await;
    let ids: Vec<&str> = presets
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"aviation-eu-airspace"));

    let (s, doc) = call(&app, "GET", "/api/openapi.json", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(doc["paths"]["/api/runs"].is_object());
}

#[tokio::test]
async fn event_validation_and_interpret_without_key() {
    let app = app().await;
    let good = json!({ "event": { "id": "e1", "title": "Suez", "startTick": 5, "endTickExclusive": 20,
        "provenance": "hypothetical",
        "effects": [{ "targetType": "chokepoint", "targetIds": ["suez"], "metric": "trade_capacity", "multiplier": 0.2 }] } });
    let (s, v) = call(&app, "POST", "/api/events/validate", Some(good)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["valid"], true, "{v}");
    assert!(
        !v["effects"][0]["affectedEdgeIds"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let bad = json!({ "event": { "id": "e1", "title": "x", "startTick": 5, "endTickExclusive": 3,
        "provenance": "hypothetical",
        "effects": [{ "targetType": "country", "targetIds": ["XXX"], "metric": "demand", "multiplier": 9.0 }] } });
    let (_, v) = call(&app, "POST", "/api/events/validate", Some(bad)).await;
    assert_eq!(v["valid"], false);
    assert!(v["errors"].as_array().unwrap().len() >= 2);

    let (s, _) = call(
        &app,
        "POST",
        "/api/events/interpret",
        Some(json!({ "text": "war" })),
    )
    .await;
    assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn bad_run_requests_are_rejected() {
    let app = app().await;
    let (s, _) = call(
        &app,
        "POST",
        "/api/runs",
        Some(json!({ "scenario": "disrupted", "presetId": "nope" })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(
        &app,
        "POST",
        "/api/runs",
        Some(json!({ "scenario": "baseline", "horizonDays": 0 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let bad_event = json!({ "scenario": "disrupted", "events": [{ "id": "x", "title": "x", "startTick": 1,
        "endTickExclusive": 5, "provenance": "hypothetical",
        "effects": [{ "targetType": "trade_edge", "targetIds": ["missing"], "metric": "trade_capacity", "multiplier": 0.5 }] }] });
    let (s, body) = call(&app, "POST", "/api/runs", Some(bad_event)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(!body["details"].as_array().unwrap().is_empty());
    let (s, _) = call(&app, "GET", "/api/runs/does-not-exist", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn baseline_run_lifecycle() {
    let app = app().await;
    let (s, created) = call(
        &app,
        "POST",
        "/api/runs",
        Some(json!({ "scenario": "baseline", "horizonDays": 30 })),
    )
    .await;
    assert_eq!(s, StatusCode::ACCEPTED, "{created}");
    let id = created["runId"].as_str().unwrap().to_string();
    let run = wait_done(&app, &id).await;
    assert_eq!(run["status"], "completed", "{run}");
    assert_eq!(run["progressTick"], 30);
    assert!(run["digest"].is_string());

    let (_, replay) = call(
        &app,
        "GET",
        &format!("/api/runs/{id}/replay?includeWorld=true"),
        None,
    )
    .await;
    let frames = replay["frames"].as_array().unwrap();
    assert_eq!(frames.len(), 31);
    assert!(replay["world"]["nodes"].is_array());
    assert!(
        frames[5]["nodes"][0].get("inventory").is_none(),
        "lite frames drop inventories"
    );
    let df = frames[30]["indicators"]["demandFulfillment"]
        .as_f64()
        .unwrap();
    assert!((df - 1.0).abs() < 1e-6);

    let (s, snap) = call(
        &app,
        "GET",
        &format!("/api/runs/{id}/snapshots?tick=10"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert!(snap["nodes"][0]["inventory"].is_object());
    let (s, _) = call(
        &app,
        "GET",
        &format!("/api/runs/{id}/snapshots?tick=99"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let (_, metrics) = call(&app, "GET", &format!("/api/runs/{id}/metrics"), None).await;
    assert_eq!(metrics["series"].as_array().unwrap().len(), 31);
    assert_eq!(metrics["series"][0]["date"], "2026-10-01");

    let (_, verify) = call(&app, "POST", &format!("/api/runs/{id}/verify"), None).await;
    assert_eq!(verify["identical"], true, "{verify}");

    // SSE for a finished run: catch-up frames then `done`.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/runs/{id}/stream"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.headers()[header::CONTENT_TYPE], "text/event-stream");
    let text =
        String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert!(text.contains("event: status"));
    assert_eq!(text.matches("event: frame").count(), 31);
    assert!(text.contains("event: done"));
}

#[tokio::test]
async fn comparison_with_agents_explore_explain_and_replay() {
    let app = app().await;
    let (s, created) = call(
        &app,
        "POST",
        "/api/comparisons",
        Some(json!({ "presetId": "pandemic-asia-electronics", "horizonDays": 70, "includeLlm": false })),
    )
    .await;
    assert_eq!(s, StatusCode::ACCEPTED, "{created}");
    let runs = created["runs"].as_object().unwrap().clone();
    assert_eq!(runs.len(), 3);
    for id in runs.values() {
        let run = wait_done(&app, id.as_str().unwrap()).await;
        assert_eq!(run["status"], "completed", "{run}");
    }
    let cid = created["comparisonId"].as_str().unwrap();
    let (_, cmp) = call(&app, "GET", &format!("/api/comparisons/{cid}"), None).await;
    for s in ["baseline", "disrupted", "adaptive_rules"] {
        assert_eq!(cmp["series"][s].as_array().unwrap().len(), 71, "{s}");
    }
    // Same initial state for all scenarios.
    let t0: Vec<&Value> = ["baseline", "disrupted", "adaptive_rules"]
        .iter()
        .map(|s| &cmp["series"][*s][0])
        .collect();
    assert_eq!(t0[0], t0[1]);
    assert_eq!(t0[1], t0[2]);

    let adaptive = runs["adaptive_rules"].as_str().unwrap();
    let (_, decisions) = call(
        &app,
        "GET",
        &format!("/api/runs/{adaptive}/decisions"),
        None,
    )
    .await;
    assert!(!decisions.as_array().unwrap().is_empty());

    let disrupted = runs["disrupted"].as_str().unwrap();
    let (s, ex) = call(
        &app,
        "GET",
        &format!("/api/runs/{disrupted}/explore?entityId=DEU:automotive&tick=60"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{ex}");
    assert!(!ex["upstream"].as_array().unwrap().is_empty());
    assert!(!ex["downstream"].as_array().unwrap().is_empty());
    assert!(
        !ex["causalChain"].as_array().unwrap().is_empty(),
        "pandemic should leave a causal trail"
    );

    let (_, records) = call(
        &app,
        "GET",
        &format!("/api/runs/{disrupted}/events?minSeverity=warning&entityId=DEU:automotive"),
        None,
    )
    .await;
    assert!(
        records
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["severity"] != "info")
    );

    let (s, explanation) = call(
        &app,
        "POST",
        &format!("/api/runs/{disrupted}/explain"),
        Some(json!({ "question": "Why did German car production drop?", "entityId": "DEU:automotive" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(explanation["source"], "causal_trace");
    assert!(!explanation["keyFindings"].as_array().unwrap().is_empty());

    let (_, verify) = call(&app, "POST", &format!("/api/runs/{adaptive}/verify"), None).await;
    assert_eq!(verify["identical"], true, "{verify}");

    let (s, replay) = call(
        &app,
        "POST",
        "/api/runs",
        Some(json!({ "scenario": "baseline", "replayOfRunId": adaptive })),
    )
    .await;
    assert_eq!(s, StatusCode::ACCEPTED, "{replay}");
    let replay_run = wait_done(&app, replay["runId"].as_str().unwrap()).await;
    let (_, original) = call(&app, "GET", &format!("/api/runs/{adaptive}"), None).await;
    assert_eq!(replay_run["digest"], original["digest"]);
    assert_eq!(replay_run["scenario"], "adaptive_rules");
    assert_eq!(replay_run["replayOf"], adaptive);
}

#[tokio::test]
async fn llm_outage_falls_back_to_rules() {
    let app = app_with(OpenAiConfig {
        api_key: Some("sk-test".into()),
        base_url: "http://127.0.0.1:9".into(),
        timeout: Duration::from_secs(2),
        ..OpenAiConfig::default()
    })
    .await;
    let (s, created) = call(
        &app,
        "POST",
        "/api/runs",
        Some(json!({ "scenario": "adaptive_llm", "presetId": "aviation-eu-airspace", "horizonDays": 20 })),
    )
    .await;
    assert_eq!(s, StatusCode::ACCEPTED, "{created}");
    let id = created["runId"].as_str().unwrap();
    let run = wait_done(&app, id).await;
    assert_eq!(run["status"], "completed", "{run}");
    let (_, decisions) = call(&app, "GET", &format!("/api/runs/{id}/decisions"), None).await;
    let decisions = decisions.as_array().unwrap();
    assert!(!decisions.is_empty());
    assert!(
        decisions
            .iter()
            .all(|d| d["policy"] == "fallback_rule_based" && d["fallbackReason"].is_string())
    );
    let (_, fallbacks) = call(
        &app,
        "GET",
        &format!("/api/runs/{id}/events?kind=agent_fallback"),
        None,
    )
    .await;
    assert!(!fallbacks.as_array().unwrap().is_empty());
}

#[tokio::test]
async fn cancel_running_run() {
    let app = app_with(OpenAiConfig {
        api_key: Some("sk-test".into()),
        // Non-routable address: each LLM call waits for the connect timeout, keeping the run busy.
        base_url: "http://10.255.255.1".into(),
        timeout: Duration::from_secs(30),
        ..OpenAiConfig::default()
    })
    .await;
    let (_, created) = call(
        &app,
        "POST",
        "/api/runs",
        Some(json!({ "scenario": "adaptive_llm", "presetId": "pandemic-asia-electronics" })),
    )
    .await;
    let id = created["runId"].as_str().unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (s, _) = call(&app, "POST", &format!("/api/runs/{id}/cancel"), None).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let run = wait_done(&app, id).await;
    assert_eq!(run["status"], "cancelled", "{run}");
}

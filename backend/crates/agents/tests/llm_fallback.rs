//! LLM integration without a real model: outage fallback and a mock Responses API.

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use cascade_agents::orchestrator::{Decider, NullSink, OrchestratorConfig, run};
use cascade_agents::{OpenAiClient, OpenAiConfig, interpreter, llm_agent};
use cascade_engine::world::synthetic_world;
use cascade_engine::{AgentAction, DecisionPolicy, RecordKind, SimConfig, Simulation, scenarios};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

fn client(base_url: &str, timeout: Duration) -> Arc<OpenAiClient> {
    Arc::new(OpenAiClient::new(OpenAiConfig {
        api_key: Some("sk-test".into()),
        base_url: base_url.into(),
        timeout,
        ..OpenAiConfig::default()
    }))
}

type Handler = Arc<dyn Fn(usize, &Value) -> Value + Send + Sync>;

#[derive(Clone)]
struct Mock {
    calls: Arc<AtomicUsize>,
    handler: Handler,
}

async fn responses(State(m): State<Mock>, Json(body): Json<Value>) -> Json<Value> {
    let n = m.calls.fetch_add(1, Ordering::SeqCst);
    Json((m.handler)(n, &body))
}

/// Start a mock `/responses` endpoint; returns its base URL and the call counter.
async fn mock_server(
    handler: impl Fn(usize, &Value) -> Value + Send + Sync + 'static,
) -> (String, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let state = Mock {
        calls: calls.clone(),
        handler: Arc::new(handler),
    };
    let app = Router::new()
        .route("/responses", post(responses))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock");
    let addr: SocketAddr = listener.local_addr().expect("mock addr");
    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("mock server");
    });
    (format!("http://{addr}"), calls)
}

fn function_call(id: &str, name: &str, arguments: &Value) -> Value {
    json!({
        "id": id,
        "status": "completed",
        "output": [{ "type": "function_call", "call_id": format!("call-{id}"), "name": name,
                     "arguments": arguments.to_string() }]
    })
}

fn action(kind: &str) -> Value {
    json!({ "type": kind, "edgeId": null, "fromEdgeId": null, "toEdgeId": null,
            "nodeId": null, "dailyQuantity": null, "days": null })
}

fn observation() -> cascade_engine::AgentObservation {
    let world = Arc::new(synthetic_world());
    let sim = Simulation::new(world, SimConfig::default(), vec![]).expect("simulation");
    sim.observe("agent-deu-auto").expect("observation")
}

#[tokio::test]
async fn llm_outage_falls_back_to_rules_and_is_logged() {
    let world = Arc::new(synthetic_world());
    let config = SimConfig {
        horizon_days: 30,
        ..SimConfig::default()
    };
    let out = run(
        world,
        config,
        scenarios::pandemic().events,
        Decider::Llm(client("http://127.0.0.1:9", Duration::from_secs(2))),
        OrchestratorConfig::default(),
        &mut NullSink,
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(!out.cancelled);
    assert_eq!(out.frames.last().unwrap().tick, 30);
    assert!(!out.decisions.is_empty());
    for d in &out.decisions {
        assert_eq!(
            d.policy,
            DecisionPolicy::FallbackRuleBased,
            "{}",
            d.agent_id
        );
        assert!(
            d.fallback_reason.as_deref().is_some_and(|r| !r.is_empty()),
            "{}",
            d.agent_id
        );
    }
    let fallbacks = out
        .records
        .iter()
        .filter(|r| r.kind == RecordKind::AgentFallback)
        .count();
    assert_eq!(fallbacks, out.decisions.len());
}

#[tokio::test]
async fn agent_uses_a_tool_then_submits() {
    let (url, calls) = mock_server(|_, body| {
        if body["previous_response_id"].is_null() {
            assert!(body["tools"].as_array().is_some_and(|t| t.len() == 6));
            function_call("resp_1", "get_inventory", &json!({ "nodeId": null }))
        } else {
            assert_eq!(body["previous_response_id"], "resp_1");
            assert_eq!(body["input"][0]["type"], "function_call_output");
            assert!(
                body["input"][0]["output"]
                    .as_str()
                    .is_some_and(|o| o.contains("DEU:automotive"))
            );
            function_call(
                "resp_2",
                "submit_decision",
                &json!({ "actions": [action("hold")], "rationale": "All inputs covered." }),
            )
        }
    })
    .await;
    let d = llm_agent::decide(&client(&url, Duration::from_secs(10)), &observation())
        .await
        .unwrap();
    assert_eq!(d.policy, DecisionPolicy::Llm);
    assert_eq!(d.tool_calls, 1);
    assert_eq!(d.actions, vec![AgentAction::Hold]);
    assert_eq!(d.rationale, "All inputs covered.");
    assert_eq!(d.agent_id, "agent-deu-auto");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn agent_recovers_from_a_malformed_action() {
    let (url, calls) = mock_server(|n, body| {
        if n == 0 {
            // adjust_order without edgeId / dailyQuantity.
            function_call(
                "resp_1",
                "submit_decision",
                &json!({ "actions": [action("adjust_order")], "rationale": "x" }),
            )
        } else {
            let out = body["input"][0]["output"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            assert!(out.contains("error"), "{out}");
            function_call(
                "resp_2",
                "submit_decision",
                &json!({ "actions": [action("hold")], "rationale": "fixed" }),
            )
        }
    })
    .await;
    let d = llm_agent::decide(&client(&url, Duration::from_secs(10)), &observation())
        .await
        .unwrap();
    assert_eq!(d.policy, DecisionPolicy::Llm);
    assert_eq!(d.actions, vec![AgentAction::Hold]);
    assert_eq!(d.tool_calls, 0);
    assert_eq!(d.rationale, "fixed");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

fn suez(chokepoint: &str) -> Value {
    let event = json!({
        "title": "Suez Canal blocked", "description": "A grounded ship blocks the canal.",
        "startTick": 5, "durationDays": 10, "provenance": "hypothetical",
        "effects": [{ "targetType": "chokepoint", "targetIds": [chokepoint], "metric": "trade_capacity",
                      "multiplier": 0.1, "commodities": [], "modes": [], "countries": [], "direction": "both" }],
        "assumptions": ["Ten-day blockage"], "clarifications": []
    });
    json!({ "id": "r", "status": "completed", "output_text": event.to_string(), "output": [] })
}

#[tokio::test]
async fn interpreter_returns_a_valid_event() {
    let (url, calls) = mock_server(|_, body| {
        assert_eq!(body["text"]["format"]["type"], "json_schema");
        assert_eq!(body["text"]["format"]["strict"], true);
        suez("suez")
    })
    .await;
    let world = synthetic_world();
    let r = interpreter::interpret(
        &client(&url, Duration::from_secs(10)),
        &world,
        "Suez is blocked for 10 days",
        90,
    )
    .await
    .unwrap();
    assert!(r.validation.valid, "{:?}", r.validation.errors);
    assert_eq!(r.attempts, 1);
    assert_eq!(r.event.start_tick, 5);
    assert_eq!(r.event.end_tick_exclusive, 15);
    assert!(
        r.validation.effects[0]
            .affected_edge_ids
            .iter()
            .all(|id| world.edge(id).is_some())
    );
    assert!(!r.validation.effects[0].affected_edge_ids.is_empty());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn interpreter_repairs_an_invalid_proposal() {
    let (url, calls) = mock_server(|n, body| {
        if n == 0 {
            suez("nowhere")
        } else {
            let msgs = body["input"].as_array().unwrap();
            assert!(
                msgs.last().unwrap()["content"]
                    .as_str()
                    .unwrap()
                    .contains("rejected")
            );
            suez("suez")
        }
    })
    .await;
    let r = interpreter::interpret(
        &client(&url, Duration::from_secs(10)),
        &synthetic_world(),
        "Suez blocked",
        90,
    )
    .await
    .unwrap();
    assert!(r.validation.valid, "{:?}", r.validation.errors);
    assert_eq!(r.attempts, 2);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

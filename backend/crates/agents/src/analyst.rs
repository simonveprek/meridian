//! AI analyst: explains computed results. It only sees engine output (metrics, log, decisions)
//! and must cite record ids; citations are checked against the run.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use cascade_engine::metrics::{RunSummary, summarize};
use cascade_engine::{AgentDecision, Frame, Severity, SimulationRecord};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::openai::{LlmError, OpenAiClient};

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Finding {
    pub text: String,
    pub record_ids: Vec<String>,
    pub ticks: Vec<u32>,
    pub entity_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Explanation {
    pub answer: String,
    pub key_findings: Vec<Finding>,
    pub caveats: Vec<String>,
    /// `llm` or `causal_trace` (deterministic fallback without a model).
    pub source: String,
    pub model: Option<String>,
    /// Citations the model produced that do not exist in this run (removed from findings).
    pub invalid_citations: Vec<String>,
}

/// Records reachable backwards through `causeIds` from `start`, newest first.
pub fn causal_ancestors(
    records: &[SimulationRecord],
    start: &[String],
    limit: usize,
) -> Vec<SimulationRecord> {
    let by_id: BTreeMap<&str, &SimulationRecord> =
        records.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut queue: VecDeque<String> = start.iter().cloned().collect();
    let mut out = Vec::new();
    while let Some(id) = queue.pop_front() {
        if out.len() >= limit || !seen.insert(id.clone()) {
            continue;
        }
        if let Some(r) = by_id.get(id.as_str()) {
            out.push((*r).clone());
            queue.extend(r.cause_ids.iter().cloned());
        }
    }
    out
}

/// Build the analyst's context from a run.
pub fn build_context(
    frames: &[Frame],
    records: &[SimulationRecord],
    decisions: &[AgentDecision],
    tick: Option<u32>,
    entity_id: Option<&str>,
) -> Value {
    let summary: RunSummary = summarize(frames, 0.98);
    let r3 = |x: Option<f64>| x.map(|v| (v * 1000.0).round() / 1000.0);
    let series: Vec<Value> = frames
        .iter()
        .filter(|f| f.tick % 5 == 0 || Some(f.tick) == tick)
        .map(|f| {
            json!({ "tick": f.tick, "date": f.date,
                "demandFulfillment": r3(f.indicators.demand_fulfillment),
                "productionIndex": r3(f.indicators.production_index),
                "priceIndex": r3(f.indicators.price_index),
                "tradeVolumeIndex": r3(f.indicators.trade_volume_index),
                "activeEvents": f.active_event_ids })
        })
        .collect();
    let max_tick = tick.unwrap_or(u32::MAX);
    let mut selected: Vec<SimulationRecord> = Vec::new();
    let mut entity_series = Vec::new();
    if let Some(entity) = entity_id {
        let own: Vec<String> = records
            .iter()
            .filter(|r| r.tick <= max_tick && r.entity_ids.iter().any(|e| e == entity))
            .map(|r| r.id.clone())
            .collect();
        selected = causal_ancestors(records, &own, 60);
        entity_series = frames
            .iter()
            .filter(|f| f.tick % 5 == 0 || Some(f.tick) == tick)
            .filter_map(|f| f.nodes.iter().find(|n| n.id == entity).map(|n| (f.tick, n)))
            .map(|(t, n)| json!({ "tick": t, "status": n.status, "productionIndex": r3(n.production_index),
                "fulfillment": r3(n.fulfillment), "limitedBy": n.limited_by, "price": r3(Some(n.price)) }))
            .collect();
    }
    if selected.len() < 40 {
        let known: BTreeSet<String> = selected.iter().map(|r| r.id.clone()).collect();
        selected.extend(
            records
                .iter()
                .filter(|r| {
                    r.tick <= max_tick && r.severity >= Severity::Warning && !known.contains(&r.id)
                })
                .take(60)
                .cloned(),
        );
    }
    selected.sort_by_key(|r| r.sequence);
    let log: Vec<Value> = selected
        .iter()
        .map(|r| json!({ "id": r.id, "tick": r.tick, "kind": r.kind, "message": r.message, "causeIds": r.cause_ids }))
        .collect();
    let decisions: Vec<Value> = decisions
        .iter()
        .filter(|d| d.observed_tick <= max_tick)
        .filter(|d| entity_id.is_none_or(|e| d.agent_id.contains(&e.to_lowercase()) || d.outcomes.iter().any(|o| serde_json::to_string(&o.action).unwrap_or_default().contains(e))))
        .take(40)
        .map(|d| json!({ "agent": d.agent_id, "tick": d.observed_tick, "policy": d.policy, "recordId": d.record_id,
            "accepted": d.outcomes.iter().filter(|o| o.accepted).count(),
            "rejected": d.outcomes.iter().filter(|o| !o.accepted).map(|o| o.reason.clone()).collect::<Vec<_>>(),
            "rationale": d.rationale.chars().take(300).collect::<String>() }))
        .collect();
    json!({ "summary": summary, "series": series, "entity": entity_id, "entitySeries": entity_series,
            "log": log, "decisions": decisions })
}

const INSTRUCTIONS: &str = "You are the analyst of a supply-chain simulation. Explain results using ONLY the \
provided engine output. Every claim must be backed by record ids (field `id` in the log, or agent decision \
`recordId`) and ticks from the context. Never invent numbers; quote values from the context. Explanations follow \
the model's rules and scenario comparison, not proven real-world causality. When several causes contribute, list \
several factors instead of one invented story. Be concise.";

fn schema() -> Value {
    let strs = json!({ "type": "array", "items": { "type": "string" } });
    json!({
        "type": "object",
        "properties": {
            "answer": { "type": "string" },
            "keyFindings": { "type": "array", "items": {
                "type": "object",
                "properties": {
                    "text": { "type": "string" },
                    "recordIds": strs,
                    "ticks": { "type": "array", "items": { "type": "integer" } },
                    "entityIds": strs
                },
                "required": ["text", "recordIds", "ticks", "entityIds"],
                "additionalProperties": false
            }},
            "caveats": strs
        },
        "required": ["answer", "keyFindings", "caveats"],
        "additionalProperties": false
    })
}

/// Ask the LLM analyst. `known_ids` are all record ids of the run (for citation checking).
pub async fn explain(
    client: &OpenAiClient,
    question: &str,
    language: &str,
    context: &Value,
    known_ids: &BTreeSet<String>,
) -> Result<Explanation, LlmError> {
    let model = client.config.model.clone();
    let input = json!([{ "role": "user", "content": format!(
        "Answer in language: {language}.\nQuestion: {question}\n\nEngine output (JSON):\n{context}") }]);
    let (out, _) = client
        .structured(&model, INSTRUCTIONS, input, "explanation", schema(), 3000)
        .await?;
    let mut ex: Explanation = serde_json::from_value(json!({
        "answer": out["answer"], "keyFindings": out["keyFindings"], "caveats": out["caveats"],
        "source": "llm", "model": model, "invalidCitations": []
    }))
    .map_err(|e| LlmError::Malformed(e.to_string()))?;
    let mut invalid = BTreeSet::new();
    for f in &mut ex.key_findings {
        f.record_ids.retain(|id| {
            let ok = known_ids.contains(id);
            if !ok {
                invalid.insert(id.clone());
            }
            ok
        });
    }
    ex.invalid_citations = invalid.into_iter().collect();
    Ok(ex)
}

/// Deterministic explanation by tracing causal links, used when no model is available.
pub fn causal_trace_explanation(
    records: &[SimulationRecord],
    entity_id: Option<&str>,
    tick: Option<u32>,
) -> Explanation {
    let max_tick = tick.unwrap_or(u32::MAX);
    let start: Vec<String> = records
        .iter()
        .rev()
        .filter(|r| r.tick <= max_tick && r.severity >= Severity::Warning)
        .filter(|r| entity_id.is_none_or(|e| r.entity_ids.iter().any(|x| x == e)))
        .take(1)
        .map(|r| r.id.clone())
        .collect();
    let chain = causal_ancestors(records, &start, 12);
    if chain.is_empty() {
        return Explanation {
            answer: "No warnings or shortages were recorded for this selection.".into(),
            key_findings: vec![],
            caveats: vec![],
            source: "causal_trace".into(),
            model: None,
            invalid_citations: vec![],
        };
    }
    let findings: Vec<Finding> = chain
        .iter()
        .map(|r| Finding {
            text: format!("Day {}: {}", r.tick, r.message),
            record_ids: vec![r.id.clone()],
            ticks: vec![r.tick],
            entity_ids: r.entity_ids.iter().take(3).cloned().collect(),
        })
        .collect();
    let answer = chain
        .iter()
        .map(|r| format!("day {}: {}", r.tick, r.message))
        .collect::<Vec<_>>()
        .join(" <- ");
    Explanation {
        answer,
        key_findings: findings,
        caveats: vec![
            "Generated from causal links in the event log without a language model.".into(),
        ],
        source: "causal_trace".into(),
        model: None,
        invalid_citations: vec![],
    }
}

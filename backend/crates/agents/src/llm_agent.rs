//! LLM-driven economic agent: read-only tools over its local observation, then `submit_decision`.

use std::time::Instant;

use cascade_engine::observe::AgentObservation;
use cascade_engine::{AgentAction, DecisionPolicy, ProposedDecision};
use serde_json::{Value, json};

use crate::openai::{LlmError, OpenAiClient};

const MAX_TURNS: usize = 5;

fn instructions(obs: &AgentObservation) -> String {
    let a = &obs.agent;
    format!(
        "You are {name} ({kind:?}), an economic actor inside the CASCADE supply-chain simulation. \
         You control: {nodes}. Objectives: {objectives}.\n\n\
         Rules:\n\
         - The simulation engine is the source of truth. Use only numbers from the observation and tools.\n\
         - You may only act through submit_decision with these action types: adjust_order (edgeId, dailyQuantity), \
           switch_supplier (fromEdgeId, toEdgeId, dailyQuantity), set_safety_stock (nodeId, days 1-60), \
           adjust_production_plan (nodeId, dailyQuantity or null for automatic), hold.{logistics}\n\
         - Edges are directed supplier -> buyer relations for one commodity and transport mode. \
           `targetFlow` is the planned daily volume; switch_supplier moves planned volume between two edges into \
           the same buyer for the same commodity. The destination may be a disabled alternative (it gets enabled). \
           Never exceed the destination's headroom (baseCapacity - targetFlow) or the source's targetFlow.\n\
         - Shipments take leadTimeDays to arrive. Air is fast but expensive, sea is slow and cheap. \
           Actions take effect tomorrow.\n\
         - Over-ordering amplifies shortages for everyone (bullwhip effect). Prefer targeted moves.\n\
         - When a disruption is over, consider moving volume back to the cheaper original relations.\n\
         - If nothing needs to change, submit a single hold action.\n\
         Call tools if you need more detail, then call submit_decision exactly once with a short rationale \
         (max 3 sentences) that cites the numbers you relied on.",
        name = a.name,
        kind = a.kind,
        nodes = a.controlled_node_ids.join(", "),
        objectives = a.objectives.join("; "),
        logistics = if a.kind == cascade_engine::AgentKind::Logistics {
            "\n- As a logistics actor you may ONLY use switch_supplier between edges from the SAME supplier \
             (changing the transport mode, e.g. sea -> air)."
        } else {
            ""
        },
    )
}

fn round_json(v: &mut Value) {
    match v {
        Value::Number(n) => {
            if let Some(f) = n.as_f64()
                && n.is_f64()
            {
                *v = json!((f * 1000.0).round() / 1000.0);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(round_json),
        Value::Object(o) => o.values_mut().for_each(round_json),
        _ => {}
    }
}

fn compact<T: serde::Serialize>(v: &T) -> String {
    let mut j = serde_json::to_value(v).unwrap_or(Value::Null);
    round_json(&mut j);
    j.to_string()
}

fn opening_message(obs: &AgentObservation) -> String {
    let events: Vec<&_> = obs
        .events
        .iter()
        .filter(|e| e.active || e.affects_me)
        .collect();
    format!(
        "Day {tick} ({date}).\nYour nodes: {nodes}\nYour active inbound edges: {inbound}\n\
         Active / relevant events: {events}\nGlobal indicators: {global}\n\
         Alternatives (disabled candidate relations) are available via list_alternative_suppliers.",
        tick = obs.tick,
        date = obs.date,
        nodes = compact(&obs.nodes),
        inbound = compact(&obs.inbound),
        events = compact(&events),
        global = compact(&obs.global),
    )
}

fn tools() -> Value {
    let nullable_str = json!({ "type": ["string", "null"] });
    let nullable_num = json!({ "type": ["number", "null"] });
    let node_param = json!({
        "type": "object",
        "properties": { "nodeId": { "type": ["string", "null"], "description": "One of your nodes, or null for all" } },
        "required": ["nodeId"],
        "additionalProperties": false
    });
    let empty = json!({ "type": "object", "properties": {}, "required": [], "additionalProperties": false });
    json!([
        { "type": "function", "name": "get_inventory", "strict": true,
          "description": "Inventory, expected daily use, days of cover and in-transit volume per input of your nodes.",
          "parameters": node_param },
        { "type": "function", "name": "get_pending_orders", "strict": true,
          "description": "Your active inbound edges: planned flow, last order, dispatched volume, fill ratio, capacity, lead time, disruption.",
          "parameters": node_param },
        { "type": "function", "name": "list_alternative_suppliers", "strict": true,
          "description": "Inactive candidate relations and other suppliers/modes you could switch volume to for a commodity.",
          "parameters": { "type": "object",
            "properties": { "commodity": { "type": "string" }, "nodeId": { "type": ["string", "null"] } },
            "required": ["commodity", "nodeId"], "additionalProperties": false } },
        { "type": "function", "name": "get_market_summary", "strict": true,
          "description": "Commodity price indices and household fulfilment worldwide, plus global indicators.",
          "parameters": empty },
        { "type": "function", "name": "get_recent_events", "strict": true,
          "description": "World events and recent simulation log entries relevant to you.",
          "parameters": empty },
        { "type": "function", "name": "submit_decision", "strict": true,
          "description": "Submit your final decision. Call exactly once.",
          "parameters": {
            "type": "object",
            "properties": {
              "actions": { "type": "array", "items": {
                "type": "object",
                "properties": {
                  "type": { "type": "string", "enum": ["adjust_order", "switch_supplier", "set_safety_stock", "adjust_production_plan", "hold"] },
                  "edgeId": nullable_str, "fromEdgeId": nullable_str, "toEdgeId": nullable_str,
                  "nodeId": nullable_str, "dailyQuantity": nullable_num, "days": nullable_num
                },
                "required": ["type", "edgeId", "fromEdgeId", "toEdgeId", "nodeId", "dailyQuantity", "days"],
                "additionalProperties": false
              }},
              "rationale": { "type": "string" }
            },
            "required": ["actions", "rationale"],
            "additionalProperties": false
          } }
    ])
}

fn run_tool(obs: &AgentObservation, name: &str, args: &Value) -> String {
    let node = args["nodeId"].as_str();
    let mine = |id: &str| node.is_none_or(|n| n == id);
    match name {
        "get_inventory" => compact(
            &obs.nodes
                .iter()
                .filter(|n| mine(&n.id))
                .map(|n| json!({ "nodeId": n.id, "safetyStockDays": n.safety_stock_days, "inputs": n.inputs }))
                .collect::<Vec<_>>(),
        ),
        "get_pending_orders" => compact(&obs.inbound.iter().filter(|e| mine(&e.buyer_id)).collect::<Vec<_>>()),
        "list_alternative_suppliers" => {
            let commodity = args["commodity"].as_str().unwrap_or_default();
            let alts: Vec<_> = obs
                .alternatives
                .iter()
                .chain(&obs.inbound)
                .filter(|e| e.commodity == commodity && mine(&e.buyer_id))
                .collect();
            compact(&alts)
        }
        "get_market_summary" => compact(&json!({ "commodities": obs.market, "global": obs.global })),
        "get_recent_events" => compact(&json!({ "events": obs.events, "log": obs.recent_records })),
        other => format!("{{\"error\":\"unknown tool {other}\"}}"),
    }
}

/// Convert the flat strict-schema action into a typed action.
fn parse_action(v: &Value) -> Result<AgentAction, String> {
    let s = |k: &str| {
        v[k].as_str()
            .map(str::to_string)
            .ok_or_else(|| format!("{k} is required for {}", v["type"]))
    };
    let n = |k: &str| {
        v[k].as_f64()
            .ok_or_else(|| format!("{k} is required for {}", v["type"]))
    };
    Ok(match v["type"].as_str().unwrap_or_default() {
        "adjust_order" => AgentAction::AdjustOrder {
            edge_id: s("edgeId")?,
            daily_quantity: n("dailyQuantity")?,
        },
        "switch_supplier" => AgentAction::SwitchSupplier {
            from_edge_id: s("fromEdgeId")?,
            to_edge_id: s("toEdgeId")?,
            daily_quantity: n("dailyQuantity")?,
        },
        "set_safety_stock" => AgentAction::SetSafetyStock {
            node_id: s("nodeId")?,
            days: n("days")?,
        },
        "adjust_production_plan" => AgentAction::AdjustProductionPlan {
            node_id: s("nodeId")?,
            daily_quantity: v["dailyQuantity"].as_f64(),
        },
        "hold" => AgentAction::Hold,
        other => return Err(format!("unknown action type '{other}'")),
    })
}

/// Ask the LLM agent for a decision. The engine validates the result afterwards.
pub async fn decide(
    client: &OpenAiClient,
    obs: &AgentObservation,
) -> Result<ProposedDecision, LlmError> {
    let started = Instant::now();
    let model = client.config.agent_model.clone();
    let instructions = instructions(obs);
    if client.uses_codex() && !client.config.codex_agents {
        return Err(LlmError::Malformed(
            "LLM agents are off for the Codex provider (set CODEX_AGENTS=1 to enable)".into(),
        ));
    }
    if client.uses_codex() {
        return decide_single_shot(client, obs, &model, &instructions, started).await;
    }
    let tools = tools();
    let mut previous: Option<String> = None;
    let mut input = json!([{ "role": "user", "content": opening_message(obs) }]);
    let mut tool_calls = 0u32;
    for turn in 0..MAX_TURNS {
        let force_submit = turn + 1 == MAX_TURNS;
        let tool_choice = if force_submit {
            json!({ "type": "function", "name": "submit_decision" })
        } else {
            json!("required")
        };
        let mut body = client.with_reasoning(json!({
            "model": model,
            "instructions": instructions,
            "input": input,
            "tools": tools,
            "tool_choice": tool_choice,
            "parallel_tool_calls": true,
            "max_output_tokens": 4000,
            "store": true,
        }));
        if let Some(prev) = &previous {
            body["previous_response_id"] = json!(prev);
        }
        let res = client.create_response(&body).await?;
        let calls = res.function_calls();
        if calls.is_empty() {
            return Err(LlmError::Malformed(
                "model returned no function call".into(),
            ));
        }
        let mut outputs = Vec::new();
        for call in calls {
            let args: Value = serde_json::from_str(&call.arguments).map_err(|e| {
                LlmError::Malformed(format!("bad arguments for {}: {e}", call.name))
            })?;
            if call.name == "submit_decision" {
                let parsed: Result<Vec<AgentAction>, String> = args["actions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(parse_action)
                    .collect();
                match parsed {
                    Ok(actions) => {
                        let actions = if actions.is_empty() {
                            vec![AgentAction::Hold]
                        } else {
                            actions
                        };
                        return Ok(ProposedDecision {
                            agent_id: obs.agent.id.clone(),
                            policy: DecisionPolicy::Llm,
                            actions,
                            rationale: args["rationale"].as_str().unwrap_or_default().to_string(),
                            model: Some(model),
                            fallback_reason: None,
                            latency_ms: Some(started.elapsed().as_millis() as u64),
                            tool_calls,
                        });
                    }
                    Err(e) if !force_submit => {
                        outputs.push(json!({ "type": "function_call_output", "call_id": call.call_id,
                            "output": format!("{{\"error\":\"{e}. Fix the action and call submit_decision again.\"}}") }));
                    }
                    Err(e) => return Err(LlmError::Malformed(e)),
                }
            } else {
                tool_calls += 1;
                outputs.push(
                    json!({ "type": "function_call_output", "call_id": call.call_id,
                    "output": run_tool(obs, &call.name, &args) }),
                );
            }
        }
        previous = Some(res.id);
        input = Value::Array(outputs);
    }
    Err(LlmError::Malformed(
        "agent did not submit a decision".into(),
    ))
}

/// Codex has no function calling, so the agent gets everything the tools would return up front
/// and answers once with the `submit_decision` payload. The engine validates it as usual.
async fn decide_single_shot(
    client: &OpenAiClient,
    obs: &AgentObservation,
    model: &str,
    instructions: &str,
    started: Instant,
) -> Result<ProposedDecision, LlmError> {
    let schema = tools()
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["name"] == "submit_decision")
        .map(|t| t["parameters"].clone())
        .unwrap_or(Value::Null);
    let input = format!(
        "{opening}\n\nAlternatives (candidate relations you may switch volume to): {alts}\n\
         Market summary: {market}\nRecent log entries relevant to you: {log}\n\n\
         There are no tools in this mode. Reply with your decision: `actions` and `rationale`. \
         Set the fields an action type does not use to null.",
        opening = opening_message(obs),
        alts = compact(&obs.alternatives),
        market = compact(&obs.market),
        log = compact(&obs.recent_records),
    );
    let (args, _) = client
        .structured(model, instructions, json!(input), "decision", schema, 4000)
        .await?;
    let actions: Vec<AgentAction> = args["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(parse_action)
        .collect::<Result<_, _>>()
        .map_err(LlmError::Malformed)?;
    Ok(ProposedDecision {
        agent_id: obs.agent.id.clone(),
        policy: DecisionPolicy::Llm,
        actions: if actions.is_empty() {
            vec![AgentAction::Hold]
        } else {
            actions
        },
        rationale: args["rationale"].as_str().unwrap_or_default().to_string(),
        model: Some(model.to_string()),
        fallback_reason: None,
        latency_ms: Some(started.elapsed().as_millis() as u64),
        tool_calls: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_flat_actions() {
        let v = json!({ "type": "switch_supplier", "edgeId": null, "fromEdgeId": "a", "toEdgeId": "b",
                        "nodeId": null, "dailyQuantity": 1.5, "days": null });
        assert_eq!(
            parse_action(&v).unwrap(),
            AgentAction::SwitchSupplier {
                from_edge_id: "a".into(),
                to_edge_id: "b".into(),
                daily_quantity: 1.5
            }
        );
        let bad = json!({ "type": "adjust_order", "edgeId": null, "dailyQuantity": 1.0 });
        assert!(parse_action(&bad).is_err());
    }
}

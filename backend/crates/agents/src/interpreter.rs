//! Event Interpreter: natural language -> typed, validated `WorldEvent` proposal.

use cascade_engine::events::validate_event;
use cascade_engine::model::{Sector, TransportMode, World};
use cascade_engine::{
    Direction, EconomicEffect, EffectFilter, EventValidation, Metric, Provenance, TargetType,
    WorldEvent,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::openai::{LlmError, OpenAiClient};

#[derive(Debug, Clone, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InterpretResult {
    pub event: WorldEvent,
    pub validation: EventValidation,
    /// Questions or ambiguities the model could not resolve from the text.
    pub clarifications: Vec<String>,
    pub model: String,
    pub attempts: u32,
}

fn catalogue(world: &World, horizon: u32) -> String {
    let countries: Vec<String> = world
        .countries
        .iter()
        .map(|c| format!("{} ({})", c.id, c.name))
        .collect();
    let nodes: Vec<&str> = world.nodes.iter().map(|n| n.id.as_str()).collect();
    let chokepoints: Vec<String> = world
        .chokepoints
        .iter()
        .map(|c| format!("{} ({})", c.id, c.name))
        .collect();
    let sectors: Vec<&str> = Sector::PRODUCERS.iter().map(|s| s.as_str()).collect();
    let modes: Vec<&str> = TransportMode::ALL.iter().map(|m| m.as_str()).collect();
    format!(
        "Simulation horizon: {horizon} days (tick 0 = {start}). Countries: {countries}. \
         Producing sectors / commodities: {sectors}. Node ids (country:sector): {nodes}. \
         Transport modes: {modes}. Chokepoints: {chokepoints}.",
        start = world.start_date,
        countries = countries.join(", "),
        sectors = sectors.join(", "),
        nodes = nodes.join(", "),
        modes = modes.join(", "),
        chokepoints = chokepoints.join(", "),
    )
}

const INSTRUCTIONS: &str = "You translate a described world event into economic shocks for a supply-chain \
simulation. Output only shocks the engine supports:\n\
- metric production_capacity (targets: sector node ids with optional * wildcard like '*:electronics', or country ids; \
  filter.commodities narrows country targets to sectors), multiplier 0-3 (0.6 = 60% of normal capacity).\n\
- metric demand (households demand; targets: country ids or 'XXX:households'; filter.commodities narrows), multiplier 0-3.\n\
- metric trade_capacity, lead_time (0.5-10), transport_cost (0.5-20) on trade edges selected by: country (with \
  direction exports/imports/both, optional commodities, modes and counterpart countries), transport_mode \
  (targetIds like ['air']; filter.countries = edges touching any of these countries), chokepoint (targetIds like \
  ['suez']), or sector node ids.\n\
Represent wars and conflicts purely as economic shocks. Pick conservative, plausible magnitudes and durations when \
the text does not specify them, and list every such choice in assumptions. Use startTick 5 unless the text implies \
otherwise. Mark provenance hypothetical unless the user says it actually happened (historical) or is in the news \
(reported). Put unresolved ambiguities into clarifications. Use only ids from the catalogue.";

fn schema() -> Value {
    let strs = json!({ "type": "array", "items": { "type": "string" } });
    json!({
        "type": "object",
        "properties": {
            "title": { "type": "string" },
            "description": { "type": "string" },
            "startTick": { "type": "integer" },
            "durationDays": { "type": "integer" },
            "provenance": { "type": "string", "enum": ["hypothetical", "historical", "reported"] },
            "effects": { "type": "array", "items": {
                "type": "object",
                "properties": {
                    "targetType": { "type": "string", "enum": ["sector", "trade_edge", "country", "transport_mode", "chokepoint"] },
                    "targetIds": strs,
                    "metric": { "type": "string", "enum": ["production_capacity", "demand", "trade_capacity", "lead_time", "transport_cost"] },
                    "multiplier": { "type": "number" },
                    "commodities": strs,
                    "modes": { "type": "array", "items": { "type": "string", "enum": ["domestic", "road", "rail", "sea", "air", "pipeline"] } },
                    "countries": strs,
                    "direction": { "type": "string", "enum": ["exports", "imports", "both"] }
                },
                "required": ["targetType", "targetIds", "metric", "multiplier", "commodities", "modes", "countries", "direction"],
                "additionalProperties": false
            }},
            "assumptions": strs,
            "clarifications": strs
        },
        "required": ["title", "description", "startTick", "durationDays", "provenance", "effects", "assumptions", "clarifications"],
        "additionalProperties": false
    })
}

fn slug(text: &str) -> String {
    let s: String = text
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let s: Vec<&str> = s.split('-').filter(|p| !p.is_empty()).take(5).collect();
    if s.is_empty() {
        "custom".into()
    } else {
        s.join("-")
    }
}

fn from<T: serde::de::DeserializeOwned>(x: &Value) -> Result<T, String> {
    serde_json::from_value(x.clone()).map_err(|e| e.to_string())
}

fn to_event(v: &Value) -> Result<(WorldEvent, Vec<String>), String> {
    let mut effects = Vec::new();
    for e in v["effects"].as_array().into_iter().flatten() {
        let target_type: TargetType = from(&e["targetType"])?;
        let metric: Metric = from(&e["metric"])?;
        let modes: Vec<TransportMode> = from(&e["modes"])?;
        let direction: Direction = from(&e["direction"])?;
        effects.push(EconomicEffect {
            target_type,
            target_ids: from(&e["targetIds"])?,
            metric,
            multiplier: e["multiplier"].as_f64().ok_or("multiplier missing")?,
            filter: EffectFilter {
                commodities: from(&e["commodities"])?,
                modes,
                countries: from(&e["countries"])?,
                direction,
            },
        });
    }
    let title = v["title"].as_str().unwrap_or("Custom event").to_string();
    let start = v["startTick"].as_u64().unwrap_or(5) as u32;
    let duration = v["durationDays"].as_u64().unwrap_or(30).max(1) as u32;
    let provenance: Provenance = from(&v["provenance"]).unwrap_or(Provenance::Hypothetical);
    let event = WorldEvent {
        id: format!("evt-{}", slug(&title)),
        title,
        description: v["description"].as_str().unwrap_or_default().to_string(),
        start_tick: start,
        end_tick_exclusive: start + duration,
        effects,
        provenance,
        assumptions: from(&v["assumptions"]).unwrap_or_default(),
        source_urls: vec![],
    };
    Ok((event, from(&v["clarifications"]).unwrap_or_default()))
}

/// Interpret free text. On validation errors the model gets one repair attempt.
pub async fn interpret(
    client: &OpenAiClient,
    world: &World,
    text: &str,
    horizon_days: u32,
) -> Result<InterpretResult, LlmError> {
    let model = client.config.model.clone();
    let catalogue = catalogue(world, horizon_days);
    let mut input = json!([{ "role": "user", "content": format!("{catalogue}\n\nEvent description:\n{text}") }]);
    let mut last: Option<InterpretResult> = None;
    for attempt in 1..=2u32 {
        let (out, _) = client
            .structured(
                &model,
                INSTRUCTIONS,
                input.clone(),
                "world_event",
                schema(),
                3000,
            )
            .await?;
        let (event, clarifications) = to_event(&out).map_err(LlmError::Malformed)?;
        let validation = validate_event(world, &event, horizon_days);
        let ok = validation.valid;
        let result = InterpretResult {
            event,
            validation,
            clarifications,
            model: model.clone(),
            attempts: attempt,
        };
        if ok {
            return Ok(result);
        }
        input = json!([
            { "role": "user", "content": format!("{catalogue}\n\nEvent description:\n{text}") },
            { "role": "assistant", "content": out.to_string() },
            { "role": "user", "content": format!(
                "The engine rejected this proposal: {}. Return a corrected proposal using only valid ids and ranges.",
                result.validation.errors.join("; ")) }
        ]);
        last = Some(result);
    }
    last.ok_or_else(|| LlmError::Malformed("no interpretation".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use cascade_engine::world::synthetic_world;

    #[test]
    fn converts_model_output_into_valid_event() {
        let out = json!({
            "title": "Suez blockage", "description": "", "startTick": 5, "durationDays": 10,
            "provenance": "hypothetical",
            "effects": [{ "targetType": "chokepoint", "targetIds": ["suez"], "metric": "trade_capacity",
                          "multiplier": 0.1, "commodities": [], "modes": [], "countries": [], "direction": "both" }],
            "assumptions": ["10 days"], "clarifications": []
        });
        let (event, _) = to_event(&out).unwrap();
        assert_eq!(event.id, "evt-suez-blockage");
        assert_eq!(event.end_tick_exclusive, 15);
        let v = validate_event(&synthetic_world(), &event, 90);
        assert!(v.valid, "{:?}", v.errors);
        assert!(!v.effects[0].affected_edge_ids.is_empty());
    }
}

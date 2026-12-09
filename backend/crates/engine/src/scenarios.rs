//! Preset scenarios (placeholders for the demo; all hypothetical and editable).

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::events::{
    Direction, EconomicEffect, EffectFilter, Metric, Provenance, TargetType, WorldEvent,
};
use crate::model::{Id, TransportMode};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScenarioPreset {
    pub id: Id,
    pub title: String,
    pub summary: String,
    /// Suggested natural-language prompt that produces a similar event via the interpreter.
    pub prompt: String,
    pub events: Vec<WorldEvent>,
}

fn ids(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_string()).collect()
}

fn effect(
    target_type: TargetType,
    target_ids: &[&str],
    metric: Metric,
    multiplier: f64,
    filter: EffectFilter,
) -> EconomicEffect {
    EconomicEffect {
        target_type,
        target_ids: ids(target_ids),
        metric,
        multiplier,
        filter,
    }
}

const EU: [&str; 4] = ["CZE", "DEU", "FRA", "NLD"];

pub fn pandemic() -> ScenarioPreset {
    ScenarioPreset {
        id: "pandemic-asia-electronics".into(),
        title: "Pandemic in East Asia".into(),
        summary: "Lockdowns cut electronics output in Taiwan and China to 35% for 45 days; Chinese \
                  consumer-goods factories run at 70%. Watch carmakers in Germany and Czechia stall \
                  and Christmas shelves in Europe empty weeks later."
            .into(),
        prompt: "A new pandemic forces lockdowns in Taiwan and China for a month, electronics \
                 factories run at about a third of capacity for six weeks."
            .into(),
        events: vec![WorldEvent {
            id: "evt-pandemic".into(),
            title: "Pandemic lockdowns in Taiwan and China".into(),
            description: "Factory lockdowns in East Asian electronics hubs.".into(),
            start_tick: 5,
            end_tick_exclusive: 50,
            effects: vec![
                effect(TargetType::Country, &["TWN", "CHN"], Metric::ProductionCapacity, 0.35, EffectFilter {
                    commodities: ids(&["electronics"]),
                    ..EffectFilter::default()
                }),
                effect(TargetType::Sector, &["CHN:consumer_goods"], Metric::ProductionCapacity, 0.7, EffectFilter::default()),
            ],
            provenance: Provenance::Hypothetical,
            assumptions: vec![
                "Capacity drop to 35% is a user-set scenario, not a forecast.".into(),
                "Duration of 45 days, starting on day 5.".into(),
            ],
            source_urls: vec![],
        }],
    }
}

pub fn war() -> ScenarioPreset {
    ScenarioPreset {
        id: "war-russia-energy".into(),
        title: "Regional war: Russian energy and metals cut off".into(),
        summary: "Exports of Russian energy and metals fall to 10% for 75 days, Black Sea shipping \
                  through the Bosporus is restricted and Russian energy output drops. Europe scrambles \
                  for LNG and metals from elsewhere."
            .into(),
        prompt: "A regional war breaks out; sanctions and damaged pipelines cut Russian energy and \
                 metal exports by 90% for two and a half months, Black Sea shipping is disrupted."
            .into(),
        events: vec![WorldEvent {
            id: "evt-war".into(),
            title: "Regional war and sanctions".into(),
            description: "Economic consequences only; no military simulation.".into(),
            start_tick: 5,
            end_tick_exclusive: 80,
            effects: vec![
                effect(TargetType::Country, &["RUS"], Metric::TradeCapacity, 0.1, EffectFilter {
                    commodities: ids(&["energy", "metals"]),
                    direction: Direction::Exports,
                    ..EffectFilter::default()
                }),
                effect(TargetType::Chokepoint, &["bosporus"], Metric::TradeCapacity, 0.5, EffectFilter::default()),
                effect(TargetType::Chokepoint, &["bosporus"], Metric::LeadTime, 1.5, EffectFilter::default()),
                effect(TargetType::Sector, &["RUS:energy"], Metric::ProductionCapacity, 0.85, EffectFilter::default()),
            ],
            provenance: Provenance::Hypothetical,
            assumptions: vec![
                "Export capacity at 10% reflects sanctions plus infrastructure damage (assumption).".into(),
                "Conflicts are represented purely as economic shocks.".into(),
            ],
            source_urls: vec![],
        }],
    }
}

pub fn aviation() -> ScenarioPreset {
    ScenarioPreset {
        id: "aviation-eu-airspace".into(),
        title: "European airspace closure and air cargo crunch".into(),
        summary: "A volcanic ash cloud closes European airspace for 30 days: air freight to and from \
                  Germany, France, the Netherlands and Czechia almost stops. Worldwide air cargo loses \
                  half its capacity to rerouting and is slower and pricier. Air-dependent electronics \
                  inputs run short first; Czech and French carmakers lose about a third of output, \
                  and the demand drop ripples back to Asian metals and energy suppliers."
            .into(),
        prompt: "A volcanic eruption closes European airspace for a month; almost no cargo flights \
                 to Germany, France, the Netherlands and Czechia, global air freight is slower and more expensive."
            .into(),
        events: vec![WorldEvent {
            id: "evt-airspace".into(),
            title: "Volcanic ash closes European airspace".into(),
            description: "Air freight grounded in Europe, rerouted elsewhere.".into(),
            start_tick: 5,
            end_tick_exclusive: 35,
            effects: vec![
                effect(TargetType::TransportMode, &["air"], Metric::TradeCapacity, 0.04, EffectFilter {
                    countries: ids(&EU),
                    ..EffectFilter::default()
                }),
                effect(TargetType::TransportMode, &["air"], Metric::TradeCapacity, 0.5, EffectFilter::default()),
                effect(TargetType::TransportMode, &["air"], Metric::LeadTime, 1.5, EffectFilter::default()),
                effect(TargetType::TransportMode, &["air"], Metric::TransportCost, 1.8, EffectFilter::default()),
                effect(TargetType::Country, &EU, Metric::LeadTime, 1.2, EffectFilter {
                    modes: vec![TransportMode::Road],
                    direction: Direction::Imports,
                    ..EffectFilter::default()
                }),
            ],
            provenance: Provenance::Hypothetical,
            assumptions: vec![
                "Air cargo capacity in the four EU economies drops to 2% (0.04 x 0.5 global), elsewhere to 50% (assumption).".into(),
                "Road congestion from diverted cargo adds 20% to intra-EU lead times (assumption).".into(),
            ],
            source_urls: vec![],
        }],
    }
}

pub fn presets() -> Vec<ScenarioPreset> {
    vec![pandemic(), war(), aviation()]
}

pub fn preset(id: &str) -> Option<ScenarioPreset> {
    presets().into_iter().find(|p| p.id == id)
}

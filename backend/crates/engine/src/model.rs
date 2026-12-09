//! Static world model: countries, sectors, commodities and the trade graph.
//!
//! The world is a directed weighted graph. Nodes are `country:sector` pairs
//! (for example `TWN:electronics`), edges are supplier → buyer trade relations
//! for one commodity over one transport mode.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use utoipa::ToSchema;

pub type Id = String;
pub type CommodityId = String;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Sector {
    Energy,
    Metals,
    Electronics,
    Automotive,
    Agrifood,
    ConsumerGoods,
    /// Final consumers. Households have final demand and no output.
    Households,
}

impl Sector {
    pub const PRODUCERS: [Self; 6] = [
        Self::Energy,
        Self::Metals,
        Self::Electronics,
        Self::Automotive,
        Self::Agrifood,
        Self::ConsumerGoods,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Energy => "energy",
            Self::Metals => "metals",
            Self::Electronics => "electronics",
            Self::Automotive => "automotive",
            Self::Agrifood => "agrifood",
            Self::ConsumerGoods => "consumer_goods",
            Self::Households => "households",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        [Self::Households]
            .into_iter()
            .chain(Self::PRODUCERS)
            .find(|x| x.as_str() == s)
    }

    /// The commodity a producer sector outputs. Commodity ids equal sector ids.
    pub const fn output_commodity(self) -> Option<&'static str> {
        match self {
            Self::Households => None,
            other => Some(other.as_str()),
        }
    }
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum TransportMode {
    /// Within one country.
    Domestic,
    Road,
    Rail,
    Sea,
    Air,
    Pipeline,
}

impl TransportMode {
    pub const ALL: [Self; 6] = [
        Self::Domestic,
        Self::Road,
        Self::Rail,
        Self::Sea,
        Self::Air,
        Self::Pipeline,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Domestic => "domestic",
            Self::Road => "road",
            Self::Rail => "rail",
            Self::Sea => "sea",
            Self::Air => "air",
            Self::Pipeline => "pipeline",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.as_str() == s)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Country {
    /// ISO 3166-1 alpha-3, or `ROW` for the aggregated rest of the world.
    pub id: Id,
    pub name: String,
    pub region: String,
    pub lat: f64,
    pub lon: f64,
    pub population_millions: f64,
    /// Relative economic size used to scale final demand (synthetic).
    pub economic_weight: f64,
    /// True for aggregate regions such as `ROW`.
    pub is_aggregate: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Commodity {
    pub id: CommodityId,
    pub name: String,
    pub unit: String,
    /// Reference price. Prices in frames are relative indices against this (1.0 = baseline).
    pub baseline_price: f64,
}

/// A maritime chokepoint that sea routes pass through. Useful for blockades and for drawing routes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Chokepoint {
    pub id: Id,
    pub name: String,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SectorNode {
    /// `COUNTRY:sector`, e.g. `TWN:electronics`.
    pub id: Id,
    pub country_id: Id,
    pub sector: Sector,
    pub output_commodity: Option<CommodityId>,
    pub baseline_daily_output: f64,
    pub max_daily_capacity: f64,
    /// Units of input commodity required per unit of output (Leontief coefficients).
    pub input_requirements: BTreeMap<CommodityId, f64>,
    /// Baseline daily final demand per commodity (households only).
    pub final_demand: BTreeMap<CommodityId, f64>,
    pub initial_inventory: BTreeMap<CommodityId, f64>,
    /// Target days of input cover the default ordering policy aims for.
    pub safety_stock_days: f64,
}

impl SectorNode {
    pub fn is_household(&self) -> bool {
        self.sector == Sector::Households
    }

    /// Daily baseline use of each input commodity (intermediate or final).
    pub fn baseline_input_use(&self) -> BTreeMap<CommodityId, f64> {
        if self.is_household() {
            self.final_demand.clone()
        } else {
            self.input_requirements
                .iter()
                .map(|(c, coef)| (c.clone(), coef * self.baseline_daily_output))
                .collect()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TradeEdge {
    pub id: Id,
    pub supplier_id: Id,
    pub buyer_id: Id,
    pub commodity_id: CommodityId,
    pub mode: TransportMode,
    pub baseline_daily_flow: f64,
    pub daily_capacity: f64,
    pub lead_time_days: u32,
    /// Transport cost per unit, as a fraction of the commodity's reference price.
    pub unit_transport_cost: f64,
    /// Active at the start. Disabled edges are candidate relations agents may switch to.
    pub enabled: bool,
    pub distance_km: f64,
    /// Chokepoints this sea route passes through, in travel order.
    pub chokepoints: Vec<Id>,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AgentKind {
    Manufacturer,
    Supplier,
    Retailer,
    Logistics,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AgentSpec {
    pub id: Id,
    pub name: String,
    pub kind: AgentKind,
    pub controlled_node_ids: Vec<Id>,
    pub objectives: Vec<String>,
    pub decision_interval_ticks: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct World {
    pub id: Id,
    pub name: String,
    pub version: String,
    pub description: String,
    /// True when the data is synthetic and must not be mistaken for the real economy.
    pub synthetic: bool,
    /// Calendar date of tick 0 (ISO 8601).
    pub start_date: String,
    pub countries: Vec<Country>,
    pub commodities: Vec<Commodity>,
    pub chokepoints: Vec<Chokepoint>,
    /// Sorted by id.
    pub nodes: Vec<SectorNode>,
    /// Sorted by id.
    pub edges: Vec<TradeEdge>,
    pub agents: Vec<AgentSpec>,
    /// Provenance and method notes for every parameter family.
    pub data_notes: Vec<String>,
}

impl World {
    pub fn node(&self, id: &str) -> Option<&SectorNode> {
        self.nodes
            .binary_search_by(|n| n.id.as_str().cmp(id))
            .ok()
            .map(|i| &self.nodes[i])
    }

    pub fn edge(&self, id: &str) -> Option<&TradeEdge> {
        self.edges
            .binary_search_by(|e| e.id.as_str().cmp(id))
            .ok()
            .map(|i| &self.edges[i])
    }

    pub fn country(&self, id: &str) -> Option<&Country> {
        self.countries.iter().find(|c| c.id == id)
    }

    pub fn agent(&self, id: &str) -> Option<&AgentSpec> {
        self.agents.iter().find(|a| a.id == id)
    }
}

/// `start` (ISO date `YYYY-MM-DD`) plus `days`, as an ISO date.
pub fn add_days(start: &str, days: u32) -> Option<String> {
    let date: jiff::civil::Date = start.parse().ok()?;
    date.checked_add(jiff::Span::new().days(i64::from(days)))
        .ok()
        .map(|d| d.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn add_days_crosses_months() {
        assert_eq!(
            super::add_days("2026-10-01", 90).as_deref(),
            Some("2026-12-30")
        );
        assert_eq!(super::add_days("bad", 1), None);
    }
}

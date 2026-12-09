//! The local slice of world state an agent may perceive.
//!
//! Agents do not see the internal state of every other actor: only their own nodes, their
//! inbound relations, candidate alternatives, public market signals and relevant events.

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::metrics::{CommodityFrame, Indicators, NodeStatus};
use crate::model::{AgentSpec, Id, Sector, TransportMode};
use crate::records::SimulationRecord;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObservedInput {
    pub commodity: Id,
    pub inventory: f64,
    pub expected_daily_use: f64,
    pub coverage_days: Option<f64>,
    pub in_transit: f64,
    /// Received over all inbound edges this tick.
    pub ordered_last_tick: f64,
    pub dispatched_to_me_last_tick: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObservedNode {
    pub id: Id,
    pub sector: Sector,
    pub country_id: Id,
    pub status: NodeStatus,
    pub production: f64,
    pub baseline_output: f64,
    pub effective_capacity: f64,
    pub max_capacity: f64,
    pub production_plan_override: Option<f64>,
    pub default_safety_stock_days: f64,
    pub limited_by: Option<String>,
    pub safety_stock_days: f64,
    pub price: f64,
    pub orders_received: f64,
    pub dispatched: f64,
    /// Households: final demand fulfilment.
    pub fulfillment: Option<f64>,
    pub inputs: Vec<ObservedInput>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObservedEdge {
    pub id: Id,
    pub buyer_id: Id,
    pub supplier_id: Id,
    pub supplier_country: Id,
    pub commodity: Id,
    pub mode: TransportMode,
    pub enabled: bool,
    pub baseline_flow: f64,
    pub target_flow: f64,
    pub ordered: f64,
    pub delivered_dispatch: f64,
    /// dispatched / ordered last tick.
    pub fill_ratio: Option<f64>,
    pub base_capacity: f64,
    pub effective_capacity: f64,
    /// How much more planned volume this edge could take (`base_capacity - target_flow`).
    pub headroom: f64,
    pub lead_time_days: u32,
    pub unit_transport_cost: f64,
    pub disrupted: bool,
    pub supplier_status: NodeStatus,
    pub supplier_price: f64,
    /// Supplier capacity not used by current production.
    pub supplier_spare_capacity: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObservedEvent {
    pub id: Id,
    pub title: String,
    pub start_tick: u32,
    pub end_tick_exclusive: u32,
    pub active: bool,
    /// The event touches one of my nodes, inbound edges or their suppliers.
    pub affects_me: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AgentObservation {
    pub agent: AgentSpec,
    pub tick: u32,
    pub date: String,
    pub nodes: Vec<ObservedNode>,
    /// Enabled inbound edges of controlled nodes.
    pub inbound: Vec<ObservedEdge>,
    /// Disabled candidate relations into controlled nodes.
    pub alternatives: Vec<ObservedEdge>,
    pub market: Vec<CommodityFrame>,
    pub global: Indicators,
    pub events: Vec<ObservedEvent>,
    pub recent_records: Vec<SimulationRecord>,
}

//! Per-tick frames (snapshots) and indicators.
//!
//! Ratios whose denominator is zero are `None` (serialised as `null`), never `NaN`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::model::Id;

#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Serialize,
    Deserialize,
    TS,
    ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum NodeStatus {
    #[default]
    Ok,
    Warning,
    Critical,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Indicators {
    /// Fulfilled / requested household final demand (value-weighted).
    pub demand_fulfillment: Option<f64>,
    /// Production / baseline production (value-weighted).
    pub production_index: Option<f64>,
    /// Consumer price index across households (1.0 = baseline).
    pub price_index: Option<f64>,
    /// Aggregate days of input cover held by producers.
    pub inventory_coverage_days: Option<f64>,
    /// International shipped volume / baseline international flow.
    pub trade_volume_index: Option<f64>,
    /// International transport cost / baseline transport cost.
    pub logistics_cost_index: Option<f64>,
    pub unmet_demand: f64,
    pub cumulative_unmet_demand: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NodeFrame {
    pub id: Id,
    pub status: NodeStatus,
    pub production: f64,
    pub effective_capacity: f64,
    pub production_index: Option<f64>,
    /// What capped production: `capacity`, `input:<commodity>` or `null`.
    pub limited_by: Option<String>,
    /// Output price index (producers); 1.0 = baseline.
    pub price: f64,
    /// Orders received from buyers this tick.
    pub requested: f64,
    pub dispatched: f64,
    /// Producers: dispatched / requested. Households: final demand fulfilment.
    pub fulfillment: Option<f64>,
    pub safety_stock_days: f64,
    pub inventory: BTreeMap<Id, f64>,
    pub coverage_days: BTreeMap<Id, f64>,
    /// Households only: requested and fulfilled final demand per commodity.
    #[serde(skip_serializing_if = "BTreeMap::is_empty", default)]
    pub demand_requested: BTreeMap<Id, f64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty", default)]
    pub demand_fulfilled: BTreeMap<Id, f64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty", default)]
    pub consumer_prices: BTreeMap<Id, f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EdgeFrame {
    pub id: Id,
    pub enabled: bool,
    /// Planned daily volume (order split weight).
    pub target_flow: f64,
    pub ordered: f64,
    /// Volume dispatched this tick.
    pub flow: f64,
    /// flow / baseline flow; `null` for relations with no baseline flow.
    pub flow_index: Option<f64>,
    pub effective_capacity: f64,
    pub in_transit: f64,
    pub lead_time_days: u32,
    /// True when an active event changes this edge's capacity, lead time or cost.
    pub disrupted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CountryFrame {
    pub id: Id,
    pub status: NodeStatus,
    pub demand_fulfillment: Option<f64>,
    pub production_index: Option<f64>,
    pub price_index: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommodityFrame {
    pub id: Id,
    /// Producer price index (1.0 = baseline).
    pub price_index: Option<f64>,
    /// Household fulfilment for this commodity.
    pub fulfillment: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Frame {
    pub tick: u32,
    pub date: String,
    pub indicators: Indicators,
    pub countries: Vec<CountryFrame>,
    pub commodities: Vec<CommodityFrame>,
    pub nodes: Vec<NodeFrame>,
    /// Enabled edges and edges with goods still in transit.
    pub edges: Vec<EdgeFrame>,
    pub active_event_ids: Vec<Id>,
    /// Records created during this tick.
    pub record_ids: Vec<Id>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunSummary {
    pub ticks: u32,
    pub min_demand_fulfillment: Option<f64>,
    pub min_demand_fulfillment_tick: Option<u32>,
    pub max_price_index: Option<f64>,
    pub max_price_index_tick: Option<u32>,
    pub min_production_index: Option<f64>,
    pub cumulative_unmet_demand: f64,
    pub avg_logistics_cost_index: Option<f64>,
    /// First tick where demand fulfilment dropped below the recovery threshold.
    pub first_impact_tick: Option<u32>,
    /// First tick after the impact where fulfilment is back above the threshold for good.
    pub recovery_tick: Option<u32>,
    /// Days from first impact to recovery.
    pub recovery_time_days: Option<u32>,
    pub recovery_threshold: f64,
    pub final_indicators: Indicators,
}

pub(crate) fn ratio(num: f64, den: f64) -> Option<f64> {
    (den.abs() > 1e-12 && num.is_finite()).then(|| num / den)
}

/// Summarise a run. `threshold` is the share of baseline demand fulfilment considered recovered.
pub fn summarize(frames: &[Frame], threshold: f64) -> RunSummary {
    let mut s = RunSummary {
        recovery_threshold: threshold,
        ..RunSummary::default()
    };
    let Some(last) = frames.last() else { return s };
    s.ticks = last.tick;
    s.final_indicators = last.indicators.clone();
    s.cumulative_unmet_demand = last.indicators.cumulative_unmet_demand;
    let mut cost_sum = 0.0;
    let mut cost_n = 0u32;
    for f in frames {
        let i = &f.indicators;
        if let Some(d) = i.demand_fulfillment {
            if s.min_demand_fulfillment.is_none_or(|m| d < m) {
                s.min_demand_fulfillment = Some(d);
                s.min_demand_fulfillment_tick = Some(f.tick);
            }
            if d < threshold && s.first_impact_tick.is_none() {
                s.first_impact_tick = Some(f.tick);
            }
        }
        if let Some(p) = i.price_index
            && s.max_price_index.is_none_or(|m| p > m)
        {
            s.max_price_index = Some(p);
            s.max_price_index_tick = Some(f.tick);
        }
        if let Some(p) = i.production_index
            && s.min_production_index.is_none_or(|m| p < m)
        {
            s.min_production_index = Some(p);
        }
        if let Some(c) = i.logistics_cost_index {
            cost_sum += c;
            cost_n += 1;
        }
    }
    s.avg_logistics_cost_index = ratio(cost_sum, f64::from(cost_n));
    if let Some(impact) = s.first_impact_tick {
        // Recovery: the earliest tick after which fulfilment never drops below threshold again.
        let mut candidate: Option<u32> = None;
        for f in frames.iter().filter(|f| f.tick > impact) {
            match f.indicators.demand_fulfillment {
                Some(d) if d >= threshold => {
                    candidate.get_or_insert(f.tick);
                }
                _ => candidate = None,
            }
        }
        s.recovery_tick = candidate;
        s.recovery_time_days = candidate.map(|r| r - impact);
    }
    s
}

/// SHA-256 over the canonical JSON of all frames. Used to verify bit-identical replays.
pub fn frames_digest(frames: &[Frame]) -> String {
    let mut h = Sha256::new();
    for f in frames {
        h.update(serde_json::to_vec(f).expect("frames serialize"));
    }
    hex::encode(h.finalize())
}

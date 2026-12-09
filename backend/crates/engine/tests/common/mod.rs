//! Shared helpers for engine integration tests.

#![allow(dead_code)]

use std::sync::Arc;

use cascade_engine::world::synthetic_world;
use cascade_engine::{Frame, World};

pub fn world() -> Arc<World> {
    Arc::new(synthetic_world())
}

pub fn close(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

fn finite(x: f64, what: &str, tick: u32) {
    assert!(x.is_finite(), "tick {tick}: {what} is not finite ({x})");
}

fn finite_opt(x: Option<f64>, what: &str, tick: u32) {
    if let Some(v) = x {
        finite(v, what, tick);
    }
}

/// Assert every number in a frame is finite and no inventory or flow is negative.
pub fn assert_frame_sane(f: &Frame) {
    let t = f.tick;
    let i = &f.indicators;
    for (name, v) in [
        ("demandFulfillment", i.demand_fulfillment),
        ("productionIndex", i.production_index),
        ("priceIndex", i.price_index),
        ("inventoryCoverageDays", i.inventory_coverage_days),
        ("tradeVolumeIndex", i.trade_volume_index),
        ("logisticsCostIndex", i.logistics_cost_index),
    ] {
        finite_opt(v, name, t);
    }
    finite(i.unmet_demand, "unmetDemand", t);
    finite(i.cumulative_unmet_demand, "cumulativeUnmetDemand", t);
    assert!(i.unmet_demand >= -1e-9, "tick {t}: negative unmet demand");
    for c in &f.countries {
        finite_opt(c.demand_fulfillment, &c.id, t);
        finite_opt(c.production_index, &c.id, t);
        finite_opt(c.price_index, &c.id, t);
    }
    for c in &f.commodities {
        finite_opt(c.price_index, &c.id, t);
        finite_opt(c.fulfillment, &c.id, t);
    }
    for n in &f.nodes {
        for (what, v) in [
            ("production", n.production),
            ("effectiveCapacity", n.effective_capacity),
            ("price", n.price),
            ("requested", n.requested),
            ("dispatched", n.dispatched),
            ("safetyStockDays", n.safety_stock_days),
        ] {
            finite(v, &format!("{} {what}", n.id), t);
            assert!(v >= -1e-9, "tick {t}: {} {what} negative ({v})", n.id);
        }
        finite_opt(n.production_index, &n.id, t);
        finite_opt(n.fulfillment, &n.id, t);
        for (c, v) in n
            .inventory
            .iter()
            .chain(&n.coverage_days)
            .chain(&n.demand_requested)
            .chain(&n.demand_fulfilled)
            .chain(&n.consumer_prices)
        {
            finite(*v, &format!("{} {c}", n.id), t);
            assert!(*v >= -1e-9, "tick {t}: {} {c} negative ({v})", n.id);
        }
    }
    for e in &f.edges {
        for (what, v) in [
            ("targetFlow", e.target_flow),
            ("ordered", e.ordered),
            ("flow", e.flow),
            ("effectiveCapacity", e.effective_capacity),
            ("inTransit", e.in_transit),
        ] {
            finite(v, &format!("{} {what}", e.id), t);
            assert!(v >= -1e-9, "tick {t}: {} {what} negative ({v})", e.id);
        }
        finite_opt(e.flow_index, &e.id, t);
        assert!(e.lead_time_days >= 1, "tick {t}: {} lead time < 1", e.id);
    }
}

/// [`assert_frame_sane`] plus a JSON round-trip (`serde_json` would silently turn NaN into null).
pub fn assert_frame_sane_json(f: &Frame) {
    assert_frame_sane(f);
    let json = serde_json::to_string(f).expect("frame serialises");
    let back: Frame = serde_json::from_str(&json).expect("frame deserialises");
    assert_eq!(back.tick, f.tick);
}

/// Frame JSON without per-tick record ids (record numbering shifts when decisions are logged).
pub fn frame_state(f: &Frame) -> serde_json::Value {
    let mut v = serde_json::to_value(f).expect("frame serialises");
    v["recordIds"] = serde_json::Value::Null;
    v
}

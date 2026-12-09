//! Exogenous events (economic shocks), their validation and resolution to graph entities.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use utoipa::ToSchema;

use crate::model::{Id, Sector, TransportMode, World};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Provenance {
    Hypothetical,
    Historical,
    Reported,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum TargetType {
    /// Node ids; `*` matches any segment, e.g. `*:electronics` or `TWN:*`.
    Sector,
    TradeEdge,
    Country,
    /// Mode names, e.g. `air`.
    TransportMode,
    /// Chokepoint ids, e.g. `suez`.
    Chokepoint,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Metric {
    ProductionCapacity,
    Demand,
    TradeCapacity,
    LeadTime,
    TransportCost,
}

impl Metric {
    pub const fn is_trade(self) -> bool {
        matches!(
            self,
            Self::TradeCapacity | Self::LeadTime | Self::TransportCost
        )
    }

    /// Allowed multiplier range, also used to clamp combined multipliers.
    pub const fn range(self) -> (f64, f64) {
        match self {
            Self::ProductionCapacity | Self::Demand | Self::TradeCapacity => (0.0, 3.0),
            Self::LeadTime => (0.5, 10.0),
            Self::TransportCost => (0.5, 20.0),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum Direction {
    Exports,
    Imports,
    #[default]
    Both,
}

/// Optional narrowing of an effect. Empty lists mean "no restriction".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct EffectFilter {
    /// Only these commodities (output commodity for nodes, traded commodity for edges).
    pub commodities: Vec<Id>,
    /// Only edges using these modes.
    pub modes: Vec<TransportMode>,
    /// For trade metrics: only edges whose counterpart (or, for mode/chokepoint targets,
    /// either end) is in one of these countries.
    pub countries: Vec<Id>,
    /// For country/sector targets with trade metrics: exports, imports or both.
    pub direction: Direction,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EconomicEffect {
    pub target_type: TargetType,
    pub target_ids: Vec<Id>,
    pub metric: Metric,
    pub multiplier: f64,
    #[serde(default)]
    pub filter: EffectFilter,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WorldEvent {
    pub id: Id,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub start_tick: u32,
    pub end_tick_exclusive: u32,
    pub effects: Vec<EconomicEffect>,
    pub provenance: Provenance,
    /// Parameters not backed by input or data, shown to the user as simulation assumptions.
    #[serde(default)]
    pub assumptions: Vec<String>,
    #[serde(default)]
    pub source_urls: Vec<String>,
}

impl WorldEvent {
    pub const fn is_active(&self, tick: u32) -> bool {
        self.start_tick <= tick && tick < self.end_tick_exclusive
    }
}

/// Entities an effect resolves to.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Resolved {
    pub nodes: BTreeSet<usize>,
    pub edges: BTreeSet<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EffectPreview {
    pub index: usize,
    pub metric: Metric,
    pub multiplier: f64,
    pub affected_node_ids: Vec<Id>,
    pub affected_edge_ids: Vec<Id>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS, ToSchema)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EventValidation {
    pub valid: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub effects: Vec<EffectPreview>,
    pub affected_country_ids: Vec<Id>,
}

fn segment_match(pattern: &str, value: &str) -> bool {
    pattern == "*" || pattern.eq_ignore_ascii_case(value)
}

fn node_matches(pattern: &str, node_id: &str) -> bool {
    match (pattern.split_once(':'), node_id.split_once(':')) {
        (Some((pc, ps)), Some((nc, ns))) => segment_match(pc, nc) && segment_match(ps, ns),
        _ => pattern == node_id,
    }
}

/// Resolve an effect to node and edge indices of `world`. Errors describe unknown ids or
/// unsupported target/metric combinations.
pub fn resolve(world: &World, effect: &EconomicEffect) -> Result<Resolved, String> {
    let f = &effect.filter;
    let mut out = Resolved::default();
    let commodity_ok = |c: &str| f.commodities.is_empty() || f.commodities.iter().any(|x| x == c);
    let mode_ok = |m: TransportMode| f.modes.is_empty() || f.modes.contains(&m);
    let country_of = |node_id: &str| node_id.split_once(':').map_or("", |(c, _)| c).to_string();

    for c in &f.commodities {
        if !world.commodities.iter().any(|x| &x.id == c) {
            return Err(format!("unknown commodity '{c}' in filter"));
        }
    }
    for c in &f.countries {
        if world.country(c).is_none() {
            return Err(format!("unknown country '{c}' in filter"));
        }
    }
    if effect.target_ids.is_empty() {
        return Err("effect has no targetIds".into());
    }

    // Seed nodes for sector/country targets.
    let mut anchor_nodes: BTreeSet<usize> = BTreeSet::new();
    match effect.target_type {
        TargetType::Sector => {
            for pat in &effect.target_ids {
                let before = anchor_nodes.len();
                for (i, n) in world.nodes.iter().enumerate() {
                    if node_matches(pat, &n.id) {
                        anchor_nodes.insert(i);
                    }
                }
                if anchor_nodes.len() == before {
                    return Err(format!("sector target '{pat}' matches no node"));
                }
            }
        }
        TargetType::Country => {
            for id in &effect.target_ids {
                if world.country(id).is_none() {
                    return Err(format!("unknown country '{id}'"));
                }
                for (i, n) in world.nodes.iter().enumerate() {
                    if &n.country_id == id {
                        anchor_nodes.insert(i);
                    }
                }
            }
        }
        TargetType::TradeEdge | TargetType::TransportMode | TargetType::Chokepoint => {
            if !effect.metric.is_trade() {
                return Err(format!(
                    "metric {:?} is not supported for target type {:?}",
                    effect.metric, effect.target_type
                ));
            }
        }
    }

    match effect.metric {
        Metric::ProductionCapacity => {
            for i in anchor_nodes {
                let n = &world.nodes[i];
                if let Some(c) = &n.output_commodity
                    && commodity_ok(c)
                {
                    out.nodes.insert(i);
                }
            }
        }
        Metric::Demand => {
            for i in anchor_nodes {
                if world.nodes[i].sector == Sector::Households {
                    out.nodes.insert(i);
                }
            }
        }
        Metric::TradeCapacity | Metric::LeadTime | Metric::TransportCost => {
            match effect.target_type {
                TargetType::Sector | TargetType::Country => {
                    let ids: BTreeSet<&str> = anchor_nodes
                        .iter()
                        .map(|i| world.nodes[*i].id.as_str())
                        .collect();
                    for (i, e) in world.edges.iter().enumerate() {
                        let exports = ids.contains(e.supplier_id.as_str());
                        let imports = ids.contains(e.buyer_id.as_str());
                        let dir_ok = match f.direction {
                            Direction::Exports => exports,
                            Direction::Imports => imports,
                            Direction::Both => exports || imports,
                        };
                        // Domestic edges inside a targeted country only count for `Both`.
                        if !dir_ok || !commodity_ok(&e.commodity_id) || !mode_ok(e.mode) {
                            continue;
                        }
                        let counterpart = if exports {
                            country_of(&e.buyer_id)
                        } else {
                            country_of(&e.supplier_id)
                        };
                        if !f.countries.is_empty() && !f.countries.contains(&counterpart) {
                            continue;
                        }
                        out.edges.insert(i);
                    }
                }
                TargetType::TradeEdge => {
                    for id in &effect.target_ids {
                        let idx = world
                            .edges
                            .binary_search_by(|e| e.id.as_str().cmp(id))
                            .map_err(|_| format!("unknown trade edge '{id}'"))?;
                        out.edges.insert(idx);
                    }
                }
                TargetType::TransportMode | TargetType::Chokepoint => {
                    let mut modes = Vec::new();
                    if effect.target_type == TargetType::TransportMode {
                        for id in &effect.target_ids {
                            modes.push(
                                TransportMode::parse(id)
                                    .ok_or_else(|| format!("unknown transport mode '{id}'"))?,
                            );
                        }
                    } else {
                        for id in &effect.target_ids {
                            if !world.chokepoints.iter().any(|c| &c.id == id) {
                                return Err(format!("unknown chokepoint '{id}'"));
                            }
                        }
                    }
                    for (i, e) in world.edges.iter().enumerate() {
                        let hit = if effect.target_type == TargetType::TransportMode {
                            modes.contains(&e.mode)
                        } else {
                            e.chokepoints.iter().any(|c| effect.target_ids.contains(c))
                        };
                        if !hit || !commodity_ok(&e.commodity_id) || !mode_ok(e.mode) {
                            continue;
                        }
                        let ends = [country_of(&e.supplier_id), country_of(&e.buyer_id)];
                        if !f.countries.is_empty() && !ends.iter().any(|c| f.countries.contains(c))
                        {
                            continue;
                        }
                        out.edges.insert(i);
                    }
                }
            }
        }
    }
    Ok(out)
}

/// Validate an event against a world and horizon, and preview affected entities.
pub fn validate_event(world: &World, event: &WorldEvent, horizon_days: u32) -> EventValidation {
    let mut v = EventValidation {
        valid: true,
        ..EventValidation::default()
    };
    let mut countries: BTreeSet<Id> = BTreeSet::new();
    if event.id.trim().is_empty() {
        v.errors.push("event id must not be empty".into());
    }
    if event.end_tick_exclusive <= event.start_tick {
        v.errors
            .push("endTickExclusive must be greater than startTick".into());
    }
    if event.start_tick >= horizon_days {
        v.errors.push(format!(
            "startTick {} is beyond the horizon of {horizon_days} days",
            event.start_tick
        ));
    } else if event.end_tick_exclusive > horizon_days + 1 {
        v.warnings
            .push("event extends beyond the simulation horizon".into());
    }
    if event.effects.is_empty() {
        v.errors.push("event has no effects".into());
    }
    for (index, effect) in event.effects.iter().enumerate() {
        let (lo, hi) = effect.metric.range();
        if !effect.multiplier.is_finite() || effect.multiplier < lo || effect.multiplier > hi {
            v.errors.push(format!(
                "effect {index}: multiplier {} outside allowed range [{lo}, {hi}] for {:?}",
                effect.multiplier, effect.metric
            ));
        }
        match resolve(world, effect) {
            Ok(r) => {
                if r.nodes.is_empty() && r.edges.is_empty() {
                    v.warnings
                        .push(format!("effect {index}: resolves to no entities"));
                }
                for &i in &r.nodes {
                    countries.insert(world.nodes[i].country_id.clone());
                }
                for &i in &r.edges {
                    let e = &world.edges[i];
                    if e.enabled {
                        for id in [&e.supplier_id, &e.buyer_id] {
                            if let Some((c, _)) = id.split_once(':') {
                                countries.insert(c.to_string());
                            }
                        }
                    }
                }
                v.effects.push(EffectPreview {
                    index,
                    metric: effect.metric,
                    multiplier: effect.multiplier,
                    affected_node_ids: r.nodes.iter().map(|&i| world.nodes[i].id.clone()).collect(),
                    affected_edge_ids: r.edges.iter().map(|&i| world.edges[i].id.clone()).collect(),
                });
            }
            Err(e) => v.errors.push(format!("effect {index}: {e}")),
        }
    }
    v.affected_country_ids = countries.into_iter().collect();
    v.valid = v.errors.is_empty();
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::synthetic_world;

    fn effect(target_type: TargetType, ids: &[&str], metric: Metric) -> EconomicEffect {
        EconomicEffect {
            target_type,
            target_ids: ids.iter().map(|s| (*s).to_string()).collect(),
            metric,
            multiplier: 0.5,
            filter: EffectFilter::default(),
        }
    }

    #[test]
    fn wildcard_sector_matches_all_electronics() {
        let w = synthetic_world();
        let r = resolve(
            &w,
            &effect(
                TargetType::Sector,
                &["*:electronics"],
                Metric::ProductionCapacity,
            ),
        )
        .unwrap();
        assert!(r.nodes.len() >= 5);
        assert!(
            r.nodes
                .iter()
                .all(|&i| w.nodes[i].sector == Sector::Electronics)
        );
    }

    #[test]
    fn unknown_ids_are_rejected() {
        let w = synthetic_world();
        assert!(resolve(&w, &effect(TargetType::Country, &["XXX"], Metric::Demand)).is_err());
        assert!(
            resolve(
                &w,
                &effect(TargetType::Chokepoint, &["nowhere"], Metric::LeadTime)
            )
            .is_err()
        );
        assert!(
            resolve(
                &w,
                &effect(
                    TargetType::TransportMode,
                    &["air"],
                    Metric::ProductionCapacity
                )
            )
            .is_err()
        );
    }

    #[test]
    fn air_mode_resolves_to_air_edges_only() {
        let w = synthetic_world();
        let r = resolve(
            &w,
            &effect(TargetType::TransportMode, &["air"], Metric::TradeCapacity),
        )
        .unwrap();
        assert!(!r.edges.is_empty());
        assert!(
            r.edges
                .iter()
                .all(|&i| w.edges[i].mode == TransportMode::Air)
        );
    }

    #[test]
    fn country_exports_filter_direction() {
        let w = synthetic_world();
        let mut e = effect(TargetType::Country, &["RUS"], Metric::TradeCapacity);
        e.filter.direction = Direction::Exports;
        let r = resolve(&w, &e).unwrap();
        assert!(
            r.edges
                .iter()
                .all(|&i| w.edges[i].supplier_id.starts_with("RUS:"))
        );
    }
}

//! Property tests: random valid shocks never break engine invariants.

mod common;

use cascade_engine::events::validate_event;
use cascade_engine::{
    Direction, EconomicEffect, EffectFilter, Metric, Provenance, SimConfig, Simulation, TargetType,
    WorldEvent,
};
use common::{assert_frame_sane, world};
use proptest::prelude::*;

const HORIZON: u32 = 45;
const COUNTRIES: &[&str] = &[
    "BRA", "CHN", "CZE", "DEU", "FRA", "IND", "JPN", "KOR", "NLD", "ROW", "RUS", "SAU", "TWN",
    "USA",
];
const MODES: &[&str] = &["domestic", "road", "rail", "sea", "air", "pipeline"];
const CHOKEPOINTS: &[&str] = &[
    "bab_el_mandeb",
    "bosporus",
    "gibraltar",
    "hormuz",
    "malacca",
    "panama",
    "suez",
];
const SECTORS: &[&str] = &[
    "*:energy",
    "*:metals",
    "*:electronics",
    "*:automotive",
    "*:agrifood",
    "*:consumer_goods",
    "TWN:*",
    "DEU:*",
];
const ALL_METRICS: &[Metric] = &[
    Metric::ProductionCapacity,
    Metric::Demand,
    Metric::TradeCapacity,
    Metric::LeadTime,
    Metric::TransportCost,
];
const TRADE_METRICS: &[Metric] = &[
    Metric::TradeCapacity,
    Metric::LeadTime,
    Metric::TransportCost,
];

fn target() -> impl Strategy<Value = (TargetType, String)> {
    prop_oneof![
        prop::sample::select(COUNTRIES).prop_map(|c| (TargetType::Country, c.to_string())),
        prop::sample::select(MODES).prop_map(|m| (TargetType::TransportMode, m.to_string())),
        prop::sample::select(CHOKEPOINTS).prop_map(|c| (TargetType::Chokepoint, c.to_string())),
        prop::sample::select(SECTORS).prop_map(|s| (TargetType::Sector, s.to_string())),
    ]
}

fn effect() -> impl Strategy<Value = EconomicEffect> {
    (
        target(),
        any::<prop::sample::Index>(),
        0.0f64..=1.0,
        prop::sample::select(&[Direction::Exports, Direction::Imports, Direction::Both][..]),
    )
        .prop_map(|((target_type, id), pick, t, direction)| {
            let metrics = match target_type {
                TargetType::TransportMode | TargetType::Chokepoint | TargetType::TradeEdge => {
                    TRADE_METRICS
                }
                TargetType::Country | TargetType::Sector => ALL_METRICS,
            };
            let metric = metrics[pick.index(metrics.len())];
            let (lo, hi) = metric.range();
            EconomicEffect {
                target_type,
                target_ids: vec![id],
                metric,
                multiplier: lo + (hi - lo) * t,
                filter: EffectFilter {
                    direction,
                    ..EffectFilter::default()
                },
            }
        })
}

fn shock() -> impl Strategy<Value = WorldEvent> {
    (effect(), 0u32..HORIZON, 1u32..=45).prop_map(|(effect, start, duration)| WorldEvent {
        id: "evt-random".into(),
        title: "random shock".into(),
        description: String::new(),
        start_tick: start,
        end_tick_exclusive: (start + duration).min(HORIZON + 1),
        effects: vec![effect],
        provenance: Provenance::Hypothetical,
        assumptions: vec![],
        source_urls: vec![],
    })
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 20, ..ProptestConfig::default() })]

    #[test]
    fn random_shocks_keep_invariants(event in shock()) {
        let w = world();
        let v = validate_event(&w, &event, HORIZON);
        prop_assert!(v.valid, "generated event should be valid: {:?}", v.errors);
        let cfg = SimConfig { horizon_days: HORIZON, ..SimConfig::default() };
        let mut sim = Simulation::new(w, cfg, vec![event]).expect("valid event accepted");
        assert_frame_sane(&sim.frame());
        while !sim.is_finished() {
            let frame = sim.step();
            prop_assert!(frame.is_ok(), "invariant violated: {:?}", frame.err());
            let frame = frame.expect("checked");
            assert_frame_sane(&frame);
            for n in &frame.nodes {
                prop_assert!(n.production <= n.effective_capacity + 1e-9);
                prop_assert!(n.dispatched <= n.requested + 1e-9);
            }
        }
    }

    #[test]
    fn random_shocks_are_deterministic(event in shock()) {
        let cfg = SimConfig { horizon_days: 20, ..SimConfig::default() };
        let mut event = event;
        event.start_tick = event.start_tick.min(19);
        event.end_tick_exclusive = event.end_tick_exclusive.clamp(event.start_tick + 1, 21);
        let run = || {
            cascade_engine::sim::run_without_agents(world(), cfg.clone(), vec![event.clone()]).expect("run").0
        };
        prop_assert_eq!(
            cascade_engine::metrics::frames_digest(&run()),
            cascade_engine::metrics::frames_digest(&run())
        );
    }
}

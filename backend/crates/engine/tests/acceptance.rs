//! Acceptance tests from the spec (§15), at engine level.

mod common;

use std::collections::BTreeMap;
use std::sync::Arc;

use cascade_engine::events::validate_event;
use cascade_engine::metrics::{frames_digest, summarize};
use cascade_engine::sim::run_without_agents;
use cascade_engine::{
    AgentAction, DecisionPolicy, EconomicEffect, EffectFilter, Frame, Metric, ProposedDecision,
    Provenance, SimConfig, SimError, Simulation, TargetType, TransportMode, World, WorldEvent,
    scenarios,
};
use common::{assert_frame_sane, assert_frame_sane_json, close, frame_state, world};

fn event(id: &str, start: u32, end: u32, effects: Vec<EconomicEffect>) -> WorldEvent {
    WorldEvent {
        id: id.into(),
        title: id.into(),
        description: String::new(),
        start_tick: start,
        end_tick_exclusive: end,
        effects,
        provenance: Provenance::Hypothetical,
        assumptions: vec![],
        source_urls: vec![],
    }
}

fn effect(
    target_type: TargetType,
    ids: &[&str],
    metric: Metric,
    multiplier: f64,
) -> EconomicEffect {
    EconomicEffect {
        target_type,
        target_ids: ids.iter().map(|s| (*s).to_string()).collect(),
        metric,
        multiplier,
        filter: EffectFilter::default(),
    }
}

fn run(events: Vec<WorldEvent>) -> Vec<Frame> {
    run_without_agents(world(), SimConfig::default(), events)
        .expect("run succeeds")
        .0
}

fn node<'a>(f: &'a Frame, id: &str) -> &'a cascade_engine::NodeFrame {
    f.nodes.iter().find(|n| n.id == id).expect("node in frame")
}

fn edge<'a>(f: &'a Frame, id: &str) -> Option<&'a cascade_engine::EdgeFrame> {
    f.edges.iter().find(|e| e.id == id)
}

fn proposal(agent: &str, actions: Vec<AgentAction>) -> ProposedDecision {
    ProposedDecision {
        agent_id: agent.into(),
        policy: DecisionPolicy::RuleBased,
        actions,
        rationale: "test".into(),
        model: None,
        fallback_reason: None,
        latency_ms: None,
        tool_calls: 0,
    }
}

// ------------------------------------------------------------------ baseline

#[test]
fn baseline_is_stable_for_90_days() {
    let (frames, records) =
        run_without_agents(world(), SimConfig::default(), vec![]).expect("baseline runs");
    assert_eq!(frames.len(), 91, "tick 0 plus 90 days");
    assert!(
        records.is_empty(),
        "baseline must not log shortages: {:?}",
        records.first()
    );
    for f in &frames {
        let i = &f.indicators;
        for (name, v) in [
            ("demandFulfillment", i.demand_fulfillment),
            ("productionIndex", i.production_index),
            ("priceIndex", i.price_index),
            ("tradeVolumeIndex", i.trade_volume_index),
            ("logisticsCostIndex", i.logistics_cost_index),
        ] {
            let v = v.expect("defined");
            assert!(close(v, 1.0, 1e-6), "tick {}: {name} = {v}", f.tick);
        }
        assert!(i.cumulative_unmet_demand.abs() < 1e-6);
        assert!(
            f.nodes
                .iter()
                .all(|n| n.status == cascade_engine::NodeStatus::Ok)
        );
        assert_frame_sane(f);
    }
    let s = summarize(&frames, 0.98);
    assert_eq!(s.first_impact_tick, None);
    assert_eq!(s.recovery_time_days, None);
}

// ------------------------------------------------------------------ capacity

#[test]
fn production_never_exceeds_effective_capacity() {
    let w = world();
    let cut = event(
        "evt-cut",
        3,
        40,
        vec![effect(
            TargetType::Sector,
            &["*:electronics"],
            Metric::ProductionCapacity,
            0.5,
        )],
    );
    let frames = run(vec![cut]);
    for f in &frames {
        for n in &f.nodes {
            assert!(
                n.production <= n.effective_capacity + 1e-9,
                "tick {}: {} produced {} > capacity {}",
                f.tick,
                n.id,
                n.production,
                n.effective_capacity
            );
            let spec = w.node(&n.id).expect("spec");
            let expected = if (3..40).contains(&f.tick) && n.id.ends_with(":electronics") {
                spec.max_daily_capacity * 0.5
            } else {
                spec.max_daily_capacity
            };
            assert!(
                close(n.effective_capacity, expected, 1e-9),
                "tick {}: {} capacity {} expected {expected}",
                f.tick,
                n.id,
                n.effective_capacity
            );
        }
    }
    // The cut binds: TWN electronics output drops to at most half of max capacity.
    let twn = node(&frames[10], "TWN:electronics");
    let max = w.node("TWN:electronics").expect("spec").max_daily_capacity;
    assert!(twn.production <= max * 0.5 + 1e-9);
    assert_eq!(twn.limited_by.as_deref(), Some("capacity"));
}

#[test]
fn concurrent_shocks_multiply_and_clamp() {
    let w = world();
    let a = event(
        "evt-a",
        2,
        30,
        vec![effect(
            TargetType::Sector,
            &["TWN:electronics"],
            Metric::ProductionCapacity,
            0.5,
        )],
    );
    let b = event(
        "evt-b",
        2,
        30,
        vec![effect(
            TargetType::Country,
            &["TWN"],
            Metric::ProductionCapacity,
            0.5,
        )],
    );
    let frames = run(vec![a, b]);
    let max = w.node("TWN:electronics").expect("spec").max_daily_capacity;
    assert!(close(
        node(&frames[5], "TWN:electronics").effective_capacity,
        max * 0.25,
        1e-9
    ));
}

// ------------------------------------------------------------------ inputs

#[test]
fn input_exhaustion_limits_output() {
    let frames = run(scenarios::pandemic().events);
    let hit = frames.iter().find(|f| {
        let n = node(f, "DEU:automotive");
        n.limited_by.as_deref() == Some("input:electronics")
            && n.production_index.is_some_and(|p| p < 0.9)
    });
    let f = hit.expect("German carmakers run out of electronics during the pandemic");
    // DEU:automotive's own capacity is untouched, so the shortfall is purely input-driven.
    let n = node(f, "DEU:automotive");
    assert!(n.production + 1e-9 < n.effective_capacity);
    // Leontief: output is capped by electronics stock / coefficient at the end of the tick, so the
    // remaining electronics inventory must be (close to) exhausted.
    let w = world();
    let coef = w.node("DEU:automotive").expect("spec").input_requirements["electronics"];
    let left = n.inventory.get("electronics").copied().unwrap_or(0.0);
    assert!(
        left / coef < n.production + 1e-6,
        "inventory left {left} should not allow more output"
    );
}

#[test]
fn shortage_propagates_with_delay_to_consumers() {
    let frames = run(scenarios::pandemic().events);
    let first_producer = frames
        .iter()
        .find(|f| node(f, "DEU:automotive").limited_by.is_some())
        .map(|f| f.tick)
        .expect("producer impact");
    let first_consumer = frames
        .iter()
        .find(|f| {
            let hh = node(f, "DEU:households");
            hh.demand_fulfilled["electronics"] + 1e-9 < hh.demand_requested["electronics"]
        })
        .map(|f| f.tick)
        .expect("consumer impact");
    assert!(
        first_producer > 5,
        "impact must not be instantaneous (event starts on day 5)"
    );
    assert!(first_consumer > 5);
}

// ------------------------------------------------------------------ transport

fn sea_edge(w: &World) -> cascade_engine::TradeEdge {
    w.edges
        .iter()
        .find(|e| {
            e.enabled
                && e.mode == TransportMode::Sea
                && (8..=25).contains(&e.lead_time_days)
                && e.baseline_daily_flow > 0.1
        })
        .expect("a mid-length sea lane")
        .clone()
}

#[test]
fn lead_time_shock_delays_arrival_exactly() {
    let w = world();
    let e = sea_edge(&w);
    let lead = e.lead_time_days;
    let t0 = 5u32;
    // Day t0 shipments take 3x longer; from day t0+1 the lane is closed, so only the day-t0 batch
    // is left in transit once the old pipeline has drained.
    let slow = event(
        "evt-slow",
        t0,
        t0 + 1,
        vec![effect(
            TargetType::TradeEdge,
            &[&e.id],
            Metric::LeadTime,
            3.0,
        )],
    );
    let shut = event(
        "evt-shut",
        t0 + 1,
        90,
        vec![effect(
            TargetType::TradeEdge,
            &[&e.id],
            Metric::TradeCapacity,
            0.0,
        )],
    );
    let frames = run(vec![slow, shut]);
    let slow_lead = (f64::from(lead) * 3.0).round() as u32;
    let at = |t: u32| {
        edge(&frames[t as usize], &e.id).expect("edge present while goods in transit or enabled")
    };

    assert_eq!(
        at(t0).lead_time_days,
        slow_lead,
        "frame reports the shocked lead time"
    );
    assert_eq!(
        at(t0 + 1).lead_time_days,
        lead,
        "lead time back to normal after the shock window"
    );
    let q = at(t0).flow;
    assert!(q > 0.0, "a batch was dispatched on the slow day");
    for t in (t0 + 1)..90 {
        assert!(
            at(t).flow.abs() < 1e-12,
            "closed lane must not ship (tick {t})"
        );
    }
    // Old pipeline (normal lead) has fully arrived by t0 - 1 + lead; the slow batch is still out.
    for t in (t0 - 1 + lead)..(t0 + slow_lead) {
        assert!(
            close(at(t).in_transit, q, 1e-9),
            "tick {t}: in transit {} != slow batch {q}",
            at(t).in_transit
        );
    }
    // It arrives exactly on t0 + 3L, not a day earlier.
    let arrival = (t0 + slow_lead) as usize;
    let after = edge(&frames[arrival], &e.id).map_or(0.0, |x| x.in_transit);
    assert!(
        after.abs() < 1e-9,
        "batch should have arrived on tick {arrival}"
    );
}

#[test]
fn closed_lane_drains_and_delivers_nothing_new() {
    let w = world();
    let e = sea_edge(&w);
    let shut = event(
        "evt-shut",
        1,
        91,
        vec![effect(
            TargetType::TradeEdge,
            &[&e.id],
            Metric::TradeCapacity,
            0.0,
        )],
    );
    let frames = run(vec![shut]);
    let mut prev = f64::INFINITY;
    for f in frames.iter().skip(1) {
        let x = edge(f, &e.id);
        let in_transit = x.map_or(0.0, |x| x.in_transit);
        assert!(
            x.is_none_or(|x| x.flow.abs() < 1e-12),
            "tick {}: closed lane shipped",
            f.tick
        );
        assert!(
            in_transit <= prev + 1e-12,
            "in transit must only fall on a closed lane"
        );
        prev = in_transit;
    }
    let drained_at = e.lead_time_days as usize;
    assert!(edge(&frames[drained_at], &e.id).map_or(0.0, |x| x.in_transit) < 1e-9);
}

// ------------------------------------------------------------------ allocation

#[test]
fn suppliers_never_ship_more_than_requested_or_held() {
    let w = world();
    let supplier_of: BTreeMap<&str, &str> = w
        .edges
        .iter()
        .map(|e| (e.id.as_str(), e.supplier_id.as_str()))
        .collect();
    for preset in scenarios::presets() {
        let frames = run(preset.events.clone());
        for pair in frames.windows(2) {
            let (prev, f) = (&pair[0], &pair[1]);
            let mut shipped: BTreeMap<&str, f64> = BTreeMap::new();
            for e in &f.edges {
                *shipped.entry(supplier_of[e.id.as_str()]).or_default() += e.flow;
            }
            for n in &f.nodes {
                let spec = w.node(&n.id).expect("spec");
                assert!(
                    n.dispatched <= n.requested + 1e-9,
                    "{} tick {}: dispatched > requested",
                    n.id,
                    f.tick
                );
                let Some(out) = spec.output_commodity.as_deref() else {
                    continue;
                };
                let before = node(prev, &n.id).inventory[out];
                let available = before + n.production;
                assert!(
                    n.dispatched <= available + 1e-6,
                    "{} {} tick {}: dispatched {} > stock {available}",
                    preset.id,
                    n.id,
                    f.tick,
                    n.dispatched
                );
                assert!(
                    close(n.inventory[out], available - n.dispatched, 1e-6),
                    "{} tick {}: output stock balance",
                    n.id,
                    f.tick
                );
                let sum = shipped.get(n.id.as_str()).copied().unwrap_or(0.0);
                assert!(
                    close(sum, n.dispatched, 1e-6),
                    "{} tick {}: edge flows {sum} != dispatched {}",
                    n.id,
                    f.tick,
                    n.dispatched
                );
            }
        }
    }
}

// ------------------------------------------------------------------ agent actions

fn electronics_edges_into(w: &World, buyer: &str) -> Vec<cascade_engine::TradeEdge> {
    w.edges
        .iter()
        .filter(|e| e.buyer_id == buyer && e.commodity_id == "electronics")
        .cloned()
        .collect()
}

/// Run the pandemic, optionally submitting `round` at `tick`, and return frames + decisions.
fn run_with_round(
    mut round: Option<(u32, Vec<ProposedDecision>)>,
) -> (Vec<Frame>, Vec<cascade_engine::AgentDecision>) {
    let mut sim =
        Simulation::new(world(), SimConfig::default(), scenarios::pandemic().events).expect("sim");
    let mut frames = vec![sim.frame()];
    let mut decisions = vec![];
    while !sim.is_finished() {
        frames.push(sim.step().expect("step"));
        if round.as_ref().is_some_and(|(t, _)| sim.tick() == *t)
            && let Some((_, props)) = round.take()
        {
            decisions = sim.submit_decisions(props);
        }
    }
    (frames, decisions)
}

fn same_state(a: &[Frame], b: &[Frame]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| frame_state(x) == frame_state(y))
}

#[test]
fn invalid_actions_are_rejected_without_state_change() {
    let w = world();
    let deu = electronics_edges_into(&w, "DEU:automotive");
    let cze = electronics_edges_into(&w, "CZE:automotive");
    let active: Vec<_> = deu.iter().filter(|e| e.enabled).collect();
    let biggest = active
        .iter()
        .max_by(|a, b| a.baseline_daily_flow.total_cmp(&b.baseline_daily_flow))
        .expect("active edge");
    let other_supplier = active
        .iter()
        .find(|e| e.supplier_id != biggest.supplier_id)
        .expect("second supplier");
    // A destination whose capacity is smaller than what we try to move onto it.
    let small = deu
        .iter()
        .filter(|e| e.id != biggest.id && e.daily_capacity < biggest.baseline_daily_flow)
        .min_by(|a, b| a.daily_capacity.total_cmp(&b.daily_capacity))
        .expect("an edge with less capacity than the biggest flow");
    let too_much = (small.daily_capacity * 1.5).min(biggest.baseline_daily_flow);
    assert!(too_much > small.daily_capacity);

    let round = vec![
        proposal(
            "agent-deu-auto",
            vec![
                AgentAction::AdjustOrder {
                    edge_id: "no-such-edge".into(),
                    daily_quantity: 1.0,
                },
                AgentAction::AdjustOrder {
                    edge_id: cze[0].id.clone(),
                    daily_quantity: 1.0,
                },
                AgentAction::SwitchSupplier {
                    from_edge_id: biggest.id.clone(),
                    to_edge_id: small.id.clone(),
                    daily_quantity: too_much,
                },
                AgentAction::SetSafetyStock {
                    node_id: "DEU:automotive".into(),
                    days: 100.0,
                },
                AgentAction::AdjustOrder {
                    edge_id: biggest.id.clone(),
                    daily_quantity: f64::NAN,
                },
                AgentAction::AdjustProductionPlan {
                    node_id: "TWN:electronics".into(),
                    daily_quantity: Some(1.0),
                },
            ],
        ),
        proposal(
            "agent-global-logistics",
            vec![AgentAction::SwitchSupplier {
                from_edge_id: biggest.id.clone(),
                to_edge_id: other_supplier.id.clone(),
                daily_quantity: 0.01,
            }],
        ),
        proposal(
            "agent-eu-retail",
            vec![AgentAction::AdjustProductionPlan {
                node_id: "DEU:households".into(),
                daily_quantity: Some(1.0),
            }],
        ),
        proposal("agent-nobody", vec![AgentAction::Hold]),
    ];
    let (with, decisions) = run_with_round(Some((10, round)));
    let (without, _) = run_with_round(None);

    let outcomes: Vec<_> = decisions.iter().flat_map(|d| &d.outcomes).collect();
    assert_eq!(outcomes.len(), 9);
    for o in &outcomes {
        assert!(!o.accepted, "should be rejected: {:?}", o.action);
        assert!(o.reason.as_deref().is_some_and(|r| !r.is_empty()));
    }
    let logistics = decisions
        .iter()
        .find(|d| d.agent_id == "agent-global-logistics")
        .expect("decision");
    let reason = logistics.outcomes[0].reason.clone().unwrap_or_default();
    assert!(
        reason.contains("logistics"),
        "logistics may not change supplier: {reason}"
    );
    assert!(
        same_state(&with, &without),
        "rejected actions must not change state"
    );
}

#[test]
fn conflicting_actions_on_one_edge_reject_the_later_agent() {
    let w = world();
    let deu = electronics_edges_into(&w, "DEU:automotive");
    // Same supplier, two modes (air + sea split).
    let air = deu
        .iter()
        .find(|e| e.enabled && e.mode == TransportMode::Air)
        .expect("air lane");
    let sea = deu
        .iter()
        .find(|e| e.enabled && e.mode == TransportMode::Sea && e.supplier_id == air.supplier_id)
        .expect("sea lane from the same supplier");
    // Setting the planned flow to its current value is valid and leaves state unchanged.
    let first = proposal(
        "agent-deu-auto",
        vec![AgentAction::AdjustOrder {
            edge_id: air.id.clone(),
            daily_quantity: air.baseline_daily_flow,
        }],
    );
    let second = proposal(
        "agent-global-logistics",
        vec![AgentAction::SwitchSupplier {
            from_edge_id: sea.id.clone(),
            to_edge_id: air.id.clone(),
            daily_quantity: air.baseline_daily_flow * 0.1,
        }],
    );
    // Submission order must not matter: proposals are processed in agent-id order.
    let (with, decisions) = run_with_round(Some((10, vec![second, first])));
    assert_eq!(decisions[0].agent_id, "agent-deu-auto");
    assert!(decisions[0].outcomes[0].accepted);
    assert!(!decisions[1].outcomes[0].accepted);
    assert!(
        decisions[1].outcomes[0]
            .reason
            .as_deref()
            .unwrap_or_default()
            .contains("conflict")
    );
    let (without, _) = run_with_round(None);
    assert!(same_state(&with, &without));
}

#[test]
fn valid_switch_changes_state_and_takes_effect_next_day() {
    let w = world();
    let deu = electronics_edges_into(&w, "DEU:automotive");
    let from = deu
        .iter()
        .filter(|e| e.enabled)
        .max_by(|a, b| a.baseline_daily_flow.total_cmp(&b.baseline_daily_flow))
        .expect("edge");
    let to = deu.iter().find(|e| !e.enabled).expect("candidate relation");
    let q = (to.daily_capacity * 0.5).min(from.baseline_daily_flow * 0.5);
    let round = vec![proposal(
        "agent-deu-auto",
        vec![AgentAction::SwitchSupplier {
            from_edge_id: from.id.clone(),
            to_edge_id: to.id.clone(),
            daily_quantity: q,
        }],
    )];
    let (frames, decisions) = run_with_round(Some((10, round)));
    assert!(
        decisions[0].outcomes[0].accepted,
        "{:?}",
        decisions[0].outcomes[0].reason
    );
    assert_eq!(decisions[0].effective_tick, 11);
    assert!(
        edge(&frames[10], &to.id).is_none(),
        "candidate still inactive on the decision day"
    );
    let enabled = edge(&frames[11], &to.id).expect("enabled next day");
    assert!(enabled.enabled && close(enabled.target_flow, q, 1e-9));
    let (without, _) = run_with_round(None);
    assert!(!same_state(&frames, &without));
}

// ------------------------------------------------------------------ determinism

#[test]
fn identical_inputs_give_identical_digests() {
    let a = run(scenarios::war().events);
    let b = run(scenarios::war().events);
    assert_eq!(frames_digest(&a), frames_digest(&b));
    let c = run(scenarios::aviation().events);
    assert_ne!(frames_digest(&a), frames_digest(&c));
}

#[test]
fn seed_only_matters_with_jitter() {
    let digest = |seed: u64, jitter: f64| {
        let cfg = SimConfig {
            seed,
            lead_time_jitter: jitter,
            ..SimConfig::default()
        };
        frames_digest(
            &run_without_agents(world(), cfg, scenarios::pandemic().events)
                .expect("run")
                .0,
        )
    };
    assert_eq!(
        digest(1, 0.0),
        digest(2, 0.0),
        "no randomness without jitter"
    );
    assert_eq!(
        digest(1, 0.5),
        digest(1, 0.5),
        "seeded jitter is reproducible"
    );
    assert_ne!(
        digest(1, 0.5),
        digest(2, 0.5),
        "different seeds give different jitter"
    );
}

#[test]
fn replaying_the_same_decisions_reproduces_the_run() {
    let w = world();
    let deu = electronics_edges_into(&w, "DEU:automotive");
    let from = deu
        .iter()
        .filter(|e| e.enabled)
        .max_by(|a, b| a.baseline_daily_flow.total_cmp(&b.baseline_daily_flow))
        .expect("edge");
    let to = deu.iter().find(|e| !e.enabled).expect("candidate");
    let round = || {
        Some((
            12,
            vec![proposal(
                "agent-deu-auto",
                vec![
                    AgentAction::SwitchSupplier {
                        from_edge_id: from.id.clone(),
                        to_edge_id: to.id.clone(),
                        daily_quantity: to.daily_capacity * 0.3,
                    },
                    AgentAction::SetSafetyStock {
                        node_id: "DEU:automotive".into(),
                        days: 9.0,
                    },
                ],
            )],
        ))
    };
    let (a, _) = run_with_round(round());
    let (b, _) = run_with_round(round());
    assert_eq!(frames_digest(&a), frames_digest(&b));
}

// ------------------------------------------------------------------ comparison

#[test]
fn scenarios_share_the_initial_state() {
    let base = run(vec![]);
    for preset in scenarios::presets() {
        let frames = run(preset.events.clone());
        assert_eq!(
            serde_json::to_value(&frames[0]).expect("json"),
            serde_json::to_value(&base[0]).expect("json"),
            "{}: tick 0 differs from baseline",
            preset.id
        );
        // Before the shock starts the scenario is still identical to the baseline.
        let start = preset
            .events
            .iter()
            .map(|e| e.start_tick)
            .min()
            .expect("event") as usize;
        for t in 0..start {
            assert_eq!(
                frame_state(&frames[t]),
                frame_state(&base[t]),
                "{} tick {t}",
                preset.id
            );
        }
        assert_ne!(
            frame_state(&frames[start]),
            frame_state(&base[start]),
            "{} has no effect",
            preset.id
        );
    }
}

// ------------------------------------------------------------------ sanity

#[test]
fn no_negative_inventory_or_nan_in_any_preset() {
    for preset in scenarios::presets() {
        let (frames, records) =
            run_without_agents(world(), SimConfig::default(), preset.events.clone()).expect("run");
        frames.iter().for_each(assert_frame_sane_json);
        assert!(!records.is_empty(), "{} should log something", preset.id);
        let ids: std::collections::BTreeSet<&str> = records.iter().map(|r| r.id.as_str()).collect();
        let events: std::collections::BTreeSet<&str> =
            preset.events.iter().map(|e| e.id.as_str()).collect();
        for r in &records {
            for c in &r.cause_ids {
                assert!(
                    ids.contains(c.as_str()) || events.contains(c.as_str()),
                    "{}: dangling cause {c}",
                    r.id
                );
            }
        }
        let s = summarize(&frames, 0.98);
        assert!(s.min_demand_fulfillment.is_some_and(|d| d <= 1.0 + 1e-9));
    }
}

#[test]
fn shocked_run_reports_impact_and_causes() {
    let (_, records) =
        run_without_agents(world(), SimConfig::default(), scenarios::pandemic().events)
            .expect("run");
    let deu: Vec<_> = records
        .iter()
        .filter(|r| {
            r.entity_ids.iter().any(|e| e == "DEU:automotive")
                && r.kind == cascade_engine::RecordKind::ProductionChanged
        })
        .collect();
    assert!(!deu.is_empty(), "DEU automotive production change logged");
    assert!(
        deu.iter().any(|r| !r.cause_ids.is_empty()),
        "production changes must name a cause"
    );
}

// ------------------------------------------------------------------ events

#[test]
fn event_validation_rejects_bad_input() {
    let w = world();
    let good = effect(
        TargetType::Country,
        &["TWN"],
        Metric::ProductionCapacity,
        0.5,
    );
    let check = |e: WorldEvent| validate_event(&w, &e, 90);

    assert!(check(event("ok", 5, 20, vec![good.clone()])).valid);
    let bad_cases = vec![
        (
            "multiplier too high",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::Country,
                    &["TWN"],
                    Metric::ProductionCapacity,
                    5.0,
                )],
            ),
        ),
        (
            "negative multiplier",
            event(
                "x",
                5,
                20,
                vec![effect(TargetType::Country, &["TWN"], Metric::Demand, -0.1)],
            ),
        ),
        (
            "lead time below range",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::TransportMode,
                    &["air"],
                    Metric::LeadTime,
                    0.1,
                )],
            ),
        ),
        (
            "NaN multiplier",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::Country,
                    &["TWN"],
                    Metric::Demand,
                    f64::NAN,
                )],
            ),
        ),
        (
            "unknown country",
            event(
                "x",
                5,
                20,
                vec![effect(TargetType::Country, &["ATL"], Metric::Demand, 0.5)],
            ),
        ),
        (
            "unknown node",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::Sector,
                    &["TWN:spaceships"],
                    Metric::ProductionCapacity,
                    0.5,
                )],
            ),
        ),
        (
            "unknown edge",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::TradeEdge,
                    &["nope"],
                    Metric::TradeCapacity,
                    0.5,
                )],
            ),
        ),
        (
            "unknown mode",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::TransportMode,
                    &["teleport"],
                    Metric::TradeCapacity,
                    0.5,
                )],
            ),
        ),
        (
            "unknown chokepoint",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::Chokepoint,
                    &["atlantis"],
                    Metric::LeadTime,
                    2.0,
                )],
            ),
        ),
        (
            "mode with capacity metric",
            event(
                "x",
                5,
                20,
                vec![effect(
                    TargetType::TransportMode,
                    &["air"],
                    Metric::ProductionCapacity,
                    0.5,
                )],
            ),
        ),
        ("end before start", event("x", 20, 5, vec![good.clone()])),
        ("empty window", event("x", 5, 5, vec![good.clone()])),
        (
            "start beyond horizon",
            event("x", 95, 99, vec![good.clone()]),
        ),
        ("no effects", event("x", 5, 20, vec![])),
        ("empty id", event(" ", 5, 20, vec![good.clone()])),
        (
            "no targets",
            event(
                "x",
                5,
                20,
                vec![effect(TargetType::Country, &[], Metric::Demand, 0.5)],
            ),
        ),
    ];
    for (name, e) in bad_cases {
        let v = check(e);
        assert!(!v.valid, "{name} should be invalid");
        assert!(!v.errors.is_empty(), "{name} needs an error message");
    }
}

#[test]
fn simulation_refuses_invalid_or_duplicate_events() {
    let w = world();
    let bad = event(
        "bad",
        5,
        20,
        vec![effect(TargetType::Country, &["ATL"], Metric::Demand, 0.5)],
    );
    assert!(matches!(
        Simulation::new(Arc::clone(&w), SimConfig::default(), vec![bad]),
        Err(SimError::InvalidEvent { .. })
    ));
    let e = event(
        "dup",
        5,
        20,
        vec![effect(TargetType::Country, &["TWN"], Metric::Demand, 0.5)],
    );
    assert!(matches!(
        Simulation::new(Arc::clone(&w), SimConfig::default(), vec![e.clone(), e]),
        Err(SimError::InvalidEvent { .. })
    ));
    let cfg = SimConfig {
        horizon_days: 0,
        ..SimConfig::default()
    };
    assert!(matches!(
        Simulation::new(w, cfg, vec![]),
        Err(SimError::InvalidConfig(_))
    ));
}

#[test]
fn stepping_past_the_horizon_is_an_error() {
    let cfg = SimConfig {
        horizon_days: 3,
        ..SimConfig::default()
    };
    let mut sim = Simulation::new(world(), cfg, vec![]).expect("sim");
    for _ in 0..3 {
        sim.step().expect("step");
    }
    assert!(sim.is_finished());
    assert!(matches!(sim.step(), Err(SimError::Finished)));
}

#[test]
fn observation_is_local_to_the_agent() {
    let mut sim =
        Simulation::new(world(), SimConfig::default(), scenarios::pandemic().events).expect("sim");
    for _ in 0..10 {
        sim.step().expect("step");
    }
    let obs = sim.observe("agent-deu-auto").expect("observe");
    assert_eq!(obs.tick, 10);
    assert!(obs.nodes.iter().all(|n| n.id == "DEU:automotive"));
    assert!(
        obs.inbound
            .iter()
            .chain(&obs.alternatives)
            .all(|e| e.buyer_id == "DEU:automotive")
    );
    assert!(obs.inbound.iter().all(|e| e.enabled) && obs.alternatives.iter().all(|e| !e.enabled));
    assert!(
        obs.events
            .iter()
            .any(|e| e.id == "evt-pandemic" && e.active && e.affects_me)
    );
    assert!(matches!(
        sim.observe("agent-nobody"),
        Err(SimError::UnknownAgent(_))
    ));
}

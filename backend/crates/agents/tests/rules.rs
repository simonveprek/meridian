//! Rule-based adaptive policy: determinism and behaviour over full preset runs.

use std::sync::Arc;

use cascade_agents::orchestrator::{Decider, NullSink, OrchestratorConfig, RunOutput, run};
use cascade_agents::rules;
use cascade_engine::model::AgentKind;
use cascade_engine::scenarios::{self, ScenarioPreset};
use cascade_engine::world::synthetic_world;
use cascade_engine::{AgentAction, SimConfig, Simulation, World};
use tokio_util::sync::CancellationToken;

async fn run_rules(world: &Arc<World>, preset: &ScenarioPreset) -> RunOutput {
    run(
        world.clone(),
        SimConfig::default(),
        preset.events.clone(),
        Decider::RuleBased,
        OrchestratorConfig::default(),
        &mut NullSink,
        CancellationToken::new(),
    )
    .await
    .expect("run succeeds")
}

#[test]
fn same_observation_gives_same_decision() {
    let world = Arc::new(synthetic_world());
    let mut sim = Simulation::new(
        world.clone(),
        SimConfig::default(),
        scenarios::pandemic().events,
    )
    .unwrap();
    for _ in 0..12 {
        sim.step().unwrap();
    }
    for agent in &world.agents {
        let obs = sim.observe(&agent.id).unwrap();
        let a = rules::decide(&obs);
        let b = rules::decide(&obs);
        assert_eq!(a, b, "{}", agent.id);
        // A fresh observation of the same state must also yield the same decision.
        let c = rules::decide(&sim.observe(&agent.id).unwrap());
        assert_eq!(a, c, "{}", agent.id);
    }
}

#[tokio::test]
async fn deu_auto_switches_suppliers_early_in_pandemic() {
    let world = Arc::new(synthetic_world());
    let out = run_rules(&world, &scenarios::pandemic()).await;
    let early_switch = out.decisions.iter().any(|d| {
        d.agent_id == "agent-deu-auto"
            && d.observed_tick <= 21
            && d.outcomes
                .iter()
                .any(|o| o.accepted && matches!(o.action, AgentAction::SwitchSupplier { .. }))
    });
    assert!(
        early_switch,
        "agent-deu-auto made no accepted switch_supplier by day 21"
    );
}

/// Rejections may only stem from contention (conflicts, exhausted capacity), never from the
/// policy proposing actions on entities it does not own or that do not exist.
#[tokio::test]
async fn rejections_are_only_conflicts_or_capacity() {
    let world = Arc::new(synthetic_world());
    let allowed = [
        "conflicts with",
        "capacity",
        "is planned on",
        "already changed this setting",
    ];
    for preset in scenarios::presets() {
        let out = run_rules(&world, &preset).await;
        assert!(!out.decisions.is_empty(), "{}: no decisions", preset.id);
        for d in &out.decisions {
            // Zero-quantity switches are a known bug covered by `no_zero_quantity_switches`.
            for o in d
                .outcomes
                .iter()
                .filter(|o| !o.accepted && !is_zero_switch(&o.action))
            {
                let reason = o.reason.as_deref().unwrap_or_default();
                assert!(
                    allowed.iter().any(|a| reason.contains(a)),
                    "{}: {} action {:?} rejected for a policy bug: {reason}",
                    preset.id,
                    d.agent_id,
                    o.action
                );
            }
        }
    }
}

fn is_zero_switch(a: &AgentAction) -> bool {
    matches!(a, AgentAction::SwitchSupplier { daily_quantity, .. } if *daily_quantity <= 0.0)
}

#[tokio::test]
async fn no_zero_quantity_switches() {
    let world = Arc::new(synthetic_world());
    for preset in scenarios::presets() {
        let out = run_rules(&world, &preset).await;
        for (t, p) in &out.proposals {
            for a in &p.actions {
                assert!(
                    !is_zero_switch(a),
                    "{} t{t} {}: {a:?}",
                    preset.id,
                    p.agent_id
                );
            }
        }
    }
}

#[tokio::test]
async fn logistics_agent_only_switches_modes() {
    let world = Arc::new(synthetic_world());
    let logistics: Vec<&str> = world
        .agents
        .iter()
        .filter(|a| a.kind == AgentKind::Logistics)
        .map(|a| a.id.as_str())
        .collect();
    assert!(!logistics.is_empty());
    let mut switches = 0;
    for preset in scenarios::presets() {
        let out = run_rules(&world, &preset).await;
        for (_, p) in out
            .proposals
            .iter()
            .filter(|(_, p)| logistics.contains(&p.agent_id.as_str()))
        {
            for a in &p.actions {
                match a {
                    AgentAction::Hold => {}
                    AgentAction::SwitchSupplier {
                        from_edge_id,
                        to_edge_id,
                        ..
                    } => {
                        let from = world.edge(from_edge_id).expect("from edge exists");
                        let to = world.edge(to_edge_id).expect("to edge exists");
                        assert_eq!(from.supplier_id, to.supplier_id, "{}: {a:?}", preset.id);
                        assert_ne!(from.mode, to.mode, "{}: {a:?}", preset.id);
                        switches += 1;
                    }
                    other => panic!("{}: logistics proposed {other:?}", preset.id),
                }
            }
        }
    }
    assert!(
        switches > 0,
        "logistics agent never switched a transport mode"
    );
}

#[tokio::test]
async fn volume_is_reverted_after_disruption_ends() {
    let world = Arc::new(synthetic_world());
    let mut reverted = Vec::new();
    for preset in scenarios::presets() {
        let end = preset
            .events
            .iter()
            .map(|e| e.end_tick_exclusive)
            .max()
            .unwrap_or(0);
        let out = run_rules(&world, &preset).await;
        if out.decisions.iter().any(|d| {
            d.observed_tick >= end
                && d.rationale.contains(": return ")
                && d.outcomes
                    .iter()
                    .any(|o| o.accepted && matches!(o.action, AgentAction::SwitchSupplier { .. }))
        }) {
            reverted.push(preset.id);
        }
    }
    assert!(
        !reverted.is_empty(),
        "no preset reverted substitute volume after its disruption ended"
    );
}

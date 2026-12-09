//! Orchestrator: agent-free equivalence, exact replay and cancellation.

use std::sync::Arc;

use cascade_agents::orchestrator::{
    Decider, NullSink, OrchestratorConfig, RunSink, replay_plan, run,
};
use cascade_engine::metrics::frames_digest;
use cascade_engine::sim::run_without_agents;
use cascade_engine::world::synthetic_world;
use cascade_engine::{AgentDecision, Frame, SimConfig, SimulationRecord, scenarios};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn no_agents_matches_engine_only_run() {
    let world = Arc::new(synthetic_world());
    for preset in scenarios::presets() {
        let (frames, records) =
            run_without_agents(world.clone(), SimConfig::default(), preset.events.clone()).unwrap();
        let out = run(
            world.clone(),
            SimConfig::default(),
            preset.events.clone(),
            Decider::None,
            OrchestratorConfig::default(),
            &mut NullSink,
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(out.digest, frames_digest(&frames), "{}", preset.id);
        assert_eq!(out.records, records, "{}", preset.id);
        assert!(out.decisions.is_empty());
        assert!(!out.cancelled);
    }
}

#[tokio::test]
async fn rule_based_run_replays_bit_identically() {
    let world = Arc::new(synthetic_world());
    for preset in scenarios::presets() {
        let original = run(
            world.clone(),
            SimConfig::default(),
            preset.events.clone(),
            Decider::RuleBased,
            OrchestratorConfig::default(),
            &mut NullSink,
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(!original.proposals.is_empty(), "{}", preset.id);
        let replay = run(
            world.clone(),
            SimConfig::default(),
            preset.events.clone(),
            Decider::Replay(replay_plan(original.proposals.clone())),
            OrchestratorConfig::default(),
            &mut NullSink,
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(original.digest, replay.digest, "{}", preset.id);
        assert_eq!(original.frames.len(), replay.frames.len());
        assert_eq!(
            original.decisions.len(),
            replay.decisions.len(),
            "{}",
            preset.id
        );
        for (a, b) in original.decisions.iter().zip(&replay.decisions) {
            assert_eq!(a.agent_id, b.agent_id);
            assert_eq!(a.observed_tick, b.observed_tick);
            assert_eq!(
                a.outcomes, b.outcomes,
                "{} {} t{}",
                preset.id, a.agent_id, a.observed_tick
            );
        }
        assert_eq!(original.records, replay.records, "{}", preset.id);
    }
}

struct CancelAt {
    tick: u32,
    token: CancellationToken,
}

impl RunSink for CancelAt {
    fn on_frame(&mut self, frame: &Frame, _: &[SimulationRecord]) {
        if frame.tick == self.tick {
            self.token.cancel();
        }
    }

    fn on_decisions(&mut self, _: &[AgentDecision]) {}
}

#[tokio::test]
async fn cancellation_stops_the_run_early() {
    let world = Arc::new(synthetic_world());
    let token = CancellationToken::new();
    let mut sink = CancelAt {
        tick: 30,
        token: token.clone(),
    };
    let out = run(
        world,
        SimConfig::default(),
        scenarios::pandemic().events,
        Decider::RuleBased,
        OrchestratorConfig::default(),
        &mut sink,
        token,
    )
    .await
    .unwrap();
    assert!(out.cancelled);
    assert!(out.frames.len() < 91, "frames: {}", out.frames.len());
    assert_eq!(out.frames.last().unwrap().tick, 30);
    assert_eq!(out.digest, frames_digest(&out.frames));
}

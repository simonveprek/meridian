//! CASCADE simulation engine.
//!
//! The engine is the single source of truth for the economic state. It is a pure library:
//! no IO, no clocks, no network, no hash-map iteration. Given the same world, configuration,
//! events and ordered agent actions it produces bit-identical frames.

pub mod actions;
pub mod events;
pub mod geo;
pub mod metrics;
pub mod model;
pub mod observe;
pub mod records;
pub mod rng;
pub mod scenarios;
pub mod sim;
pub mod world;

pub use actions::{ActionOutcome, AgentAction, AgentDecision, DecisionPolicy, ProposedDecision};
pub use events::{
    Direction, EconomicEffect, EffectFilter, EventValidation, Metric, Provenance, TargetType,
    WorldEvent,
};
pub use metrics::{CountryFrame, EdgeFrame, Frame, Indicators, NodeFrame, NodeStatus, RunSummary};
pub use model::{
    AgentKind, AgentSpec, Chokepoint, Commodity, Country, Id, Sector, SectorNode, TradeEdge,
    TransportMode, World,
};
pub use observe::AgentObservation;
pub use records::{RecordKind, Severity, SimulationRecord};
pub use sim::{SimConfig, SimError, Simulation};

/// Engine version, recorded with every run for reproducibility.
pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");

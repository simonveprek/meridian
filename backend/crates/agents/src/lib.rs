//! Agents for CASCADE: LLM and rule-based policies, the event interpreter, the analyst and the
//! run orchestrator. The LLM never mutates state: it proposes, the engine validates.

pub mod analyst;
pub mod interpreter;
pub mod llm_agent;
pub mod openai;
pub mod orchestrator;
pub mod rules;

pub use openai::{LlmError, OpenAiClient, OpenAiConfig};
pub use orchestrator::{
    AgentPolicyKind, Decider, NullSink, OrchestratorConfig, RunOutput, RunSink,
};

//! Shared application state.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use cascade_agents::OpenAiClient;
use cascade_engine::World;
use sqlx::SqlitePool;
use tokio::sync::{Semaphore, broadcast};
use tokio_util::sync::CancellationToken;

use crate::config::Config;
use crate::dto::StreamMessage;
use crate::error::ApiError;

#[derive(Debug, Clone)]
pub struct RunHandle {
    pub cancel: CancellationToken,
    pub tx: broadcast::Sender<Arc<StreamMessage>>,
}

#[derive(Debug)]
pub struct AppState {
    pub db: SqlitePool,
    pub worlds: BTreeMap<String, Arc<World>>,
    pub llm: Arc<OpenAiClient>,
    pub runs: Mutex<HashMap<String, RunHandle>>,
    pub run_slots: Arc<Semaphore>,
    pub config: Config,
}

impl AppState {
    pub fn new(db: SqlitePool, config: Config) -> Self {
        let world = Arc::new(cascade_engine::world::synthetic_world());
        let worlds = BTreeMap::from([(world.id.clone(), world)]);
        Self {
            db,
            worlds,
            llm: Arc::new(OpenAiClient::new(config.openai.clone())),
            runs: Mutex::new(HashMap::new()),
            run_slots: Arc::new(Semaphore::new(config.max_concurrent_runs.max(1))),
            config,
        }
    }

    pub fn world(&self, id: &str) -> Result<Arc<World>, ApiError> {
        self.worlds
            .get(id)
            .cloned()
            .ok_or_else(|| ApiError::NotFound(format!("world '{id}' not found")))
    }

    pub fn handle(&self, run_id: &str) -> Option<RunHandle> {
        self.runs.lock().ok().and_then(|m| m.get(run_id).cloned())
    }

    pub fn register(&self, run_id: &str, handle: RunHandle) {
        if let Ok(mut m) = self.runs.lock() {
            m.insert(run_id.to_string(), handle);
        }
    }

    pub fn unregister(&self, run_id: &str) {
        if let Ok(mut m) = self.runs.lock() {
            m.remove(run_id);
        }
    }

    /// Cancel all runs (graceful shutdown).
    pub fn cancel_all(&self) {
        if let Ok(m) = self.runs.lock() {
            for h in m.values() {
                h.cancel.cancel();
            }
        }
    }
}

pub type SharedState = Arc<AppState>;

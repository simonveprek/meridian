//! Server configuration from environment variables (12-factor; see `.env.example`).

use std::net::SocketAddr;

use cascade_agents::OpenAiConfig;

#[derive(Debug, Clone)]
pub struct Config {
    pub addr: SocketAddr,
    pub database_url: String,
    /// `None` = allow any origin.
    pub cors_origins: Option<Vec<String>>,
    pub max_concurrent_runs: usize,
    pub json_logs: bool,
    pub openai: OpenAiConfig,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        let host = var("HOST").unwrap_or_else(|| "127.0.0.1".into());
        let port: u16 = var("PORT").map_or(Ok(8080), |p| p.parse())?;
        let addr: SocketAddr = format!("{host}:{port}").parse()?;
        let cors_origins = match var("CORS_ORIGINS").as_deref() {
            None | Some("*") => None,
            Some(list) => Some(
                list.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect(),
            ),
        };
        Ok(Self {
            addr,
            database_url: var("DATABASE_URL")
                .unwrap_or_else(|| "sqlite://cascade.db?mode=rwc".into()),
            cors_origins,
            max_concurrent_runs: var("MAX_CONCURRENT_RUNS")
                .and_then(|v| v.parse().ok())
                .unwrap_or(4),
            json_logs: var("LOG_FORMAT").is_some_and(|v| v == "json"),
            openai: OpenAiConfig::from_env(),
        })
    }
}

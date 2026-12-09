//! CASCADE backend server library: HTTP API, persistence and run worker.

pub mod api;
pub mod config;
pub mod contract;
pub mod db;
pub mod dto;
pub mod error;
pub mod runner;
pub mod state;
pub mod util;

use std::sync::Arc;

use anyhow::Context;
use axum::http::{HeaderValue, Method, header};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

use crate::config::Config;
use crate::state::AppState;

pub fn init_tracing(json: bool) {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,cascade_server=debug"));
    let builder = tracing_subscriber::fmt().with_env_filter(filter);
    if json {
        builder.json().init();
    } else {
        builder.init();
    }
}

fn cors(origins: Option<&[String]>) -> CorsLayer {
    let base = CorsLayer::new()
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([header::CONTENT_TYPE, header::ACCEPT, header::CACHE_CONTROL]);
    match origins {
        None => base.allow_origin(Any),
        Some(list) => base.allow_origin(
            list.iter()
                .filter_map(|o| HeaderValue::from_str(o).ok())
                .collect::<Vec<_>>(),
        ),
    }
}

/// The full application router with middleware.
pub fn app(state: Arc<AppState>) -> axum::Router {
    let cors = cors(state.config.cors_origins.as_deref());
    api::router(state)
        .layer(CompressionLayer::new())
        .layer(cors)
        .layer(TraceLayer::new_for_http())
}

async fn shutdown_signal(state: Arc<AppState>) {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
    tracing::info!("shutting down, cancelling running simulations");
    state.cancel_all();
}

/// Run the HTTP server until SIGINT/SIGTERM.
pub async fn serve() -> anyhow::Result<()> {
    let config = Config::from_env()?;
    init_tracing(config.json_logs);
    let pool = db::connect(&config.database_url)
        .await
        .context("opening database")?;
    let orphaned = db::fail_orphaned_runs(&pool).await?;
    if orphaned > 0 {
        tracing::warn!(orphaned, "marked runs from a previous process as failed");
    }
    let addr = config.addr;
    let state = Arc::new(AppState::new(pool, config));
    tracing::info!(
        %addr,
        llm = state.llm.is_configured(),
        model = %state.llm.config.model,
        "CASCADE API listening; docs at http://{addr}/docs"
    );
    let app = app(state.clone());
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal(state))
        .await?;
    Ok(())
}

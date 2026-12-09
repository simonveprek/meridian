//! SQLite persistence (WAL, embedded migrations). Queries are runtime-checked so the build
//! does not need a database.

use std::str::FromStr;
use std::time::Duration;

use cascade_agents::orchestrator::AgentPolicyKind;
use cascade_engine::metrics::{Indicators, RunSummary};
use cascade_engine::{AgentDecision, Frame, ProposedDecision, SimulationRecord, WorldEvent};
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Row, SqlitePool};

use crate::dto::{RunInfo, RunStatus, ScenarioKind};
use crate::util::{now, round_floats};

/// Decimal places kept for persisted frames.
pub const FRAME_DECIMALS: i32 = 5;

pub async fn connect(url: &str) -> anyhow::Result<SqlitePool> {
    let opts = SqliteConnectOptions::from_str(url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(10));
    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(opts)
        .await?;
    sqlx::migrate!("../../migrations").run(&pool).await?;
    Ok(pool)
}

/// Runs left running by a previous process can never finish.
pub async fn fail_orphaned_runs(pool: &SqlitePool) -> anyhow::Result<u64> {
    let r = sqlx::query(
        "UPDATE runs SET status = 'failed', error = 'server restarted while running', finished_at = ?
         WHERE status IN ('queued', 'running')",
    )
    .bind(now())
    .execute(pool)
    .await?;
    Ok(r.rows_affected())
}

#[derive(Debug, Clone)]
pub struct NewRun<'a> {
    pub id: &'a str,
    pub comparison_id: Option<&'a str>,
    pub world_id: &'a str,
    pub scenario: ScenarioKind,
    pub agent_policy: AgentPolicyKind,
    pub label: Option<&'a str>,
    pub request: &'a Value,
    pub events: &'a [WorldEvent],
    pub seed: u64,
    pub horizon_days: u32,
    pub dataset_version: &'a str,
    pub replay_of: Option<&'a str>,
}

fn policy_str(p: AgentPolicyKind) -> &'static str {
    match p {
        AgentPolicyKind::None => "none",
        AgentPolicyKind::RuleBased => "rule_based",
        AgentPolicyKind::Llm => "llm",
    }
}

pub async fn insert_comparison(
    pool: &SqlitePool,
    id: &str,
    world_id: &str,
    request: &Value,
) -> sqlx::Result<()> {
    sqlx::query("INSERT INTO comparisons (id, world_id, request, created_at) VALUES (?, ?, ?, ?)")
        .bind(id)
        .bind(world_id)
        .bind(request.to_string())
        .bind(now())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn insert_run(pool: &SqlitePool, r: &NewRun<'_>) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO runs (id, comparison_id, world_id, scenario, agent_policy, label, status, request, events,
                           seed, horizon_days, engine_version, dataset_version, replay_of, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(r.id)
    .bind(r.comparison_id)
    .bind(r.world_id)
    .bind(r.scenario.as_str())
    .bind(policy_str(r.agent_policy))
    .bind(r.label)
    .bind(r.request.to_string())
    .bind(serde_json::to_string(r.events)?)
    .bind(r.seed as i64)
    .bind(i64::from(r.horizon_days))
    .bind(cascade_engine::ENGINE_VERSION)
    .bind(r.dataset_version)
    .bind(r.replay_of)
    .bind(now())
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn mark_running(pool: &SqlitePool, id: &str) -> sqlx::Result<()> {
    sqlx::query("UPDATE runs SET status = 'running', started_at = ? WHERE id = ?")
        .bind(now())
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn finish_run(
    pool: &SqlitePool,
    id: &str,
    status: RunStatus,
    summary: Option<&RunSummary>,
    digest: Option<&str>,
    error: Option<&str>,
) -> anyhow::Result<()> {
    sqlx::query("UPDATE runs SET status = ?, summary = ?, digest = ?, error = ?, finished_at = ? WHERE id = ?")
        .bind(status.as_str())
        .bind(summary.map(serde_json::to_string).transpose()?)
        .bind(digest)
        .bind(error)
        .bind(now())
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Persist one tick: frame, metrics and the records created during it.
pub async fn save_tick(
    pool: &SqlitePool,
    run_id: &str,
    frame: &Frame,
    records: &[SimulationRecord],
) -> anyhow::Result<()> {
    let mut v = serde_json::to_value(frame)?;
    round_floats(&mut v, FRAME_DECIMALS);
    let mut tx = pool.begin().await?;
    sqlx::query("INSERT OR REPLACE INTO frames (run_id, tick, data) VALUES (?, ?, ?)")
        .bind(run_id)
        .bind(i64::from(frame.tick))
        .bind(v.to_string())
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT OR REPLACE INTO metrics (run_id, tick, data) VALUES (?, ?, ?)")
        .bind(run_id)
        .bind(i64::from(frame.tick))
        .bind(serde_json::to_string(&frame.indicators)?)
        .execute(&mut *tx)
        .await?;
    for r in records {
        insert_record(&mut tx, run_id, r).await?;
    }
    sqlx::query("UPDATE runs SET progress_tick = ? WHERE id = ?")
        .bind(i64::from(frame.tick))
        .bind(run_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn insert_record(
    tx: &mut sqlx::SqliteConnection,
    run_id: &str,
    r: &SimulationRecord,
) -> anyhow::Result<()> {
    sqlx::query("INSERT OR REPLACE INTO records (run_id, sequence, tick, kind, severity, data) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(run_id)
        .bind(r.sequence as i64)
        .bind(i64::from(r.tick))
        .bind(serde_json::to_value(r.kind)?.as_str().unwrap_or_default().to_string())
        .bind(serde_json::to_value(r.severity)?.as_str().unwrap_or_default().to_string())
        .bind(serde_json::to_string(r)?)
        .execute(tx)
        .await?;
    Ok(())
}

/// Persist a decision round plus the records it created and the raw proposals (for replay).
pub async fn save_decisions(
    pool: &SqlitePool,
    run_id: &str,
    start_seq: i64,
    decisions: &[AgentDecision],
    records: &[SimulationRecord],
    proposals: &[(u32, ProposedDecision)],
    start_proposal_seq: i64,
) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;
    for (i, d) in decisions.iter().enumerate() {
        sqlx::query("INSERT OR REPLACE INTO decisions (run_id, seq, agent_id, observed_tick, policy, data) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(run_id)
            .bind(start_seq + i as i64)
            .bind(&d.agent_id)
            .bind(i64::from(d.observed_tick))
            .bind(serde_json::to_value(d.policy)?.as_str().unwrap_or_default().to_string())
            .bind(serde_json::to_string(d)?)
            .execute(&mut *tx)
            .await?;
    }
    for r in records {
        insert_record(&mut tx, run_id, r).await?;
    }
    for (i, (t, p)) in proposals.iter().enumerate() {
        sqlx::query("INSERT OR REPLACE INTO proposals (run_id, seq, observed_tick, data) VALUES (?, ?, ?, ?)")
            .bind(run_id)
            .bind(start_proposal_seq + i as i64)
            .bind(i64::from(*t))
            .bind(serde_json::to_string(p)?)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

fn row_to_run(row: &sqlx::sqlite::SqliteRow) -> anyhow::Result<RunInfo> {
    let scenario: String = row.try_get("scenario")?;
    let policy: String = row.try_get("agent_policy")?;
    let status: String = row.try_get("status")?;
    let events: String = row.try_get("events")?;
    let summary: Option<String> = row.try_get("summary")?;
    Ok(RunInfo {
        id: row.try_get("id")?,
        comparison_id: row.try_get("comparison_id")?,
        world_id: row.try_get("world_id")?,
        scenario: serde_json::from_value(Value::String(scenario))?,
        agent_policy: serde_json::from_value(Value::String(policy))?,
        label: row.try_get("label")?,
        status: RunStatus::parse(&status),
        seed: row.try_get::<i64, _>("seed")? as u64,
        horizon_days: row.try_get::<i64, _>("horizon_days")? as u32,
        engine_version: row.try_get("engine_version")?,
        dataset_version: row.try_get("dataset_version")?,
        replay_of: row.try_get("replay_of")?,
        progress_tick: row.try_get::<i64, _>("progress_tick")? as u32,
        events: serde_json::from_str(&events)?,
        summary: summary.map(|s| serde_json::from_str(&s)).transpose()?,
        digest: row.try_get("digest")?,
        error: row.try_get("error")?,
        created_at: row.try_get("created_at")?,
        started_at: row.try_get("started_at")?,
        finished_at: row.try_get("finished_at")?,
    })
}

pub async fn get_run(pool: &SqlitePool, id: &str) -> anyhow::Result<Option<RunInfo>> {
    let row = sqlx::query("SELECT * FROM runs WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    row.as_ref().map(row_to_run).transpose()
}

pub async fn get_run_request(pool: &SqlitePool, id: &str) -> anyhow::Result<Option<Value>> {
    let row = sqlx::query("SELECT request FROM runs WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    row.map(|r| -> anyhow::Result<Value> {
        Ok(serde_json::from_str(&r.try_get::<String, _>("request")?)?)
    })
    .transpose()
}

pub async fn list_runs(
    pool: &SqlitePool,
    limit: u32,
    comparison_id: Option<&str>,
) -> anyhow::Result<Vec<RunInfo>> {
    let rows =
        match comparison_id {
            Some(c) => sqlx::query(
                "SELECT * FROM runs WHERE comparison_id = ? ORDER BY created_at, scenario LIMIT ?",
            )
            .bind(c)
            .bind(i64::from(limit))
            .fetch_all(pool)
            .await?,
            None => {
                sqlx::query("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?")
                    .bind(i64::from(limit))
                    .fetch_all(pool)
                    .await?
            }
        };
    rows.iter().map(row_to_run).collect()
}

pub async fn get_comparison(
    pool: &SqlitePool,
    id: &str,
) -> anyhow::Result<Option<(String, String)>> {
    let row = sqlx::query("SELECT world_id, created_at FROM comparisons WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?;
    row.map(|r| -> anyhow::Result<_> { Ok((r.try_get("world_id")?, r.try_get("created_at")?)) })
        .transpose()
}

pub async fn get_frames(
    pool: &SqlitePool,
    run_id: &str,
    from_tick: u32,
) -> anyhow::Result<Vec<Value>> {
    let rows = sqlx::query("SELECT data FROM frames WHERE run_id = ? AND tick >= ? ORDER BY tick")
        .bind(run_id)
        .bind(i64::from(from_tick))
        .fetch_all(pool)
        .await?;
    rows.iter()
        .map(|r| Ok(serde_json::from_str(&r.try_get::<String, _>("data")?)?))
        .collect()
}

pub async fn get_frame(
    pool: &SqlitePool,
    run_id: &str,
    tick: u32,
) -> anyhow::Result<Option<Value>> {
    let row = sqlx::query("SELECT data FROM frames WHERE run_id = ? AND tick = ?")
        .bind(run_id)
        .bind(i64::from(tick))
        .fetch_optional(pool)
        .await?;
    row.map(|r| -> anyhow::Result<Value> {
        Ok(serde_json::from_str(&r.try_get::<String, _>("data")?)?)
    })
    .transpose()
}

/// Typed frames (for analysis); values are rounded to [`FRAME_DECIMALS`].
pub async fn get_typed_frames(pool: &SqlitePool, run_id: &str) -> anyhow::Result<Vec<Frame>> {
    get_frames(pool, run_id, 0)
        .await?
        .into_iter()
        .map(|v| Ok(serde_json::from_value(v)?))
        .collect()
}

pub async fn get_metrics(
    pool: &SqlitePool,
    run_id: &str,
) -> anyhow::Result<Vec<(u32, Indicators)>> {
    let rows = sqlx::query("SELECT tick, data FROM metrics WHERE run_id = ? ORDER BY tick")
        .bind(run_id)
        .fetch_all(pool)
        .await?;
    rows.iter()
        .map(|r| {
            Ok((
                r.try_get::<i64, _>("tick")? as u32,
                serde_json::from_str(&r.try_get::<String, _>("data")?)?,
            ))
        })
        .collect()
}

pub async fn get_records(pool: &SqlitePool, run_id: &str) -> anyhow::Result<Vec<SimulationRecord>> {
    let rows = sqlx::query("SELECT data FROM records WHERE run_id = ? ORDER BY sequence")
        .bind(run_id)
        .fetch_all(pool)
        .await?;
    rows.iter()
        .map(|r| Ok(serde_json::from_str(&r.try_get::<String, _>("data")?)?))
        .collect()
}

pub async fn get_decisions(pool: &SqlitePool, run_id: &str) -> anyhow::Result<Vec<AgentDecision>> {
    let rows = sqlx::query("SELECT data FROM decisions WHERE run_id = ? ORDER BY seq")
        .bind(run_id)
        .fetch_all(pool)
        .await?;
    rows.iter()
        .map(|r| Ok(serde_json::from_str(&r.try_get::<String, _>("data")?)?))
        .collect()
}

pub async fn get_proposals(
    pool: &SqlitePool,
    run_id: &str,
) -> anyhow::Result<Vec<(u32, ProposedDecision)>> {
    let rows =
        sqlx::query("SELECT observed_tick, data FROM proposals WHERE run_id = ? ORDER BY seq")
            .bind(run_id)
            .fetch_all(pool)
            .await?;
    rows.iter()
        .map(|r| {
            Ok((
                r.try_get::<i64, _>("observed_tick")? as u32,
                serde_json::from_str(&r.try_get::<String, _>("data")?)?,
            ))
        })
        .collect()
}

pub async fn log_llm_call(
    pool: &SqlitePool,
    kind: &str,
    run_id: Option<&str>,
    request: &Value,
    response: Option<&Value>,
    error: Option<&str>,
) {
    let res = sqlx::query("INSERT INTO llm_calls (kind, run_id, request, response, error, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(kind)
        .bind(run_id)
        .bind(request.to_string())
        .bind(response.map(Value::to_string))
        .bind(error)
        .bind(now())
        .execute(pool)
        .await;
    if let Err(e) = res {
        tracing::warn!(error = %e, "failed to log LLM call");
    }
}

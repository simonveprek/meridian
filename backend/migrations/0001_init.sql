-- CASCADE persistence: append-only run log plus per-tick snapshots.
CREATE TABLE IF NOT EXISTS comparisons (
    id          TEXT PRIMARY KEY,
    world_id    TEXT NOT NULL,
    request     TEXT NOT NULL,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
    id              TEXT PRIMARY KEY,
    comparison_id   TEXT REFERENCES comparisons (id) ON DELETE SET NULL,
    world_id        TEXT NOT NULL,
    scenario        TEXT NOT NULL,
    agent_policy    TEXT NOT NULL,
    label           TEXT,
    status          TEXT NOT NULL,
    request         TEXT NOT NULL,
    events          TEXT NOT NULL,
    seed            INTEGER NOT NULL,
    horizon_days    INTEGER NOT NULL,
    engine_version  TEXT NOT NULL,
    dataset_version TEXT NOT NULL,
    replay_of       TEXT REFERENCES runs (id) ON DELETE SET NULL,
    progress_tick   INTEGER NOT NULL DEFAULT 0,
    summary         TEXT,
    digest          TEXT,
    error           TEXT,
    created_at      TEXT NOT NULL,
    started_at      TEXT,
    finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS runs_comparison ON runs (comparison_id);
CREATE INDEX IF NOT EXISTS runs_created ON runs (created_at DESC);

CREATE TABLE IF NOT EXISTS frames (
    run_id  TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    tick    INTEGER NOT NULL,
    data    TEXT NOT NULL,
    PRIMARY KEY (run_id, tick)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS records (
    run_id      TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    sequence    INTEGER NOT NULL,
    tick        INTEGER NOT NULL,
    kind        TEXT NOT NULL,
    severity    TEXT NOT NULL,
    data        TEXT NOT NULL,
    PRIMARY KEY (run_id, sequence)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS records_tick ON records (run_id, tick);

CREATE TABLE IF NOT EXISTS decisions (
    run_id          TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    agent_id        TEXT NOT NULL,
    observed_tick   INTEGER NOT NULL,
    policy          TEXT NOT NULL,
    data            TEXT NOT NULL,
    PRIMARY KEY (run_id, seq)
) WITHOUT ROWID;

-- Proposals exactly as submitted to the engine; replays re-apply these without any LLM call.
CREATE TABLE IF NOT EXISTS proposals (
    run_id          TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    observed_tick   INTEGER NOT NULL,
    data            TEXT NOT NULL,
    PRIMARY KEY (run_id, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS metrics (
    run_id  TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    tick    INTEGER NOT NULL,
    data    TEXT NOT NULL,
    PRIMARY KEY (run_id, tick)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS llm_calls (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL,
    run_id      TEXT,
    request     TEXT NOT NULL,
    response    TEXT,
    error       TEXT,
    created_at  TEXT NOT NULL
);

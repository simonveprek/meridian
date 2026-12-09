# CASCADE backend

> Every event has consequences.

Rust backend for CASCADE, a global supply-chain simulator: a deterministic simulation engine, a graph of
economic dependencies (synthetic, calibrated) and multi-agent AI on top.

**AI decides, the engine computes.** The LLM interprets events, proposes agent actions and explains results.
The engine validates every proposal and is the only thing that changes state. Every number shown to users
comes from the engine.

- Frontend guide (Czech, for the Three.js frontend): [docs/FRONTEND.md](docs/FRONTEND.md)
- Architecture and model details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Live API docs: `http://127.0.0.1:8080/docs` (Swagger UI), `/api/openapi.json`

## Quick start

```bash
cp .env.example .env      # add OPENAI_API_KEY (optional: without it, LLM features fall back to rules)
cargo run -p cascade-server
# or with Docker
docker compose up --build
```

Requires the stable Rust toolchain (pinned via `rust-toolchain.toml`).

## Workspace

| Crate                              | Role                                                                                                                                                                                                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/engine` (`cascade-engine`) | Pure, deterministic library: world model, synthetic calibrated world, events, tick loop (Leontief production, order-up-to ordering, proportional rationing, shipments with lead times, prices), indicators, causal event log, agent action validation. No IO, no clock, no hash-map iteration. |
| `crates/agents` (`cascade-agents`) | Rule-based adaptive policy, LLM agent (OpenAI Responses API + function calling), event interpreter (strict JSON schema), AI analyst with citation checking, run orchestrator (parallel LLM calls, stable application order, fallback, replay).                                                 |
| `crates/server` (`cascade-server`) | Axum HTTP API, SSE streaming, SQLite persistence (sqlx, WAL, embedded migrations), background run workers, OpenAPI (utoipa) and contract export.                                                                                                                                               |

Generated contract for the frontend lives in `../shared/`: `openapi.json`, `types/*.ts` (ts-rs) and
`mock-replay.json` (a real engine run of the pandemic preset).

## Commands

The task runner is [`just`](https://github.com/casey/just). Run `just --list` to see all recipes.

| Command         | What it does                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------- |
| `just dev`      | Start the API server                                                                         |
| `just test`     | Run all tests with cargo-nextest                                                             |
| `just lint`     | rustfmt check, clippy (pedantic, `-D warnings`), taplo, dprint, typos                        |
| `just fmt`      | Format Rust, TOML, JSON, Markdown, YAML                                                      |
| `just contract` | Regenerate `../shared/openapi.json`, `../shared/types/*.ts` and `../shared/mock-replay.json` |
| `just deny`     | cargo-deny (licenses, advisories, bans)                                                      |
| `just machete`  | Find unused dependencies                                                                     |
| `just check`    | Everything CI runs (fmt-check, lint, test, deny, typos)                                      |

Without `just`:

```bash
cargo run -p cascade-server                                  # serve
cargo run -p cascade-server -- export-contract ../shared     # OpenAPI + mock replay
cargo nextest run --workspace                                # tests (or: cargo test --workspace)
cargo clippy --workspace --all-targets -- -D warnings
```

## Configuration

All configuration comes from environment variables (`.env` is loaded automatically).

| Variable                  | Default                        | Meaning                                                          |
| ------------------------- | ------------------------------ | ---------------------------------------------------------------- |
| `HOST`                    | `127.0.0.1`                    | Bind address (`0.0.0.0` for LAN or Docker)                       |
| `PORT`                    | `8080`                         | HTTP port                                                        |
| `DATABASE_URL`            | `sqlite://cascade.db?mode=rwc` | SQLite database                                                  |
| `CORS_ORIGINS`            | `*`                            | Comma-separated allowed origins, or `*`                          |
| `RUST_LOG`                | `info,cascade_server=debug`    | Log filter                                                       |
| `LOG_FORMAT`              | `pretty`                       | `pretty` or `json`                                               |
| `MAX_CONCURRENT_RUNS`     | `4`                            | Runs executing at once (the rest are queued)                     |
| `OPENAI_API_KEY`          | –                              | Enables the LLM interpreter, agents and analyst                  |
| `OPENAI_BASE_URL`         | `https://api.openai.com/v1`    | API base URL                                                     |
| `OPENAI_MODEL`            | `gpt-5.6-sol`                  | Model for event interpretation and the analyst                   |
| `OPENAI_AGENT_MODEL`      | = `OPENAI_MODEL`               | Model for the economic agents                                    |
| `OPENAI_REASONING_EFFORT` | `low`                          | `minimal`/`low`/`medium`/`high`, or `none` to omit the parameter |
| `OPENAI_TIMEOUT_SECS`     | `60`                           | Per-request timeout                                              |
| `OPENAI_MAX_CONCURRENCY`  | `8`                            | Parallel agent calls per decision round                          |

**LLM notes.** The default model is `gpt-5.6-sol`, which OpenAI recommends for production use. The newer
GPT-6.2 models (`gpt-6.2-astra`, `gpt-6.2-sol`) need separate access approval from OpenAI. Set
`OPENAI_MODEL` once your account has it. Without a key everything still works: `/api/events/interpret`
returns 503 (build events manually and check them with `/api/events/validate`), LLM agents fall back to
the rule-based policy (logged as `agent_fallback`), and the analyst returns a deterministic causal trace.

## Scenarios

- `baseline`: no shock. A test checks it stays a steady state for the whole horizon.
- `disrupted`: shock, no extraordinary adaptation.
- `adaptive_rules`: shock plus deterministic rule-based agents.
- `adaptive_llm`: shock plus LLM agents, with a rule-based fallback per decision.

`POST /api/comparisons` runs all four from the same initial state, seed and shocks. Preset events
(`GET /api/scenarios`): **pandemic** in East Asian electronics, **war** cutting Russian energy and
metals, **aviation**: European airspace closure plus a global air-cargo crunch.

## Determinism and replay

- The engine has a stable entity order, explicit conflict resolution (agent-id order, one owner per
  edge per round), its own seeded `SplitMix64` PRNG, and no wall clock or IO.
- Agent proposals are stored exactly as submitted (`proposals` table) together with validation outcomes.
- A replay (`replayOfRunId`) re-applies the stored proposals without calling any model.
- `POST /api/runs/{id}/verify` re-executes a run and compares the SHA-256 digest of all frames:
  `identical: true` means bit-identical.
- Every run records engine version, dataset version, seed and the fully resolved request.

## Testing

`cargo nextest run --workspace` covers:

- the acceptance table from the spec (§15): stable baseline, capacity limits, input exhaustion,
  lead times, competing orders, invalid actions rejected without state change, replay identity,
  shared initial state across scenarios, LLM outage fallback, no negative inventory or NaN
- property tests (proptest) for engine invariants under random shocks
- unit tests for world calibration (flows balance with production), event resolution, the
  interpreter and analyst conversions, and JSON helpers

## Tooling

- rustfmt (`rustfmt.toml`) and clippy (`all` plus `pedantic`, workspace lints in `Cargo.toml`, `-D warnings` in CI)
- taplo (TOML), dprint (JSON, Markdown, YAML, Dockerfile), typos (spelling)
- cargo-deny (licenses, advisories, duplicate versions), cargo-machete (unused dependencies)
- cargo-nextest (test runner), prek (fast pre-commit hooks, `.pre-commit-config.yaml`), just (task runner)

## Layout

```text
backend/
  Cargo.toml              workspace, shared dependencies and lints
  crates/
    engine/               deterministic simulation library
    agents/               LLM + rule-based agents, interpreter, analyst, orchestrator
    server/               HTTP API, SSE, SQLite, workers, contract export
  migrations/             SQLite schema (embedded at compile time)
  docs/                   FRONTEND.md, ARCHITECTURE.md
  .env.example            configuration template
  Dockerfile, docker-compose.yml, justfile
../shared/                generated frontend contract (openapi.json, types/, mock-replay.json)
```

## Data disclaimer

The world `global-mvp-v1` is **synthetic**: plausible and internally consistent (a Leontief fixed point),
but not real economic statistics. Results are explorations of "what if", not forecasts.

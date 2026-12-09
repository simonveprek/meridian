# CASCADE backend architecture

```mermaid
flowchart TD
    UI[Three.js frontend] <-->|REST + SSE| API[Axum API]
    API --> EI[Event Interpreter - LLM, strict JSON schema]
    EI --> V[validate_event]
    V --> API
    API --> W[Run worker]
    W --> O[Orchestrator]
    O --> E[Engine: Simulation::step]
    O -->|same snapshot| A[Agents: LLM tool loop / rules]
    A -->|ProposedDecision| SV[submit_decisions: validation]
    SV -->|scheduled for t+1| E
    E --> S[(SQLite: frames, records, decisions, proposals, metrics)]
    S --> API
    S --> AN[Analyst - LLM, cited record ids]
    AN --> API
```

## World model (`cascade_engine::model`, `world`)

- A directed weighted graph. Nodes are `country:sector` (14 economies including `ROW`, 6 producing sectors
  plus `households`), and edges are supplier → buyer relations for one commodity over one transport mode
  (`domestic`, `road`, `rail`, `sea`, `air`, `pipeline`).
- Calibration: final demand per country, then sourcing shares (home bias, export strength, distance
  gravity, top-3 foreign suppliers), then a Leontief fixed point `x = A x + f`. Coefficients are then exact
  (`inflow_c = coef_c × output`), so the baseline is a steady state.
- Sea routes carry ordered chokepoints (Malacca, Bab-el-Mandeb, Suez, Gibraltar, Hormuz, Bosporus, Panama).
- Electronics (35 %) and consumer goods (8 %) split intercontinental flow into air and sea edges.
- Disabled candidate edges cover alternative suppliers and air alternatives. Agents can activate them.
- Inventories start at safety-stock targets, and pipelines are pre-filled with in-transit shipments.

## Tick (`cascade_engine::sim`)

1. Events: recompute multipliers. Concurrent shocks multiply and are then clamped to metric ranges
   (capacity, demand and trade 0–3; lead time 0.5–10; cost 0.5–20).
2. Receive due shipments.
3. Apply actions validated in the previous round.
4. Production: `min(capacity × mult, plan, min_i inventory_i / coef_i)`. The plan follows a smoothed demand
   estimate plus an output-buffer correction. `limitedBy` records the binding constraint.
5. Household consumption with price elasticity on the previous tick's consumer prices.
6. Orders: order-up-to with pipeline, `use + (use × safety + Σ share × use × (L − 1) − (inventory + in_transit)) / adj`,
   capped at `maxOrderMultiple × use`. The total is split by planned flow per edge and clipped by effective
   edge capacity. Unfilled volume is lost, not silently rerouted (rerouting is the agents' job).
   Dispatch uses proportional rationing when requests exceed stock.
7. Prices: shortage-driven target times input cost pass-through, smoothed and clamped (relative indices).
8. Status changes (`ok`/`warning`/`critical`) emit records with `causeIds`: active events on the node or
   its disrupted inbound edges, plus the latest status record of non-ok suppliers. Invariants are checked
   (no negative or non-finite stock, production ≤ capacity, dispatched ≤ requested).

## Agents (`cascade_agents`)

- Eight aggregated actors (`world.agents`). Each observes only a local slice (`AgentObservation`): its
  nodes, inbound edges, candidate alternatives, market summary, relevant events and records.
- Decision timing: every `decisionIntervalDays` (default 7), plus event-driven rounds when a controlled
  node is in trouble (cooldown 4 days). All agents in a round observe the same snapshot.
- LLM agent: Responses API, read-only tools (`get_inventory`, `get_pending_orders`,
  `list_alternative_suppliers`, `get_market_summary`, `get_recent_events`) and then `submit_decision`
  (strict schema), with at most 5 turns. Errors, timeouts or malformed output fall back to the
  rule-based policy (`fallback_rule_based`, logged as `agent_fallback`).
- Rule-based policy: moves planned volume away from impaired edges to the best alternatives (by lead
  time when cover is low, by cost otherwise), raises safety stock during a disruption and reverts both
  afterwards. The logistics agent may only change the transport mode.
- Validation (`Simulation::submit_decisions`): ownership, references, quantities, capacity headroom,
  agent-kind permissions, and conflicts (one agent per edge or setting per round, processed in agent-id
  order). Rejections are logged as `action_rejected`.

## Persistence (`migrations/0001_init.sql`)

`comparisons`, `runs` (resolved request, seed, engine and dataset version, summary, digest), `frames`
(per tick, rounded to 5 decimals), `records` (append-only log), `decisions`, `proposals` (replay source),
`metrics`, `llm_calls` (audit of interpreter and analyst calls).

The writer persists each tick before broadcasting it. SSE clients load from the DB first, then follow
the live broadcast, so they never miss a tick.

## Reproducibility

The digest is SHA-256 over the canonical JSON of the full-precision frames. `verify` re-runs from stored
proposals and compares digests. LLM non-determinism is contained by storing proposals, not just text.

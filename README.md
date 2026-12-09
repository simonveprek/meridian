# Meridian

A global supply-chain simulator. Describe an event in plain language ("a pandemic locks down
electronics factories in Taiwan and China"), and watch it travel through a world of factories,
ports, sea lanes and households on a 3D globe.

Meridian is the frontend. The simulation itself runs in **CASCADE**, the Rust backend in
[`backend/`](backend/README.md).

> The world is synthetic and calibrated, not real trade data. Results are illustrations of how
> shocks propagate, not forecasts.

## What it does

- **Event in, consequences out.** Type an event or pick a preset. It is turned into structured
  economic effects (capacity cuts, closed chokepoints, demand shifts), validated by the engine,
  and simulated for 90 days.
- **Three runs of the same world.** Every scenario is simulated without the shock (baseline),
  with it (disrupted), and with companies adapting (adaptive), so each number has a reference.
- **Globe.** 14 economies, 68 sites, about a thousand supply lanes across sea, air, road, rail and
  pipeline, and 7 maritime chokepoints. Flows, shortages and country stress are drawn day by day.
- **Guided playback.** After a simulation the camera travels to each turning point while a caption
  explains what happened there, with local figures (demand met, output, hardest-hit sector,
  weakest supply lane). A side panel charts the world economy against the no-shock run: household
  demand met, industrial output, prices and trade volume, plus output by sector and the most
  affected countries.
- **Narration from the log.** The captions are written by an LLM from the engine's event log and
  must cite log records. Without an LLM, they are built directly from the log.
- **Analytics, country explorer, event log and a method page** for digging into a result.

**AI decides, the engine computes.** The LLM interprets events and explains results. Every number
on screen comes from the deterministic engine.

## Run it

You need Node 20+ and the stable Rust toolchain.

```bash
cd backend && cp .env.example .env
```

```bash
cd backend && cargo run --release -p cascade-server
```

```bash
npm install
```

```bash
npm run dev
```

The API listens on `http://127.0.0.1:8080` (Swagger UI at `/docs`) and the app on
`http://localhost:5173`.

If the backend is not reachable, the app falls back to a small in-browser mock engine and says so
with an amber "Mock engine" label.

### Frontend settings

| Variable        | Default                 | Meaning                                    |
| --------------- | ----------------------- | ------------------------------------------ |
| `VITE_API_URL`  | `http://127.0.0.1:8080` | Where the CASCADE API lives                |
| `VITE_USE_MOCK` | unset                   | Set to `1` to force the in-browser engine  |

### LLM settings

The LLM is optional. Without it, typed events are parsed by keywords, agents follow rules, and
narration comes straight from the log. Two ways to enable it, both in `backend/.env`:

- **OpenAI API:** set `OPENAI_API_KEY`.
- **ChatGPT subscription, no API key:** set `LLM_PROVIDER=codex` and point `CODEX_BIN` at the
  Codex CLI (the ChatGPT desktop app on macOS bundles one). Calls go through the official CLI
  using its own sign-in. `CODEX_MODEL` picks the model; a small one is enough.

With the Codex provider, each typed event costs one call and each simulation one narration call.
The eight economic agents stay rule-based unless `CODEX_AGENTS=1`, because a single adaptive run
makes about 130 agent calls and can exhaust a subscription's usage limit.

## Layout

```
src/
  api.ts            connects to CASCADE, falls back to the mock engine
  backend/adapt.ts  maps the API's world, events and replays to the UI's model
  story.ts          turns a run's log (or LLM findings) into playback beats
  globe/            three.js globe: lanes, shipments, stress, camera
  ui/               composer bar, guided playback, explorer, panels
  pages/            analytics and the method paper
  sim/              shared types, sea lanes, presets and the mock engine
backend/            CASCADE: engine, agents, Axum server (see its README)
shared/             generated contract: OpenAPI, TypeScript types, a sample replay
```

## Scripts

| Command             | What it does                        |
| ------------------- | ----------------------------------- |
| `npm run dev`       | Start the app with hot reload       |
| `npm run build`     | Typecheck and build to `dist/`      |
| `npm run typecheck` | TypeScript only                     |
| `npm run preview`   | Serve the production build          |

Backend commands (tests, lint, contract export) are in [`backend/README.md`](backend/README.md).

## Known limits

- The API has no authentication and allows any origin by default. Run it locally or behind
  something that adds both.
- The method page quotes the engine's default constants; if they change in
  `backend/crates/engine`, update `src/pages/Method.tsx` with them.
- The Codex provider has no automated tests.

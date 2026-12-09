<h1 align="center">Meridian</h1>

<p align="center">
  <b>A global supply-chain simulator.</b><br>
  Describe an event in plain language and watch it travel through factories, ports, sea lanes and
  households on a 3D globe.
</p>

<p align="center">
  <img src="docs/media/hero.gif" alt="The Meridian globe: supply lanes, shipments and stressed regions" width="820">
</p>

<p align="center">
  <img alt="Rust" src="https://img.shields.io/badge/engine-Rust-b7410e?logo=rust&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/UI-React%2019-149eca?logo=react&logoColor=white">
  <img alt="three.js" src="https://img.shields.io/badge/globe-three.js-000000?logo=threedotjs&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/store-SQLite-003b57?logo=sqlite&logoColor=white">
  <img alt="Deterministic" src="https://img.shields.io/badge/runs-deterministic%20%26%20replayable-2ea44f">
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#guided-playback">Guided playback</a> ·
  <a href="#dig-into-a-result">Analytics</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="backend/README.md">Backend (CASCADE)</a>
</p>

Meridian is the frontend. The simulation itself runs in **CASCADE**, the Rust backend in
[`backend/`](backend/README.md).

> [!NOTE]
> The world is synthetic and calibrated, not real trade data. Results are illustrations of how
> shocks propagate, not forecasts.

## How it works

<img src="docs/media/compose.gif" alt="Typing 'The Suez Canal closes for a month', reviewing the interpreted event and running it" width="100%">

1. **Describe an event** or pick a preset (pandemic in East Asia, Russian energy cut-off, European
   airspace closure). It is turned into structured economic effects: capacity cuts, closed
   chokepoints, slower or pricier lanes, demand shifts.
2. **Review it.** "What happens" lists every effect and assumption the interpreter made. Hold the
   button to run it.
3. **The engine simulates 90 days, three times** for the same world: without the shock
   (baseline), with it (disrupted), and with eight company agents adapting (adaptive), so every
   number has a reference.
4. **Watch the result**: guided playback, live charts, a log with causes, and analytics.

**AI decides, the engine computes.** The LLM interprets events and explains results. Every number
on screen comes from the deterministic engine.

```mermaid
flowchart LR
    U([Your sentence]) --> I[Interpreter<br/>LLM or keywords]
    I --> V{Engine<br/>validation}
    V -->|valid event| S[Simulation<br/>baseline · disrupted · adaptive]
    A[8 company agents<br/>LLM or rules] -->|proposed actions| V
    S -->|frames, log, decisions| DB[(SQLite)]
    DB --> G[Globe & playback]
    DB --> N[Narration<br/>cites log records]
    DB --> X[Analytics]
```

## Guided playback

<img src="docs/media/playback.gif" alt="Guided playback of the East Asia pandemic: the camera flies to each turning point" width="100%">

After a simulation the camera travels to each turning point while a caption explains what happened
there, with local figures: demand met, output, hardest-hit sector, weakest supply lane. The side
panel charts the world economy against the no-shock run: household demand met, industrial output,
prices and trade volume, plus output by sector and the most affected countries.

The captions are written by an LLM from the engine's event log and must cite log records. Without an
LLM, they are built directly from the log.

## The globe

<img src="docs/media/globe.jpg" alt="The globe with sea, air and road lanes, chokepoints and stressed regions" width="100%">

14 economies, 68 sites, about a thousand supply lanes across sea, air, road, rail and pipeline, and
7 maritime chokepoints. Flows, shipments in transit, shortages and country stress are drawn day by
day. Scrub the timeline or switch between the baseline, disrupted and adaptive runs at any moment.

## Dig into a result

<table>
  <tr>
    <td width="50%"><img src="docs/media/impact.jpg" alt="Impact panel: demand, output, prices and inventory against the baseline"></td>
    <td width="50%"><img src="docs/media/log.jpg" alt="Event log with output changes, shortages, recoveries and agent decisions"></td>
  </tr>
  <tr>
    <td><b>Impact.</b> Each indicator against the no-shock run, for the run you are viewing.</td>
    <td><b>Log.</b> Every output change, shortage, recovery and agent decision, with its causes.</td>
  </tr>
</table>

<img src="docs/media/analytics.png" alt="Analytics: headline numbers and key moments of the run" width="100%">

**Analytics** puts the three runs side by side: worst day per indicator, key moments, every
indicator over time, stress per country, output per sector, flow through each chokepoint, and what
each agent proposed and what the engine accepted.

<details>
<summary><b>Show the full analytics page</b></summary>
<br>
<img src="docs/media/analytics-full.png" alt="The full analytics page with all sections open" width="100%">
</details>

<details>
<summary><b>Method page</b></summary>
<br>
<img src="docs/media/method.png" alt="The method page: a working paper describing the model" width="100%">
</details>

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

| Variable        | Default                 | Meaning                                   |
| --------------- | ----------------------- | ----------------------------------------- |
| `VITE_API_URL`  | `http://127.0.0.1:8080` | Where the CASCADE API lives               |
| `VITE_USE_MOCK` | unset                   | Set to `1` to force the in-browser engine |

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

> [!TIP]
> Without an LLM the keyword interpreter understands modelled countries, sectors (energy, metals,
> electronics, automotive, food, consumer goods) and chokepoints (Suez, Panama, Malacca, Hormuz),
> for example "The Suez Canal closes for a month" or "Chip plants in Taiwan shut down for 6 weeks".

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
docs/media/         README GIFs and screenshots, and the script that records them
```

## Scripts

| Command             | What it does                  |
| ------------------- | ----------------------------- |
| `npm run dev`       | Start the app with hot reload |
| `npm run build`     | Typecheck and build to `dist/` |
| `npm run typecheck` | TypeScript only               |
| `npm run preview`   | Serve the production build    |

Backend commands (tests, lint, contract export) are in [`backend/README.md`](backend/README.md).

The README media is recorded from the running app with
[`docs/media/record.mjs`](docs/media/record.mjs) (headless Chrome via Playwright, GIFs via ffmpeg);
setup and usage are at the top of the script.

## Known limits

- The API has no authentication and allows any origin by default. Run it locally or behind
  something that adds both.
- The method page quotes the engine's default constants; if they change in
  `backend/crates/engine`, update `src/pages/Method.tsx` with them.
- The Codex provider has no automated tests.

## Presentation mode

For a talk, the app can replay one recorded session of the real engine instead of calling it: no backend, no language model, nothing to wait for.

```bash
VITE_PRESENTATION=1 npm run dev
```

- Whatever is typed is read as *"I want to order a gift for my girlfriend from China, but China attacked Taiwan"*.
- The playback gets 1×, 5×, 10× and 20× (keys `1` to `4`).
- `?present=1` in the address turns it on for one visit, `?present=0` turns it off.
- To record again, start the backend and run `VITE_PRESENTATION=record npm run dev`, type anything, approve it and wait for the narration. The answers land in `public/presentation.json.gz`.

The landing page lives in `site/` (Next.js). Pushing to `main` publishes it to GitHub Pages, with the app in presentation mode under `/app/`.

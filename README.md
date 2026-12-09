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
  <a href="#whitepaper">Whitepaper</a> ·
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

## Whitepaper

A short version of the model. The full text, with interactive figures, is the **Method** page in
the app; the code is [`backend/crates/engine/src/sim.rs`](backend/crates/engine/src/sim.rs).

### 1. The world is a calibrated input–output graph

Nodes are producing sectors $i$ (e.g. `TWN:electronics`) and households $h$ of 14 economies; edges
$e$ carry one good from one supplier to one buyer over one transport mode. Producer $i$ needs
$a_{ij}$ units of good $j$ per unit of output (fixed-proportions, Leontief technology). Baseline
output is the solution of the Leontief system, so every producer makes exactly what its customers
order:

```math
x = A\,x + f \quad\Longrightarrow\quad x = (I - A)^{-1} f
```

Inventories start at their safety-stock targets $\sigma_i$ (days of use) and every lane starts with
$\ell_e$ days of shipments already in transit.

### 2. Events are clamped multipliers

Every active effect multiplies one metric (capacity, demand, trade capacity, lead time, transport
cost) on the nodes or lanes it selects. Concurrent shocks multiply, and the product is clamped:

```math
\begin{gathered}
m_x(t) = \operatorname{clamp}\Bigl(\prod_{k \,\in\, \text{active}(t)} m_{k,x},\ m^{\min},\ m^{\max}\Bigr) \\
\ell^{\text{eff}}_e = \max\bigl(1,\ \operatorname{round}(\ell_e\, m^{\text{lead}}_e)\bigr)
\end{gathered}
```

Ranges: $[0, 3]$ for capacity, demand and trade capacity, $[0.5, 10]$ for lead time, $[0.5, 20]$ for
transport cost.

### 3. One day is eight steps in a fixed order

1. **Events** set the day's multipliers.
2. **Arrivals:** shipments whose lead time has elapsed land in the buyer's stock.
3. **Agent actions** validated the day before take effect.
4. **Production**, 5. **household demand**, 6. **orders and dispatch**, 7. **prices**, as below.
8. **Status and causes:** nodes that change status emit a record naming its causes, and the
   invariants are checked (no negative or non-finite stock, output within capacity, dispatch within
   orders).

**Production** is the smallest of capacity, plan and what the scarcest input allows. The plan meets
smoothed demand $\hat d_i$ and rebuilds an output buffer of $B = 3$ days over $\tau = 4$ days:

```math
y_i = \min\Bigl\{\ \kappa_i\, m^{\text{cap}}_i,\ \ \hat d_i + \frac{B\,\hat d_i - O_i}{\tau},\ \ \min_j \frac{I_{ij}}{a_{ij}}\ \Bigr\}
```

The binding term is recorded as `limitedBy` (`capacity` or `input:<good>`); that is the "limited by"
in the log.

**Household demand** reacts to the consumer price with elasticity $0.3$; whatever is not on the shelf
is lost and added to unmet demand:

```math
c_{hj} = \min\bigl\{\ D_{hj}\, m^{\text{dem}}_h\, p_{hj}^{-0.3},\ \ I_{hj}\ \bigr\}
```

**Orders** follow Sterman's anchoring-and-adjustment rule with the supply line counted. With daily use
$u_{ij}$, planned lane shares $s_e$, stock $I_{ij}$ and goods in transit $T_{ij}$:

```math
\begin{gathered}
q_{ij} = \operatorname{clamp}\Bigl(u_{ij} + \frac{\sigma_i\, u_{ij} + \sum_e s_e\, u_{ij}\,(\ell^{\text{eff}}_e - 1) - (I_{ij} + T_{ij})}{\tau},\ \ 0,\ \ 3\,u_{ij}\Bigr) \\
q_e = \min\bigl(s_e\, q_{ij},\ K_e\, m^{\text{cap}}_e\bigr)
\end{gathered}
```

**Dispatch** rations proportionally when a supplier holds less than it is asked for. Shipments land
after $\ell^{\text{eff}}_e$ days and nothing is lost in transit. Each supplier's demand estimate is
an exponential moving average of what it was asked for:

```math
\begin{gathered}
r_s = \min\Bigl(1,\ \frac{O_s}{\sum_{e \in \text{out}(s)} q_e}\Bigr),
\qquad
\text{ship}_e = r_s\, q_e \ \text{ arriving at } t + \ell^{\text{eff}}_e \\
\hat d_s \leftarrow \hat d_s + 0.3\,\Bigl(\sum_{e \in \text{out}(s)} q_e - \hat d_s\Bigr)
\end{gathered}
```

**Prices** are indices, $1$ at baseline. A producer's target rises with the share of orders it could
not fill and with $60\%$ of the rise in its delivered input costs (supplier price plus transport,
weighted by flow); the price moves a quarter of the way there each day and stays within
$[0.5, 5]$:

```math
\begin{gathered}
p^{*}_i = \bigl(1 + 1.5\,\text{shortage}_i\bigr)\Bigl(1 + 0.6\,\min\bigl(1, \textstyle\sum_j a_{ij}\bigr)\,\bigl(\bar p^{\,\text{in}}_i - 1\bigr)\Bigr) \\
p_i \leftarrow \operatorname{clamp}\bigl(p_i + 0.25\,(p^{*}_i - p_i),\ 0.5,\ 5\bigr)
\end{gathered}
```

### 4. Why the baseline is flat

With no event, stock sits at target and the pipeline holds exactly the expected
$\ell^{\text{eff}}_e - 1$ days of flow, so the correction term vanishes and every order equals use:

```math
\begin{gathered}
I_{ij} = \sigma_i\, u_{ij},\qquad T_{ij} = \sum_e s_e\, u_{ij}\,(\ell^{\text{eff}}_e - 1) \\
\Longrightarrow\quad q_{ij} = u_{ij},\qquad y_i = \hat d_i = x_i
\end{gathered}
```

Every indicator stays at $1.0$ for all 90 days (an acceptance test checks this to $10^{-6}$), so any
deviation in a scenario is caused by its events.

### 5. Determinism and replay

A run is a pure function of the world $W$, the events $E$, the seed and the engine version. The state
evolves by one fixed transition, and agents only ever contribute validated actions $A_t$ that take
effect the next day:

```math
\begin{gathered}
S_{t+1} = F\bigl(S_t,\ E_t,\ A_t\bigr) \\
H = \operatorname{SHA\text{-}256}\bigl(\text{frame}_0 \,\|\, \text{frame}_1 \,\|\, \cdots \,\|\, \text{frame}_T\bigr)
\end{gathered}
```

The engine has no clock, no IO and no unordered iteration (`BTreeMap`, sorted ids). The only
randomness is optional lead-time jitter from a built-in SplitMix64 generator, so the random stream
cannot change with a dependency upgrade. Language-model output is contained the same way: what is
stored and replayed is the validated proposal, never the text. `POST /api/runs/{id}/verify` re-runs
the simulation from the stored proposals, without calling any model, and compares digests:

```math
H_{\text{replay}} = H_{\text{original}} \iff \text{the run is reproduced bit for bit}
```

### 6. Reading the three runs

Every indicator is a ratio against baseline, for example household demand met, industrial output
and cross-border trade volume ($f_e$ is a lane's baseline flow):

```math
\text{DF}(t) = \frac{\sum_{h,j} c_{hj}(t)}{\sum_{h,j} D_{hj}\, m^{\text{dem}}_h\, p_{hj}^{-0.3}},
\quad
\text{PI}(t) = \frac{\sum_i y_i(t)}{\sum_i x_i},
\quad
\text{TV}(t) = \frac{\sum_{e \notin \text{domestic}} \text{ship}_e(t)}{\sum_{e \notin \text{domestic}} f_e}
```

The same world is run without the shock, with it, and with agents adapting, so each effect is a
difference of two runs:

```math
\text{damage} = \text{disrupted} - \text{baseline},
\qquad
\text{value of adaptation} = \text{adaptive} - \text{disrupted}
```

The second can be negative: agents competing for the same scarce supplier can make things worse,
and the engine shows it. The globe's country shading is the only number computed by the app rather
than the engine:

```math
S_c = \max\bigl\{\ 1 - \text{DF}_c,\ \ 0.7\,(1 - \text{PI}_c)\ \bigr\}
```

<details>
<summary><b>Constants (engine defaults)</b></summary>

| Symbol      | Meaning                                    | Value      |
| ----------- | ------------------------------------------ | ---------- |
| $B$         | output buffer, days of demand              | 3          |
| $\tau$      | adjustment time for stock and buffer gaps  | 4 days     |
| —           | order cap, multiple of daily use           | 3          |
| —           | demand smoothing (EMA weight)              | 0.3        |
| —           | price sensitivity to shortage              | 1.5        |
| —           | cost pass-through                          | 0.6        |
| —           | price smoothing                            | 0.25       |
| —           | household price elasticity                 | 0.3        |
| —           | price index range                          | 0.5–5      |
| $\sigma_i$  | safety stock: households 7, automotive 6, consumer goods 8, electronics 10, others 12 | days |
| —           | agent decision interval / trouble cooldown | 7 / 4 days |

</details>

References: Leontief (1936), Sterman (1989), Hallegatte (2008), Acemoglu et al. (2012), Inoue & Todo
(2019); the full list is on the Method page.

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

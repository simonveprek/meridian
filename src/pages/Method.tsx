// How the simulation works, written against the CASCADE backend (backend/docs/ARCHITECTURE.md,
// crates/engine/src/sim.rs). The figures read the live world, so they stay true when it changes;
// the constants quoted in the text are the engine's defaults and must be changed with it.
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { ChevronDown } from 'lucide-react';
import { SECTORS, SECTOR_LABEL } from '../sim/types';
import type { SectorId, World } from '../sim/types';

const R = String.raw;
const HORIZON = 90;

function M({ children }: { children: string }) {
  const html = useMemo(() => katex.renderToString(children, { throwOnError: false }), [children]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function Eq({ children }: { children: string }) {
  const html = useMemo(() => katex.renderToString(children, { displayMode: true, throwOnError: false }), [children]);
  return <div className="eq"><div dangerouslySetInnerHTML={{ __html: html }} /></div>;
}

const num = (v: number, d = 0) => v.toLocaleString('en-GB', { maximumFractionDigits: d, minimumFractionDigits: d });
const MODE_LABEL: Record<string, string> = { domestic: 'Domestic', road: 'Road', rail: 'Rail', sea: 'Sea', air: 'Air', pipeline: 'Pipeline', land: 'Land' };

/** Figure 1. Pick a buyer and a good; see who supplies it, how, and how long it takes. */
function Sourcing({ world }: { world: World }) {
  const [country, setCountry] = useState(() => (world.countryById.has('CZE') ? 'CZE' : world.countries[0].id));
  const buyers = world.nodes.filter((n) => n.countryId === country && n.inputs.length > 0);
  const [buyerId, setBuyerId] = useState('');
  const buyer = buyers.find((n) => n.id === buyerId) ?? buyers.find((n) => n.sector === 'automotive') ?? buyers[0];
  const [good, setGood] = useState<SectorId | ''>('');
  const input = buyer?.inputs.find((i) => i.commodity === good) ?? buyer?.inputs[0];

  const lanes = (input?.edges ?? []).map((i) => world.edges[i]).sort((a, b) => b.baseFlow - a.baseFlow);
  const total = lanes.reduce((a, e) => a + e.baseFlow, 0);
  const active = lanes.filter((e) => !e.candidate);
  const dormant = lanes.filter((e) => e.candidate);
  const lead = total > 0 ? active.reduce((a, e) => a + e.leadTime * e.baseFlow, 0) / total : 0;
  const name = (id: string) => world.countryById.get(id)?.name ?? id;

  return (
    <figure className="x-fig">
      <div className="x-controls">
        <label>Buyer in
          <select value={country} onChange={(e) => { setCountry(e.target.value); setBuyerId(''); setGood(''); }}>
            {world.countries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label>Who
          <select value={buyer?.id ?? ''} onChange={(e) => { setBuyerId(e.target.value); setGood(''); }}>
            {buyers.map((n) => <option key={n.id} value={n.id}>{n.kind === 'households' ? 'Households' : SECTOR_LABEL[n.sector!]}</option>)}
          </select>
        </label>
        <label>Needs
          <select value={input?.commodity ?? ''} onChange={(e) => setGood(e.target.value as SectorId)}>
            {buyer?.inputs.map((i) => <option key={i.commodity} value={i.commodity}>{SECTOR_LABEL[i.commodity]}</option>)}
          </select>
        </label>
      </div>
      {input && (
        <>
          <p className="x-lead">
            {buyer.kind === 'households' ? 'Households' : `${SECTOR_LABEL[buyer.sector!]} producers`} in {name(country)} use{' '}
            <b>{num(input.need, 1)}</b> units of {SECTOR_LABEL[input.commodity].toLowerCase()} a day
            {buyer.kind === 'sector' && <> ({num(input.coef, 2)} per unit of output)</>}, arriving after{' '}
            <b>{num(lead, 1)} days</b> on average over {active.length} {active.length === 1 ? 'lane' : 'lanes'}.
          </p>
          <ul className="x-bars">
            {active.map((e) => {
              const s = world.nodes[e.supplier];
              return (
                <li key={e.id}>
                  <span>{name(s.countryId)}</span>
                  <i><i style={{ width: `${(e.baseFlow / (active[0]?.baseFlow || 1)) * 100}%` }} /></i>
                  <b>{num((e.baseFlow / total) * 100)}%</b>
                  <small>{MODE_LABEL[e.transport ?? e.mode]} · {e.leadTime} {e.leadTime === 1 ? 'day' : 'days'}{e.chokepoints?.length ? ` · via ${e.chokepoints.join(', ').replace(/_/g, ' ')}` : ''}</small>
                </li>
              );
            })}
          </ul>
          {dormant.length > 0 && (
            <p className="x-note">
              Dormant alternatives an agent may switch on:{' '}
              {dormant.map((e) => `${name(world.nodes[e.supplier].countryId)} (${MODE_LABEL[e.transport ?? e.mode].toLowerCase()}, ${e.leadTime} d)`).join(', ')}.
            </p>
          )}
        </>
      )}
      <figcaption>Figure 1. Sourcing in the live world. Shares are of baseline daily flow.</figcaption>
    </figure>
  );
}

const STEPS: { title: string; body: ReactNode }[] = [
  {
    title: 'Events',
    body: <>Every active event contributes a multiplier to what it targets. Concurrent shocks multiply, and the product is clamped: capacity, demand and trade capacity to 0–3, lead time to 0.5–10, transport cost to 0.5–20.</>,
  },
  { title: 'Arrivals', body: <>Shipments whose lead time has elapsed land in the buyer's inventory. Nothing is lost in transit.</> },
  { title: 'Agent actions', body: <>Actions the engine validated in the previous round take effect now: adjusted orders, switched suppliers, new safety stock or production plans.</> },
  {
    title: 'Production',
    body: (
      <>
        Each producer plans to meet a smoothed estimate of demand <M>{R`\hat d_i`}</M> and to rebuild an output buffer of <M>{R`B=3`}</M> days over <M>{R`\tau=4`}</M> days.
        Output is the smallest of capacity, plan and what the scarcest input allows:
        <Eq>{R`y_i=\min\Bigl\{\kappa_i\,m^{\text{cap}}_i,\ \ \hat d_i+\frac{B\,\hat d_i-O_i}{\tau},\ \ \min_j\frac{I_{ij}}{a_{ij}}\Bigr\}`}</Eq>
        The engine records which of the three was binding; that is the “limited by” you see in the log.
      </>
    ),
  },
  {
    title: 'Household demand',
    body: (
      <>
        Households want their baseline amount, scaled by any demand shock and by yesterday's consumer price with elasticity 0.3. What is not on the shelf is lost and counted as unmet demand.
        <Eq>{R`c_{hj}=\min\bigl\{D_{hj}\,m^{\text{dem}}_h\,p_{hj}^{-0.3},\ I_{hj}\bigr\}`}</Eq>
      </>
    ),
  },
  {
    title: 'Orders and dispatch',
    body: (
      <>
        Buyers order what they use plus a correction that closes the gap between target and actual stock, counting goods already on the way, capped at three times daily use:
        <Eq>{R`q_{ij}=u_{ij}+\frac{u_{ij}\,\sigma_i+\sum_e s_e\,u_{ij}\,(\ell_e-1)-(I_{ij}+T_{ij})}{\tau},\qquad 0\le q_{ij}\le 3\,u_{ij}`}</Eq>
        The order is split across lanes by planned share and clipped by each lane's capacity. Volume a lane cannot carry is not rerouted by the engine; rerouting is the agents' job. A supplier short of stock rations every customer in proportion.
      </>
    ),
  },
  {
    title: 'Prices',
    body: (
      <>
        Prices are relative indices, 1 at baseline. A producer's target rises with the share of orders it could not fill and with 60% of the rise in its input costs; the price moves a quarter of the way there each day and stays within 0.5–5.
        <Eq>{R`p^{*}_i=\bigl(1+1.5\,\text{shortage}_i\bigr)\bigl(1+0.6\,\min(1,\textstyle\sum_j a_{ij})\,(\bar p^{\,\text{in}}_i-1)\bigr),\qquad p_i\leftarrow p_i+0.25\,(p^{*}_i-p_i)`}</Eq>
      </>
    ),
  },
  {
    title: 'Status and causes',
    body: <>Nodes that change status (ok, warning, critical) emit a record that names its causes: the events acting on the node or its inbound lanes, and the latest trouble record of its suppliers. Invariants are checked every day: no negative or non-finite stock, output within capacity, dispatch within orders.</>,
  },
];

/** Figure 2. The eight steps of one simulated day, one at a time. */
function Day() {
  const [at, setAt] = useState(3);
  return (
    <figure className="x-fig">
      <ol className="x-steps">
        {STEPS.map((s, i) => (
          <li key={s.title}><button aria-pressed={i === at} onClick={() => setAt(i)}><em>{i + 1}</em>{s.title}</button></li>
        ))}
      </ol>
      <div className="x-step" key={at}>{STEPS[at].body}</div>
      <figcaption>Figure 2. One day in the engine. The order is fixed, which is part of what makes runs reproducible.</figcaption>
    </figure>
  );
}

interface Section { id: string; title: string; body: ReactNode }

function sections(world: World): Section[] {
  const producers = world.nodes.filter((n) => n.kind === 'sector');
  const active = world.edges.filter((e) => !e.candidate);
  const modes = new Map<string, number>();
  for (const e of active) if (!e.hidden) modes.set(e.transport ?? e.mode, (modes.get(e.transport ?? e.mode) ?? 0) + e.baseFlow);
  const modeTotal = [...modes.values()].reduce((a, b) => a + b, 0);
  // Input coefficients as the world has them, averaged over the producers of each sector.
  const coef = (k: SectorId, j: SectorId) => {
    const of = producers.filter((n) => n.sector === k);
    const vals = of.map((n) => n.inputs.find((i) => i.commodity === j)?.coef ?? 0);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  const name = (id: string) => { const n = world.nodeById.get(id); const c = world.countryById.get(n?.countryId ?? id.split(':')[0])?.name ?? id; return n?.kind === 'households' ? `${c} households` : n?.sector ? `${c} ${SECTOR_LABEL[n.sector].toLowerCase()}` : c; };

  return [
    {
      id: 'idea', title: 'The idea',
      body: (
        <>
          <p>
            A disruption at one point of a production network does not stay there. A plant that loses an input cuts its
            output, its customers run down their stocks, and the shortfall travels downstream with a delay set by transport
            times and inventory buffers <cite>[1–4]</cite>. Meridian lets you describe an event in a sentence and watch that
            happen.
          </p>
          <p>
            The division of labour is strict: <b>AI decides, the engine computes.</b> A language model may read your
            sentence, propose what companies do, and explain the outcome. It never changes a number. Every quantity on
            screen comes from CASCADE, a deterministic simulation engine written in Rust, which validates each proposal
            before applying it.
          </p>
          <p>Every scenario is run three times on the same world, so each number has something to be compared with:</p>
          <ul className="p-list">
            <li><b>Baseline.</b> No event. By construction a steady state: every indicator stays where it starts.</li>
            <li><b>Disrupted.</b> The event happens and every company keeps its original sourcing.</li>
            <li><b>Adaptive.</b> The event happens and {world.agents.length} agents may re-source, re-stock and reroute.</li>
          </ul>
          <p>
            Disrupted minus baseline is the damage of the shock. Adaptive minus disrupted is what adaptation is worth, and
            it is not always positive: agents competing for the same scarce supplier can make things worse.
          </p>
        </>
      ),
    },
    {
      id: 'world', title: 'The world',
      body: (
        <>
          <p>
            The world is a directed graph. Its {world.nodes.length} nodes are either a producing sector of an economy or
            that economy's households: {world.countries.length} economies (one of them an aggregated Rest of World),{' '}
            {producers.length} producers in {SECTORS.length} sectors. Its {num(world.edges.length)} edges each carry one good
            from one supplier to one buyer over one transport mode; {num(active.length)} are in use at baseline and the
            rest are dormant alternatives.
          </p>
          <p>
            <b>The data is synthetic.</b> Volumes are normalised daily units at reference prices, calibrated to be
            internally consistent, not taken from trade statistics. Final demand per economy is set first; sourcing shares
            follow from a home bias per sector, each exporter's strength and a distance term, keeping the four strongest
            foreign suppliers; production then solves the Leontief system <M>{R`x=Ax+f`}</M> <cite>[1]</cite>, so that
            every producer makes exactly what its customers order.
          </p>
          <Sourcing world={world} />
          <table className="p-table">
            <caption>Table 1. Units of input (column) needed per unit of output (row), averaged over producers.</caption>
            <thead><tr><th>Output</th>{SECTORS.map((s) => <th key={s} className="r">{SECTOR_LABEL[s]}</th>)}</tr></thead>
            <tbody>
              {SECTORS.map((k) => (
                <tr key={k}><td>{SECTOR_LABEL[k]}</td>{SECTORS.map((j) => { const v = coef(k, j); return <td key={j} className="r num">{v > 0.0005 ? v.toFixed(2) : '·'}</td>; })}</tr>
              ))}
            </tbody>
          </table>
          <p>
            Lead times depend on the mode: one day at home, two by road and three by rail inside Europe, two to three by
            air, and by sea the route distance at 650 km a day plus four port days. A sea lane also lists the chokepoints
            it crosses (Malacca, Bab-el-Mandeb, Suez, Gibraltar, Hormuz, Bosporus, Panama), which is how closing a strait
            finds the lanes it affects.
          </p>
          <ul className="x-bars compact">
            {[...modes.entries()].sort((a, b) => b[1] - a[1]).map(([m, v]) => (
              <li key={m}><span>{MODE_LABEL[m] ?? m}</span><i><i style={{ width: `${(v / Math.max(...modes.values())) * 100}%` }} /></i><b>{num((v / modeTotal) * 100)}%</b></li>
            ))}
          </ul>
          <p className="x-caption">Share of cross-border baseline flow by transport mode.</p>
          <p>
            Inventories start at their safety-stock targets (7 days for households, 6 for automotive, 8 for consumer goods,
            10 for electronics, 12 for the rest) and every lane starts with its shipments already in transit.
          </p>
        </>
      ),
    },
    {
      id: 'day', title: 'One simulated day',
      body: (
        <>
          <p>
            Time advances in days, {HORIZON} of them. Each day runs the same eight steps in the same order. Select a step
            to see what it does.
          </p>
          <Day />
          <p>
            The ordering rule is the anchoring-and-adjustment rule Sterman estimated on human decision makers{' '}
            <cite>[7]</cite>, with full accounting of the supply line: <M>{R`\sigma_i`}</M> is the safety stock in days,{' '}
            <M>{R`T_{ij}`}</M> what is in transit, and the middle term the pipeline a buyer expects to have on the way in
            steady state. Only an unexpected shortfall raises orders, which keeps the baseline flat and limits the
            bullwhip effect. Inventories and rationing in the tradition of disaster-impact models <cite>[5, 6]</cite> set
            the pace of recovery.
          </p>
        </>
      ),
    },
    {
      id: 'events', title: 'Events',
      body: (
        <>
          <p>
            An event has a title, a window of days and a list of effects. Each effect multiplies one metric on a set of
            targets while the event is active.
          </p>
          <table className="p-table">
            <caption>Table 2. What an effect can change.</caption>
            <thead><tr><th>Metric</th><th>Acts on</th><th className="r">Range</th><th>Example</th></tr></thead>
            <tbody>
              <tr><td>Production capacity</td><td>Producers</td><td className="r num">0–3</td><td>Lockdown: 0.35</td></tr>
              <tr><td>Demand</td><td>Households</td><td className="r num">0–3</td><td>Panic buying: 1.4</td></tr>
              <tr><td>Trade capacity</td><td>Lanes</td><td className="r num">0–3</td><td>Port strike: 0.4</td></tr>
              <tr><td>Lead time</td><td>Lanes</td><td className="r num">0.5–10</td><td>Rerouting round Africa: 1.5</td></tr>
              <tr><td>Transport cost</td><td>Lanes</td><td className="r num">0.5–20</td><td>War-risk insurance: 1.3</td></tr>
            </tbody>
          </table>
          <p>
            Targets can be named as a sector (<code>TWN:electronics</code>, or <code>*:electronics</code> for all of them),
            a country, a single lane, a transport mode or a chokepoint. A filter narrows the selection by good, by mode,
            by trading partner and by direction (exports, imports or both).
          </p>
          <p>
            A typed sentence becomes such an event through the interpreter: a language model constrained to a strict
            schema and to the identifiers of this world. It must list every magnitude and duration it had to assume. The
            engine then resolves each effect to concrete producers and lanes and rejects anything out of range; the model
            gets one attempt to repair a rejected proposal. Effects that would select nothing, for instance a country
            named as its own trading partner, are widened and the change is noted among the assumptions. Without a
            language model, a keyword parser produces the same structure. You approve the reading before it runs.
          </p>
        </>
      ),
    },
    {
      id: 'agents', title: 'Agents',
      body: (
        <>
          <p>
            In the adaptive run, {world.agents.length} aggregated actors make decisions. Each sees only its own slice of
            the world: its nodes, its inbound lanes, the alternatives open to it, a market summary and recent records.
          </p>
          <ul className="x-agents">
            {world.agents.map((a) => (
              <li key={a.id}>
                <b>{a.name}</b><small>{a.kind}</small>
                <span>{a.controlledNodeIds.map(name).join(', ')}</span>
                <p>{a.objectives.join('. ')}.</p>
              </li>
            ))}
          </ul>
          <p>
            They decide every seven days, and sooner when a node they control is in trouble (at most once every four
            days). All agents in a round look at the same snapshot, so none reacts to another's move within the round.
            There are five actions: adjust an order, switch supplier (which includes switching on a dormant lane or
            another transport mode), set safety stock, adjust the production plan, or hold.
          </p>
          <p>
            The default policy is rule-based: move volume away from impaired lanes to the best alternative (fastest when
            cover is low, cheapest otherwise), raise safety stock during a disruption, and undo both afterwards. A
            language-model policy can replace it; it reads the same observation through read-only tools and submits the
            same action schema, and falls back to the rules on any error or timeout.
          </p>
          <p>
            Either way the engine validates every proposal: ownership, references, quantities, capacity headroom at the
            new supplier, what that kind of agent is allowed to do, and conflicts between agents in the same round.
            Accepted actions apply the next day. Rejections are logged with the reason.
          </p>
        </>
      ),
    },
    {
      id: 'reading', title: 'Reading the results',
      body: (
        <>
          <p>The charts and panels show indicators the engine computes each day, relative to baseline.</p>
          <table className="p-table">
            <caption>Table 3. Indicators.</caption>
            <thead><tr><th>Indicator</th><th>Meaning</th></tr></thead>
            <tbody>
              <tr><td>Household demand met</td><td>Share of what households wanted that was on the shelf.</td></tr>
              <tr><td>Industrial output</td><td>Total production over baseline production.</td></tr>
              <tr><td>Prices</td><td>Output-weighted average of the price indices, 100 at baseline.</td></tr>
              <tr><td>Trade volume</td><td>Goods dispatched on all lanes over baseline.</td></tr>
              <tr><td>Unmet demand</td><td>Running total of household demand that was lost.</td></tr>
              <tr><td>Recovery</td><td>First day after which demand met stays at or above 98%.</td></tr>
            </tbody>
          </table>
          <p>
            One number is computed by this app, not by the engine: the <b>stress</b> that shades a country on the globe,
          </p>
          <Eq>{R`S_c=\max\bigl\{\,1-\text{demand met}_c,\ \ 0.7\,(1-\text{output}_c)\,\bigr\}`}</Eq>
          <p>
            Shipments drawn on the globe are also a rendering: the engine reports the flow on each lane per day, and the
            app thins that into the moving dots you see.
          </p>
          <p>
            <b>Narration.</b> After a run, an analyst model may write the captions of the guided playback. It is given
            the run's log and must cite record identifiers; the backend checks that each cited record exists, and the app
            places each caption where its cited records point. If no model answers, captions are assembled directly from
            the log.
          </p>
        </>
      ),
    },
    {
      id: 'trust', title: 'What you can rely on',
      body: (
        <>
          <p>
            <b>Reproducible.</b> The engine has no clock, no IO and no unordered iteration. A run is identified by its
            world, events, seed and engine version, and stored with a SHA-256 digest of its full-precision frames.
            Re-running from the stored proposals must reproduce the digest. Language-model output is contained the same
            way: what is stored and replayed is the validated proposal, not the text.
          </p>
          <p>
            <b>Steady baseline.</b> With no event nothing moves: inventories sit at target, pipelines are full, orders
            equal use. Any deviation in a scenario is therefore caused by its events.
          </p>
          <p>
            <b>Traceable.</b> Every record names the records that caused it. Following those links from any shortage
            reaches an event in finitely many steps; that is the “because” trail in the explorer.
          </p>
          <p>
            <b>Guarded.</b> The engine checks its invariants every simulated day and fails the run loudly if stock goes
            negative, output exceeds capacity or more is dispatched than was ordered.
          </p>
        </>
      ),
    },
    {
      id: 'limits', title: 'Limits',
      body: (
        <ul className="p-list">
          <li>The world is synthetic. It shows how shocks propagate through a plausible structure, not what would happen to real trade.</li>
          <li>{world.countries.length} economies and {SECTORS.length} sectors is coarse. One node stands for a whole national industry.</li>
          <li>Technology is fixed-proportions. Producers cannot substitute one input for another, which overstates short-run damage where substitutes exist.</li>
          <li>Capacity is fixed over the {HORIZON}-day horizon: no investment, entry or exit.</li>
          <li>Prices are scarcity indices that damp household demand. There are no exchange rates, contracts or financial constraints.</li>
          <li>Events are imposed, not predicted. The model says what follows from an assumed shock, never how likely the shock is.</li>
          <li>The magnitudes a language model assigns to a vague sentence are guesses, listed as assumptions for you to check.</li>
          <li>The conflicts shown on the globe are a hand-compiled snapshot and do not feed the simulation unless you turn one into an event.</li>
        </ul>
      ),
    },
    {
      id: 'references', title: 'References',
      body: (
        <ol className="p-refs">
          <li>Leontief, W. (1936). Quantitative input and output relations in the economic systems of the United States. <i>Review of Economics and Statistics</i>, 18(3), 105–125.</li>
          <li>Acemoglu, D., Carvalho, V. M., Ozdaglar, A., &amp; Tahbaz-Salehi, A. (2012). The network origins of aggregate fluctuations. <i>Econometrica</i>, 80(5), 1977–2016.</li>
          <li>Barrot, J.-N., &amp; Sauvagnat, J. (2016). Input specificity and the propagation of idiosyncratic shocks in production networks. <i>Quarterly Journal of Economics</i>, 131(3), 1543–1592.</li>
          <li>Carvalho, V. M., Nirei, M., Saito, Y. U., &amp; Tahbaz-Salehi, A. (2021). Supply chain disruptions: evidence from the Great East Japan Earthquake. <i>Quarterly Journal of Economics</i>, 136(2), 1255–1321.</li>
          <li>Hallegatte, S. (2008). An adaptive regional input–output model and its application to the assessment of the economic cost of Katrina. <i>Risk Analysis</i>, 28(3), 779–799.</li>
          <li>Inoue, H., &amp; Todo, Y. (2019). Firm-level propagation of shocks through supply-chain networks. <i>Nature Sustainability</i>, 2, 841–847.</li>
          <li>Sterman, J. D. (1989). Modeling managerial behavior: misperceptions of feedback in a dynamic decision making experiment. <i>Management Science</i>, 35(3), 321–339.</li>
        </ol>
      ),
    },
  ];
}

export default function Method({ world }: { world: World }) {
  const list = useMemo(() => sections(world), [world]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setClosed((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const allOpen = closed.size === 0;

  return (
    <main className="page method">
      {world.source !== 'backend' && (
        <p className="method-note" role="note">
          The CASCADE backend is not reachable, so the app is running a small in-browser stand-in. This page describes
          CASCADE; the figures below show the stand-in's world, which is smaller and simpler.
        </p>
      )}
      <nav className="toc" aria-label="Sections">
        <h2>Sections</h2>
        {list.map((s, i) => (
          <label className="switch" key={s.id}>
            <span><em>{i + 1}</em>{s.title}</span>
            <input type="checkbox" checked={!closed.has(s.id)} onChange={() => toggle(s.id)} />
            <i />
          </label>
        ))}
        <button className="toc-all" onClick={() => setClosed(allOpen ? new Set(list.map((s) => s.id)) : new Set())}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
      </nav>

      <article className="paper">
        <header>
          <p className="kicker">How it works · world {world.id}</p>
          <h1>From a sentence to ninety simulated days</h1>
          <div className="abstract">
            <h2>In short</h2>
            <p>
              Meridian turns a described event into time-limited shocks on a synthetic world economy and simulates their
              spread day by day with CASCADE, a deterministic engine. Producers make goods with fixed recipes, hold
              inventories, order with a rule that accounts for goods in transit, and ration when short. Agents may adapt,
              and the engine validates every move. Language models interpret, propose and explain; they never compute.
              Running the world without the event, with it, and with adaptation separates the damage of the shock from
              what adaptation changes.
            </p>
          </div>
          <dl className="x-facts">
            <div><dt>Economies</dt><dd>{world.countries.length}</dd></div>
            <div><dt>Nodes</dt><dd>{world.nodes.length}</dd></div>
            <div><dt>Supply lanes</dt><dd>{num(world.edges.length)}</dd></div>
            <div><dt>Agents</dt><dd>{world.agents.length}</dd></div>
            <div><dt>Days</dt><dd>{HORIZON}</dd></div>
          </dl>
        </header>

        {list.map((s, i) => {
          const open = !closed.has(s.id);
          return (
            <section key={s.id} id={s.id} className={open ? 'open' : ''}>
              <h2>
                <button aria-expanded={open} onClick={() => toggle(s.id)}>
                  <span><em>{i + 1}</em>{s.title}</span>
                  <ChevronDown size={18} strokeWidth={1.5} />
                </button>
              </h2>
              {open && <div className="p-body">{s.body}</div>}
            </section>
          );
        })}
      </article>
    </main>
  );
}

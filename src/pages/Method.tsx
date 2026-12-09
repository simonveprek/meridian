// The method, written up as a short scientific paper. Every equation mirrors
// src/sim/engine.ts and src/sim/world.ts; change them together.
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { ChevronDown } from 'lucide-react';
import { HORIZON } from '../sim/engine';
import { RECIPE } from '../sim/world';
import { SECTORS, SECTOR_LABEL } from '../sim/types';
import type { World } from '../sim/types';

const R = String.raw;

function M({ children }: { children: string }) {
  const html = useMemo(() => katex.renderToString(children, { throwOnError: false }), [children]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function Eq({ n, children }: { n: number; children: string }) {
  const html = useMemo(() => katex.renderToString(children, { displayMode: true, throwOnError: false }), [children]);
  return (
    <div className="eq">
      <div dangerouslySetInnerHTML={{ __html: html }} />
      <span className="eq-n">({n})</span>
    </div>
  );
}

interface Section { id: string; title: string; body: ReactNode }

function sections(world: World): Section[] {
  const sites = world.nodes.filter((n) => n.kind === 'sector').length;
  const active = world.edges.filter((e) => !e.candidate).length;
  return [
    {
      id: 'introduction', title: 'Introduction',
      body: (
        <>
          <p>
            A disruption at one point of a production network does not stay there. A plant that loses an input cuts its own
            output, its customers run down their stocks, and the shortfall travels downstream with a delay set by transport
            times and inventory buffers. Input–output economics describes the structure of these dependencies <cite>[1]</cite>;
            the literature on production networks shows that shocks to individual suppliers propagate and can add up to
            aggregate fluctuations <cite>[2, 3, 4]</cite>; and disaster-impact models add inventories and rationing to trace the
            path of recovery <cite>[5, 6]</cite>.
          </p>
          <p>
            Meridian is a small model in that tradition, built to be watched. It answers three questions for any described
            event: what breaks, in what order, and how much of the damage a set of adaptive firms can avoid. It does so by
            running the same world three times: a <em>baseline</em> without the event, a <em>disrupted</em> run in which
            every firm keeps its original sourcing, and an <em>adaptive</em> run in which agents may re-source and re-stock
            subject to validation by the engine.
          </p>
          <p>
            The model is deliberately not a forecast. Quantities are in abstract units, the network is a stylised sketch of
            world trade, and the present implementation runs in the browser as a stand-in for the backend. What the model
            does guarantee is internal consistency: it is deterministic, it conserves goods, and every recorded effect can be
            traced to its cause.
          </p>
        </>
      ),
    },
    {
      id: 'network', title: 'The network',
      body: (
        <>
          <p>
            The world is a directed graph <M>{R`G=(V,E)`}</M>. Nodes are either <em>sector sites</em>, a sector located in a
            real city, or the <em>households</em> of a country. The current world has {world.countries.length} countries,{' '}
            {sites} sector sites and {world.countries.length} household nodes (<M>{R`|V|=${world.nodes.length}`}</M>), joined
            by <M>{R`|E|=${world.edges.length}`}</M> supply links of which {active} carry goods at baseline and the rest are
            dormant alternatives.
          </p>
          <p>
            Each site <M>i</M> in sector <M>{R`k(i)`}</M> produces one good with a fixed-proportions recipe: one unit of
            output needs <M>{R`a_{k j}`}</M> units of each input good <M>j</M>. Households consume final goods in fixed
            per-capita amounts scaled by a population weight <M>{R`w_c`}</M>.
          </p>
          <table className="p-table">
            <caption>Table 1. Input coefficients <M>{R`a_{kj}`}</M>: units of input (column) per unit of output (row).</caption>
            <thead><tr><th>Output</th>{SECTORS.map((s) => <th key={s} className="r">{SECTOR_LABEL[s]}</th>)}</tr></thead>
            <tbody>
              {SECTORS.map((k) => (
                <tr key={k}><td>{SECTOR_LABEL[k]}</td>{SECTORS.map((j) => <td key={j} className="r num">{RECIPE[k][j]?.toFixed(2) ?? '·'}</td>)}</tr>
              ))}
            </tbody>
          </table>
          <p>
            Sourcing follows a gravity rule. A buyer <M>b</M> ranks every producer <M>p</M> of the good it needs by
          </p>
          <Eq n={1}>{R`s_{pb}=\frac{w_p\,\beta_{pb}}{1+d_{pb}/5000\ \text{km}},\qquad \beta_{pb}=\begin{cases}3 & \text{same country}\\ 1 & \text{otherwise}\end{cases}`}</Eq>
          <p>
            where <M>{R`w_p`}</M> is the producer's size and <M>{R`d_{pb}`}</M> the great-circle distance. The two best-ranked
            producers supply the buyer with shares proportional to their scores; the third becomes a candidate link with a
            share of zero that an agent may later activate. Baseline outputs are then solved backwards from household demand,
            so that every site produces exactly what its customers order, and capacity is set to
            <M>{R`\ \kappa_i = 1.15\,\bar y_i + 0.12\,w_i`}</M>, leaving about 15% of slack.
          </p>
          <p>
            Links are carried by land inside a trade bloc, by air for electronics, and otherwise by sea along a hand-drawn
            lane graph routed with Dijkstra's algorithm. Lead times in days are
          </p>
          <Eq n={2}>{R`\ell_e=\begin{cases}2+\lceil d^{\text{sea}}_e/850\rceil & \text{sea}\\ 1+\lceil d_e/700\rceil & \text{land}\\ 2\ \text{or}\ 3 & \text{air, below or above 9000 km}\end{cases}`}</Eq>
          <p>
            A sea link also records which chokepoints it crosses (Suez and the Red Sea, Panama, Malacca, Hormuz, the Taiwan
            and Luzon straits), which is how an event on a passage finds the lanes it affects.
          </p>
        </>
      ),
    },
    {
      id: 'dynamics', title: 'Dynamics',
      body: (
        <>
          <p>
            Time advances in days, <M>{R`t=1,\dots,${HORIZON}`}</M>. Each node holds an inventory <M>{R`I_{ij}`}</M> of every
            input <M>j</M>, a count <M>{R`T_{ij}`}</M> of goods ordered but not yet arrived, and, for sites, a stock of
            finished output <M>{R`O_i`}</M>. A day runs through the following steps in a fixed order.
          </p>
          <h3>Production</h3>
          <p>
            A site tracks its order book with an exponential average <M>{R`\bar e_i`}</M> and aims to keep two days of output
            in stock. With <M>{R`r_i=\max(\bar y_i,\bar e_i)`}</M>, desired output is
          </p>
          <Eq n={3}>{R`p^{*}_i(t)=\bar e_i+\tfrac{1}{3}\bigl(2\,r_i-O_i\bigr)`}</Eq>
          <p>and realised output is the Leontief minimum of that target, capacity and available inputs:</p>
          <Eq n={4}>{R`p_i(t)=\min\Bigl\{\operatorname{clip}\bigl(p^{*}_i,\,0,\,\kappa_i\,m^{\text{cap}}_i(t)\bigr),\ \min_j \frac{I_{ij}}{a_{k(i)j}}\Bigr\}`}</Eq>
          <p>
            Here <M>{R`m^{\text{cap}}_i(t)`}</M> is the capacity multiplier imposed by any active event (1 when there is none).
            Inputs are consumed in proportion, <M>{R`I_{ij}\leftarrow I_{ij}-a_{k(i)j}\,p_i`}</M>. Households consume
            <M>{R`\ \min\{D_{cj}\,m^{\text{dem}}_c(t),\ I_{cj}\}`}</M> of each good and the rest of their demand is lost.
          </p>
          <h3>Ordering</h3>
          <p>
            Orders follow an anchoring-and-adjustment rule of the kind estimated on human decision makers by Sterman{' '}
            <cite>[7]</cite>, with full accounting of the supply line. Expected use is
            <M>{R`\ u_{ij}=\bar u_{ij}\cdot\operatorname{clip}(\bar e_i/\bar y_i,\,0.5,\,1.6)`}</M> for sites and
            <M>{R`\ D_{cj}\,m^{\text{dem}}_c`}</M> for households. The node orders its use plus a correction that closes the
            gap to its target stock over <M>{R`\tau=5`}</M> days:
          </p>
          <Eq n={5}>{R`q^{\text{tot}}_{ij}=\max\Bigl\{0,\ u_{ij}+\frac{u_{ij}\,\sigma_i-I_{ij}-\bigl(T_{ij}-P_{ij}\bigr)}{\tau}\Bigr\},\qquad P_{ij}=\sum_{e\in E_{ij}}u_{ij}\,s_e\,\max(0,\ell_e m^{\text{lead}}_e-1)`}</Eq>
          <p>
            <M>{R`\sigma_i`}</M> is the safety stock in days (5 for sites, 4 for households) and <M>{R`P_{ij}`}</M> is the
            pipeline the node expects to have in transit in steady state, so only an <em>unexpected</em> shortfall in transit
            raises orders. The total is split across suppliers by sourcing shares <M>{R`s_e`}</M> and capped by what each lane
            can carry:
          </p>
          <Eq n={6}>{R`q_e=\min\bigl\{s_e\,q^{\text{tot}}_{ij},\ u_{ij}\,s_e\,h_e\bigr\},\qquad h_e=\begin{cases}m^{\text{trade}}_e(t) & m^{\text{trade}}_e<1\\ 1.3 & \text{otherwise}\end{cases}`}</Eq>
          <h3>Allocation and transport</h3>
          <p>A supplier that cannot fill every order rations pro rata. With total requests <M>{R`Q_i=\sum_{e\in\text{out}(i)}q_e`}</M>,</p>
          <Eq n={7}>{R`\rho_i(t)=\min\Bigl\{1,\ \frac{O_i}{Q_i}\Bigr\},\qquad x_e(t)=\rho_i\,q_e`}</Eq>
          <p>
            and each shipment <M>{R`x_e`}</M> arrives at the buyer after
            <M>{R`\ \max\{1,\operatorname{round}(\ell_e\,m^{\text{lead}}_e)\}`}</M> days. The order book is updated as
            <M>{R`\ \bar e_i\leftarrow 0.7\,\bar e_i+0.3\,Q_i`}</M>.
          </p>
          <h3>Prices</h3>
          <p>
            Prices are an indicator of scarcity and do not feed back into quantities. Each site carries an index that moves a
            quarter of the way each day towards a target set by its fill rate:
          </p>
          <Eq n={8}>{R`\pi_i(t)=\operatorname{clip}\Bigl(\pi_i(t-1)+0.25\,\bigl[\,1+2\,(1-\rho_i)-\pi_i(t-1)\bigr],\ 0.5,\ 4\Bigr)`}</Eq>
        </>
      ),
    },
    {
      id: 'events', title: 'Events',
      body: (
        <>
          <p>
            An event is a title, a window <M>{R`[t_0,t_1)`}</M> and a list of effects. Each effect names a set of targets
            (sector sites, trade links or whole countries) and multiplies one parameter while the event is active:
            production capacity, household demand, link capacity or link lead time. Overlapping events compound
            multiplicatively, and the product is clipped to a safe range:
          </p>
          <Eq n={9}>{R`m^{\bullet}_x(t)=\operatorname{clip}\Bigl(\prod_{v:\ t_0^{v}\le t<t_1^{v},\ x\in\text{targets}(v)}\mu_v\Bigr)`}</Eq>
          <p>
            A country-level effect applies to every node in the country and to every cross-border link that starts or ends
            there. A sentence typed into the composer is turned into such an event by an interpreter, which lists the
            assumptions it had to make (for instance, that a closed passage keeps 40% of its capacity and adds 50% to transit
            times). The event is only applied after the user approves that reading. The interpreter is currently a keyword
            parser standing in for a language model.
          </p>
        </>
      ),
    },
    {
      id: 'agents', title: 'Adaptive agents',
      body: (
        <>
          <p>
            In the adaptive run, {world.agents.length} agents each control one or more nodes. Every seven days an agent
            reviews the fill rate of each of its supply links over the past week,
            <M>{R`\ f_e=\sum x_e/\sum q_e`}</M>, and may propose one typed action per input. The engine, not the agent,
            decides whether the action is feasible, and an approved action takes effect on the following day.
          </p>
          <ol className="p-list">
            <li>
              <b>Switch supplier.</b> If a link with <M>{R`s_e>0.05`}</M> has <M>{R`f_e<0.8`}</M>, the agent looks for a
              healthy alternative: a supplier filling at least 95% of its orders, with capacity and lane multipliers of at
              least 0.9. It proposes moving 60% of the weak link's share to the alternative with the most spare capacity. The
              engine accepts only if that spare capacity, net of what it has already promised to other agents in the same
              round, covers the requested quantity; otherwise the action is rejected and logged with the reason.
            </li>
            <li>
              <b>Raise safety stock.</b> If no healthy alternative exists and cover is below four days, the agent raises
              <M>{R`\ \sigma_i`}</M> by three days, up to 14.
            </li>
            <li>
              <b>Restore.</b> Once every original supplier is healthy again, sourcing shares and safety stock return to their
              baseline values.
            </li>
          </ol>
          <p>
            The policy is scripted today. It emits exactly the action schema a language-model agent would, so the two are
            interchangeable behind the validation step, and the comparison between the disrupted and adaptive runs measures
            the value of adaptation rather than of any particular policy.
          </p>
        </>
      ),
    },
    {
      id: 'indicators', title: 'Indicators',
      body: (
        <>
          <p>Five world indicators are recorded each day, all relative to the baseline plan.</p>
          <Eq n={10}>{R`\text{Fulfilment}(t)=\frac{\sum_c\sum_j \min\{D_{cj}m^{\text{dem}}_c,\,I_{cj}\}}{\sum_c\sum_j D_{cj}m^{\text{dem}}_c},\qquad \text{Production}(t)=\frac{\sum_i p_i(t)}{\sum_i \bar y_i}`}</Eq>
          <Eq n={11}>{R`\text{Price}(t)=\frac{\sum_i \pi_i(t)\,\bar y_i}{\sum_i \bar y_i},\qquad \text{Trade}(t)=\frac{\sum_e x_e(t)}{\sum_e \bar x_e},\qquad \text{Cover}(t)=\frac{1}{|V^{+}|}\sum_{i\in V^{+}} \min_j\frac{I_{ij}}{u_{ij}}`}</Eq>
          <p>
            <M>{R`V^{+}`}</M> is the set of nodes that use inputs, and cover is capped at 30 days per node. Unmet demand is the running sum of the numerator gap in (10). The shading of
            a country on the globe is its stress,
          </p>
          <Eq n={12}>{R`S_c(t)=\operatorname{clip}\Bigl(\max\Bigl\{1-\frac{\text{met}_c}{\text{demand}_c},\ 0.7\Bigl(1-\frac{\sum_{i\in c}\min(p_i,\bar y_i)}{\sum_{i\in c}\bar y_i}\Bigr)\Bigr\},\,0,\,1\Bigr)`}</Eq>
          <p>
            and recovery time is the number of days from the start of the first event until fulfilment stays at or above 98%
            for the remainder of the run.
          </p>
        </>
      ),
    },
    {
      id: 'properties', title: 'Properties',
      body: (
        <>
          <p>
            <b>Determinism.</b> The engine uses no random numbers and iterates nodes, links and agents in a fixed order, so
            the same world and events always produce the same run. This is what makes the three scenarios comparable day by
            day.
          </p>
          <p>
            <b>Stationary baseline.</b> With no events, the initial state is a fixed point. Inventories start at
            <M>{R`\ I_{ij}=u_{ij}\sigma_i`}</M>, the pipeline starts full with one shipment per link per day of lead time, and
            finished stock starts at <M>{R`2\bar y_i`}</M>. After the day's arrivals the goods in transit equal
            <M>{R`\ P_{ij}`}</M>, so the correction term in (5) vanishes and <M>{R`q^{\text{tot}}_{ij}=u_{ij}`}</M>; requests
            equal baseline output, <M>{R`\rho_i=1`}</M>, and (3) returns <M>{R`p^{*}_i=\bar y_i`}</M>. Every indicator
            therefore stays at its baseline value, and any deviation in a scenario run is attributable to its events.
          </p>
          <p>
            <b>Conservation.</b> Goods are created only by production and removed only by consumption. A unit shipped leaves
            the supplier's stock on the day of dispatch and enters the buyer's inventory on arrival; nothing is lost in
            transit. After every run the engine checks that all recorded quantities are finite and non-negative and fails
            loudly otherwise.
          </p>
          <p>
            <b>Traceability.</b> Each log record carries the identifiers of the records that caused it: a production cut
            points to the input shortage behind it, the shortage to the supplier that rationed, and the supplier to the event.
            Following these links from any outcome reaches an event in finitely many steps, which is what the explorer's
            “because” trail displays.
          </p>
        </>
      ),
    },
    {
      id: 'limitations', title: 'Limitations',
      body: (
        <ul className="p-list">
          <li>The network is stylised: {world.countries.length} countries and six sectors, with site sizes and demand set by hand, not estimated from trade data.</li>
          <li>Technology is fixed-proportions. Firms cannot substitute between inputs, which overstates short-run damage for goods that have substitutes.</li>
          <li>Prices do not affect demand or sourcing, so there is no rationing by price and no demand destruction.</li>
          <li>Capacity is fixed over the 90-day horizon; there is no investment, entry or exit.</li>
          <li>Events are imposed, not predicted. The model says what follows from an assumed shock, never how likely the shock is.</li>
          <li>The conflicts shown on the globe are a hand-compiled snapshot and are not connected to the simulation unless the user turns one into an event.</li>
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
      {world.source === 'backend' && (
        <p className="method-note" role="note">
          The app is running on the CASCADE backend. This paper documents the earlier in-browser model: the structure is
          the same (Leontief production, order-up-to ordering, proportional rationing, lead times, scarcity prices, validated
          agent actions), but the constants, the world data and some equations differ. The backend's own description is in
          backend/docs/ARCHITECTURE.md.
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
          <p className="kicker">Meridian working paper · model {world.id}</p>
          <h1>A deterministic network model of supply-chain disruption and adaptation</h1>
          <div className="abstract">
            <h2>Abstract</h2>
            <p>
              We describe the model behind Meridian, a simulator that propagates a described real-world event through a
              stylised global production network. Sites produce with fixed-proportions technology, hold input inventories,
              order with an anchoring-and-adjustment rule that accounts for goods in transit, and ration pro rata when short.
              Events act as time-limited multipliers on capacity, demand, link capacity and lead time. A set of agents may
              re-source or re-stock every seven days, with each proposal validated by the engine. Running the same world
              without the event, with it, and with adaptation separates the damage caused by the shock from the share that
              adaptation avoids. The engine is deterministic, stationary in the absence of events, and records the causal
              chain behind every outcome.
            </p>
          </div>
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

"use client";

// The white paper's text, and the references the whole site cites.
import type { ReactNode } from "react";
import { Confidence } from "@/fragms/confidence";
import { Cite, type Source } from "@/fragms/sources";

/** Where the site is served from ("/meridian" on GitHub Pages), for files in public/. */
export const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
/** The simulator replaying a recorded run of the real engine, when it is hosted beside this site. */
export const APP = process.env.NEXT_PUBLIC_APP_URL ?? "";
export const REPO = "https://github.com/simonveprek/meridian";

// Each reference opens a scholarly search for its title, so no link here can point at the wrong paper.
export const REFS: Source[] = [
  { title: "Quantitative input and output relations in the economic systems of the United States", snippet: "Leontief, W.", site: "Review of Economics and Statistics", date: "1936", url: "https://scholar.google.com/scholar?q=" + encodeURIComponent("Quantitative input and output relations in the economic systems of the United States") },
  { title: "The network origins of aggregate fluctuations", snippet: "Acemoglu, D., Carvalho, V. M., Ozdaglar, A., & Tahbaz-Salehi, A.", site: "Econometrica", date: "2012", url: "https://scholar.google.com/scholar?q=" + encodeURIComponent("The network origins of aggregate fluctuations") },
  { title: "Input specificity and the propagation of idiosyncratic shocks in production networks", snippet: "Barrot, J.-N., & Sauvagnat, J.", site: "Quarterly Journal of Economics", date: "2016", url: "https://scholar.google.com/scholar?q=" + encodeURIComponent("Input specificity and the propagation of idiosyncratic shocks in production networks") },
  { title: "Supply chain disruptions: evidence from the Great East Japan Earthquake", snippet: "Carvalho, V. M., Nirei, M., Saito, Y. U., & Tahbaz-Salehi, A.", site: "Quarterly Journal of Economics", date: "2021", url: "https://scholar.google.com/scholar?q=" + encodeURIComponent("Supply chain disruptions: evidence from the Great East Japan Earthquake") },
  { title: "An adaptive regional input-output model and its application to the assessment of the economic cost of Katrina", snippet: "Hallegatte, S.", site: "Risk Analysis", date: "2008", url: "https://scholar.google.com/scholar?q=" + encodeURIComponent("An adaptive regional input-output model and its application to the assessment of the economic cost of Katrina") },
  { title: "Firm-level propagation of shocks through supply-chain networks", snippet: "Inoue, H., & Todo, Y.", site: "Nature Sustainability", date: "2019", url: "https://scholar.google.com/scholar?q=" + encodeURIComponent("Firm-level propagation of shocks through supply-chain networks") },
  { title: "Modeling managerial behavior: misperceptions of feedback in a dynamic decision making experiment", snippet: "Sterman, J. D.", site: "Management Science", date: "1989", url: "https://scholar.google.com/scholar?q=" + encodeURIComponent("Modeling managerial behavior: misperceptions of feedback in a dynamic decision making experiment") },
];

const C = ({ n }: { n: number[] }) => <Cite source={n.map((i) => REFS[i - 1])} index={n[0]} look="number" variant="soft" />;

export const PAPER: { id: string; title: string; body: ReactNode }[] = [
  {
    id: 'problem', title: 'The problem',
    body: (
      <>
        <p>A disruption at one point of a production network does not stay there. A plant that loses an input cuts its output, its customers run down their stocks, and the shortfall travels downstream with a delay set by transport times and inventory buffers. <C n={[1, 2, 3, 4]} /> The people who feel it last, households and small buyers, are the ones with the least warning.</p>
        <p>Tools that show this are built for analysts. Meridian asks a simpler question in plain language: <i>if this happens in the world, what happens to the things I am waiting for?</i> You type a sentence, such as "China attacks Taiwan and I ordered a Christmas gift from China", and watch ninety simulated days play out on a globe.</p>
      </>
    ),
  },
  {
    id: 'principle', title: 'AI decides, the engine computes',
    body: (
      <>
        <p>The division of labour is strict. A language model may read your sentence, propose what companies do, and explain the outcome. It never changes a number. Every quantity on screen comes from CASCADE, a deterministic simulation engine written in Rust, which validates each proposal before applying it.</p>
        <p>Every scenario is run three times on the same world, so each number has something to be compared with:</p>
        <ul>
          <li><b>Baseline.</b> No event. By construction a steady state: every indicator stays where it starts.</li>
          <li><b>Disrupted.</b> The event happens and every company keeps its original sourcing.</li>
          <li><b>Adaptive.</b> The event happens and eight company agents may re-source, re-stock and reroute.</li>
        </ul>
        <p>Disrupted minus baseline is the damage of the shock. Adaptive minus disrupted is what adaptation is worth, and it is not always positive: agents competing for the same scarce supplier can make things worse.</p>
      </>
    ),
  },
  {
    id: 'world', title: 'The world model',
    body: (
      <>
        <p>The world is a directed graph of 14 economies (one of them an aggregated Rest of World) and 68 sites: the producing sectors of each economy (energy, metals, electronics, automotive, food, consumer goods) and its households. About a thousand supply lanes each carry one good from one supplier to one buyer over one transport mode: sea, air, road, rail or pipeline. Some lanes are dormant alternatives that an agent can switch on.</p>
        <p><b>The data is synthetic.</b> Volumes are normalised daily units, calibrated to be internally consistent, not taken from trade statistics. Final demand per economy is set first; sourcing shares follow from a home bias per sector, each exporter's strength and a distance term; production then solves the Leontief system <i>x = Ax + f</i>, <C n={[1]} /> so that every producer makes exactly what its customers order.</p>
        <p>Lead times depend on the mode: one day at home, two by road and three by rail inside Europe, two to three by air, and by sea the route distance at 650 km a day plus four port days. A sea lane lists the chokepoints it crosses (Malacca, Bab-el-Mandeb, Suez, Gibraltar, Hormuz, Bosporus, Panama), which is how closing a strait finds the lanes it affects.</p>
      </>
    ),
  },
  {
    id: 'day', title: 'One simulated day',
    body: (
      <>
        <p>Time advances in days, ninety of them, and each day runs the same steps in the same order: goods in transit arrive, producers make what their scarcest input allows (fixed recipes, so one missing input caps output), suppliers ration when they cannot fill every order, shipments are dispatched, households buy what is on the shelf, prices move with scarcity, and buyers place new orders.</p>
        <p>The ordering rule is the anchoring-and-adjustment rule Sterman estimated on human decision makers, <C n={[7]} /> with full accounting of what is already on the way. Only an unexpected shortfall raises orders, which keeps the baseline flat and limits the bullwhip effect. Inventories and rationing, in the tradition of disaster-impact models, <C n={[5, 6]} /> set the pace of recovery.</p>
      </>
    ),
  },
  {
    id: 'events', title: 'From a sentence to an event',
    body: (
      <>
        <p>An event has a title, a window of days and a list of effects. Each effect multiplies one metric on a set of targets while the event is active.</p>
        <table>
          <thead><tr><th>Metric</th><th>Acts on</th><th>Example</th></tr></thead>
          <tbody>
            <tr><td>Production capacity</td><td>Producers</td><td>Lockdown: 0.35</td></tr>
            <tr><td>Demand</td><td>Households</td><td>Panic buying: 1.4</td></tr>
            <tr><td>Trade capacity</td><td>Lanes</td><td>Port strike: 0.4</td></tr>
            <tr><td>Lead time</td><td>Lanes</td><td>Rerouting round Africa: 1.5</td></tr>
            <tr><td>Transport cost</td><td>Lanes</td><td>War-risk insurance: 1.3</td></tr>
          </tbody>
        </table>
        <p>A typed sentence becomes such an event through the interpreter: a language model constrained to a strict schema and to the identifiers of this world. It must list every magnitude and duration it had to assume. The engine resolves each effect to concrete producers and lanes and rejects anything out of range. You approve the reading before it runs.</p>
        <p>A war is never a single shock. The interpreter is told to model it as several: the attacked economy loses production and trade, transport around it gets slower and dearer, and the attacker's own exports fall under sanctions. Unless the sentence gives a duration, the war runs to the end of the ninety days.</p>
      </>
    ),
  },
  {
    id: 'agents', title: 'Company agents',
    body: (
      <>
        <p>In the adaptive run, eight aggregated actors (car makers, consumer-goods makers, retailers) make decisions. Each sees only its own slice of the world: its sites, its inbound lanes, the alternatives open to it, a market summary and recent records. They decide every seven days, and sooner when a site they control is in trouble.</p>
        <p>There are five actions: adjust an order, switch supplier (which includes switching on a dormant lane or another transport mode), set safety stock, adjust the production plan, or hold. The default policy is rule-based; a language-model policy can replace it and falls back to the rules on any error. Either way the engine validates every proposal and logs rejections with the reason.</p>
      </>
    ),
  },
  {
    id: 'order', title: 'The war on screen, and your order',
    body: (
      <>
        <p>When a scenario describes a war or a blockade, the globe shows it: an invasion fleet and strike aircraft crossing to the attacked country, its air defence, a blockade line across a strait, and the carrier group of an ally. The camera stops on each of them during guided playback.</p>
        <p><b>These forces are a picture, not a model.</b> The engine simulates the economic shocks only. Where the scenario names no ally, the usual security partner is assumed and labelled "assumed ally". Nothing about combat is simulated or predicted.</p>
        <p>If the sentence reads like an order ("I ordered a gift from China"), Meridian estimates its delivery from the run: the lane's lead time under the event, the queue building on it, and how far the supplier's output has fallen. The story then says what the events mean for that order, and when a faster lane for the same good exists it proposes that route. The estimate comes from one lane of a synthetic world. It is an illustration, not a delivery promise. <Confidence value={0.3} label reason={['One lane of a synthetic world.', 'No customs, carriers or seller stock are modelled.']} /></p>
      </>
    ),
  },
  {
    id: 'trust', title: 'What you can rely on',
    body: (
      <ul>
        <li><b>Reproducible.</b> The engine has no clock, no IO and no unordered iteration. A run is identified by its world, events, seed and engine version, and stored with a SHA-256 digest of its frames. Re-running from the stored proposals must reproduce the digest.</li>
        <li><b>Steady baseline.</b> With no event nothing moves, so any deviation in a scenario is caused by its events.</li>
        <li><b>Traceable.</b> Every record names the records that caused it. Following those links from any shortage reaches an event.</li>
        <li><b>Guarded.</b> The engine checks its invariants every simulated day and fails the run loudly if stock goes negative or output exceeds capacity.</li>
        <li><b>Cited narration.</b> The model that writes the captions must cite log records, and the backend checks that each cited record exists.</li>
      </ul>
    ),
  },
  {
    id: 'limits', title: 'Limits',
    body: (
      <ul>
        <li>The world is synthetic. It shows how shocks propagate through a plausible structure, not what would happen to real trade.</li>
        <li>Fourteen economies and six sectors is coarse. One site stands for a whole national industry.</li>
        <li>Producers cannot substitute one input for another, which overstates short-run damage where substitutes exist.</li>
        <li>Capacity is fixed over the ninety days: no investment, entry or exit. There are no exchange rates, contracts or financial constraints.</li>
        <li>Events are imposed, not predicted. The model says what follows from an assumed shock, never how likely the shock is.</li>
        <li>The magnitudes a language model assigns to a vague sentence are guesses, listed as assumptions for you to check. <Confidence value={0.5} label reason="The model must state every magnitude it assumed, and you approve them before the run." /></li>
      </ul>
    ),
  },
];


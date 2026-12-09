"use client";

import { Sources } from "@/fragms/sources";
import { FragmsTheme } from "@/fragms/theme";
import { PAPER, REFS } from "@/lib/paper";

/** The white paper, set as a sheet of paper on the dark page. */
export function Paper() {
  return (
    <FragmsTheme theme={{ accent: "#141414" }}>
      <article className="paper">
        <header>
          <p>White paper · December 2026</p>
          <h1>Meridian: from a sentence to ninety simulated days</h1>
          <div className="abstract">
            <h2>Abstract</h2>
            <p>Meridian turns a described event into time-limited shocks on a synthetic world economy and simulates their spread day by day with CASCADE, a deterministic engine. Producers make goods with fixed recipes, hold inventories, order with a rule that accounts for goods in transit, and ration when short. Company agents may adapt, and the engine validates every move. Language models interpret, propose and explain; they never compute. Running the world without the event, with it, and with adaptation separates the damage of the shock from what adaptation changes. For a personal order named in the sentence, Meridian estimates the delay and proposes a faster route.</p>
          </div>
        </header>
        {PAPER.map((s, i) => (
          <section key={s.id}>
            <h2><em>{i + 1}</em>{s.title}</h2>
            {s.body}
          </section>
        ))}
        <section className="refs">
          <h2>References</h2>
          <Sources sources={REFS} label="references" layout="list" max={7} defaultOpen />
        </section>
      </article>
    </FragmsTheme>
  );
}

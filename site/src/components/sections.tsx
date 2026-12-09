"use client";

// Everything under the hero. Small live Fragms pieces stand in for screenshots where they can.
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Approve } from "@/fragms/approve";
import { Aura } from "@/fragms/aura";
import { Confidence } from "@/fragms/confidence";
import { Plan, type PlanStep } from "@/fragms/plan";
import { Point, type PointMood, type PointShape } from "@/fragms/points";
import { Cite } from "@/fragms/sources";
import { world } from "@/lib/sim";
import { APP, BASE, REFS, REPO } from "@/lib/paper";

const EASE = [0.22, 1, 0.36, 1] as const;

function Reveal({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  return (
    <motion.div className={className} initial={{ opacity: 0, y: 22 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-70px" }} transition={{ duration: 0.8, delay, ease: EASE }}>
      {children}
    </motion.div>
  );
}

function Heading({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <Reveal className="mx-auto max-w-[760px] text-center">
      <span className="eyebrow">{eyebrow}</span>
      <h2 className="mt-4 text-balance text-[clamp(32px,4.8vw,64px)] font-semibold leading-[0.98] tracking-[-0.045em]">{title}</h2>
      {children && <p className="mx-auto mt-5 max-w-[56ch] text-pretty text-[17px] leading-[1.5] text-white/55">{children}</p>}
    </Reveal>
  );
}

/** A product video in a quiet window frame. */
function Shot({ src, label }: { src: string; label: string }) {
  return (
    <div className="shot">
      <div className="shot-bar"><i /><i /><i /><span>{label}</span></div>
      <video src={src} autoPlay muted loop playsInline preload="metadata" aria-label={label} />
    </div>
  );
}

const NUMBERS: [string, string][] = [
  ["14", "economies"],
  ["68", "production sites"],
  ["~1,000", "supply lanes"],
  ["7", "chokepoints"],
  ["90 × 3", "days, three runs"],
];

export function Numbers() {
  return (
    <section className="wrap">
      <Reveal className="notice">
        <i aria-hidden="true" />
        <p><b>The full simulator runs locally and is shown live at the presentation.</b> It needs the CASCADE engine, a Rust backend, and a language model, and neither is hosted online. The globe above runs a small stand-in entirely in your browser.{APP && <> A <a className="link" href={APP}>recorded run of the real engine</a> is online.</>}</p>
      </Reveal>
      <Reveal className="mt-16 grid grid-cols-2 gap-y-10 sm:grid-cols-3 lg:grid-cols-5">
        {NUMBERS.map(([n, l]) => (
          <div key={l} className="text-center">
            <b className="block text-[clamp(34px,4.4vw,58px)] font-semibold leading-none tracking-[-0.05em]">{n}</b>
            <span className="mt-2 block text-[13.5px] text-white/45">{l}</span>
          </div>
        ))}
      </Reveal>
    </section>
  );
}

const FLOW: { n: string; title: string; text: string; src: string; label: string }[] = [
  { n: "01", title: "Say it in a sentence.", text: "\"The Suez Canal closes for a month.\" An interpreter turns your words into structured shocks: capacity cuts, closed straits, slower lanes, shifts in demand. Every assumption it made is listed, and nothing runs until you approve it.", src: "/media/compose.mp4", label: "Composer · interpret and approve" },
  { n: "02", title: "Watch it travel.", text: "The camera flies to each turning point on a 3D globe while captions explain what happened there and why. Fleets and blockades appear for a simulated war. Mention an order, and the story tells you how late it will be.", src: "/media/playback.mp4", label: "Guided playback" },
  { n: "03", title: "Then take it apart.", text: "Scrub any of the ninety days. Compare the world with the shock, without it, and with companies adapting. Follow the log from a shortage back to the event that caused it.", src: "/media/hero.mp4", label: "The globe · lanes, shipments, stress" },
];

export function Flow() {
  return (
    <section className="wrap section" id="how">
      <Heading eyebrow="How it works" title="A sentence in. A story out.">You describe the world. Meridian does the arithmetic, and shows its work.</Heading>
      <div className="mt-20 grid gap-24">
        {FLOW.map((f, i) => (
          <Reveal key={f.n} className={`grid items-center gap-10 ${i % 2 ? "lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:[&>*:first-child]:order-2" : "lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"}`}>
            <div>
              <span className="font-mono text-[12px] text-white/35">{f.n}</span>
              <h3 className="mt-4 text-[clamp(26px,3vw,40px)] font-semibold leading-[1.02] tracking-[-0.04em]">{f.title}</h3>
              <p className="mt-4 max-w-[44ch] text-pretty text-[16.5px] leading-[1.55] text-white/55">{f.text}</p>
            </div>
            <Shot src={BASE + f.src} label={f.label} />
          </Reveal>
        ))}
      </div>
    </section>
  );
}

const SHAPES: PointShape[] = ["squircle", "pebble", "gumdrop", "clover", "cookie", "flower", "circle", "sunny"];
const MOODS: PointMood[] = ["thinking", "reading", "curious", "happy", "talking", "idle", "surprised", "listening"];

function Agents() {
  const [beat, setBeat] = useState(0);
  useEffect(() => { const id = window.setInterval(() => setBeat((b) => b + 1), 2600); return () => window.clearInterval(id); }, []);
  return (
    <ul className="mt-6 grid grid-cols-4 gap-x-2 gap-y-5">
      {world.agents.slice(0, 8).map((a, i) => (
        <li key={a.id} className="grid justify-items-center gap-2 text-center">
          <Point shape={SHAPES[i % SHAPES.length]} mood={MOODS[(i + beat) % MOODS.length]} look="around" size={46} color={i === beat % 8 ? "#ffffff" : "#8c8c8c"} />
          <span className="text-[11.5px] leading-tight text-white/55">{a.name}</span>
        </li>
      ))}
    </ul>
  );
}

function Pipeline() {
  const [at, setAt] = useState(1);
  useEffect(() => { const id = window.setInterval(() => setAt((n) => (n + 1) % 6), 1700); return () => window.clearInterval(id); }, []);
  const titles = ["Read the sentence", "Validate every effect", "Simulate the baseline", "Simulate the shock", "Let the agents adapt"];
  const steps: PlanStep[] = titles.map((title, i) => ({ title, status: i < at ? "done" : i === at ? "active" : "pending" }));
  return <Plan steps={steps} fold={0} marker="check" style={{ fontSize: 14 }} />;
}

export function Bento() {
  return (
    <section className="wrap section" id="inside">
      <Heading eyebrow="What is inside" title="Built to be believed.">A language model reads and explains. A deterministic engine computes every number.</Heading>
      <div className="bento mt-16">
        <Reveal className="card lg:col-span-3">
          <span className="eyebrow">You stay in control</span>
          <h3>Nothing runs until you say so.</h3>
          <p>The interpreter shows every effect and every assumption it made. Hold to approve.</p>
          <div className="demo rounded-[24px] border border-white/[0.07] bg-black/40 p-1">
            <Approve agent="Interpreter" action="Red Sea closed to commercial shipping" details={["Day 8 to 50", "Trade capacity ×0.45 on lanes via Suez", "Transit time ×1.50 on lanes via Suez", "Rerouting round the Cape is modelled as +50% transit time."]} undo="You can remove it afterwards" approveLabel="Hold to run the simulation" denyLabel="Discard" hold={650} style={{ width: "100%" }} />
          </div>
        </Reveal>

        <Reveal className="card lg:col-span-3" delay={0.08}>
          <span className="eyebrow">Three runs, every time</span>
          <h3>Every number has something to be compared with.</h3>
          <p>The same world without the shock, with it, and with companies adapting.</p>
          <div className="demo rounded-[20px] border border-white/[0.07] bg-black/40 p-5"><Pipeline /></div>
        </Reveal>

        <Reveal className="card lg:col-span-2">
          <span className="eyebrow">Company agents</span>
          <h3>Eight companies fight back.</h3>
          <p>They re-source, restock and reroute. The engine checks every move they propose.</p>
          <Agents />
        </Reveal>

        <Reveal className="card lg:col-span-2" delay={0.08}>
          <span className="eyebrow">Your order</span>
          <h3>What about my parcel?</h3>
          <p>Mention an order and the story answers for it.</p>
          <div className="ticket mt-6">
            <div className="flex items-center justify-between text-[12px] text-white/45"><span>China → Czechia</span><span>gift · by air</span></div>
            <div className="mt-3 flex items-end gap-3">
              <b className="text-[46px] font-semibold leading-none tracking-[-0.05em]">8</b>
              <span className="pb-1 text-[13.5px] text-white/55">days, normally 5</span>
              <span className="ml-auto pb-1"><Confidence value={0.3} label reason={["One lane of a synthetic world.", "No customs, carriers or seller stock are modelled."]} /></span>
            </div>
            <p className="mt-4 border-t border-dashed border-white/15 pt-3 text-[13px] leading-snug text-[#9fe0b4]">When a faster lane exists, Meridian proposes it as a new route.</p>
          </div>
          <small className="mt-3 block text-[11.5px] text-white/35">Figures from one run of the full simulator. An illustration, not a delivery promise.</small>
        </Reveal>

        <Reveal className="card lg:col-span-2" delay={0.16}>
          <span className="eyebrow">Reproducible</span>
          <h3>Same input, same world.</h3>
          <p>No clock, no IO, no unordered iteration. Each run is stored with a digest and can be replayed bit for bit.</p>
          <pre className="digest mt-6">{`run     adaptive · seed 42
engine  cascade 0.1.0
world   global-mvp-v1
frames  90 days × 68 sites
check   sha-256 of every frame
replay  must match the digest`}</pre>
        </Reveal>

        <Reveal className="card lg:col-span-6">
          <div className="grid items-center gap-8 lg:grid-cols-2">
            <div>
              <span className="eyebrow">Grounded</span>
              <h3>Old economics, new interface.</h3>
              <p className="max-w-[46ch]">Under the globe is a production network in the tradition of input-output models and disaster-impact research, with an ordering rule estimated on real decision makers.</p>
              <Link href="/paper" className="link mt-5 inline-block">Read the white paper →</Link>
            </div>
            <p className="rounded-[20px] border border-white/[0.07] bg-black/40 p-6 text-[16px] leading-[1.75] text-white/75">
              A plant that loses an input cuts its output, and the shortfall travels downstream with a delay set by transport times and inventories. <Cite source={[REFS[1], REFS[2], REFS[3]]} look="number" index={2} /> Producers follow fixed recipes, <Cite source={REFS[0]} look="number" index={1} /> and they order with the anchoring rule Sterman measured in people. <Cite source={REFS[6]} look="number" index={7} />
            </p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

export function Principle() {
  return (
    <section className="wrap section">
      <Reveal>
        <Aura level={0.35} palette={["#ffffff", "#eb6263", "#ffc9a3", "#7f8cff"]} intensity={0.7} speed={0.5} radius={36} className="block rounded-[36px]">
          <div className="rounded-[36px] border border-white/[0.07] bg-[#0d0d0d] px-[clamp(24px,6vw,90px)] py-[clamp(56px,10vw,120px)] text-center">
            <span className="eyebrow">The rule</span>
            <p className="mx-auto mt-6 max-w-[14ch] text-balance text-[clamp(40px,7vw,96px)] font-semibold leading-[0.95] tracking-[-0.055em]">AI decides. The engine computes.</p>
            <p className="mx-auto mt-7 max-w-[52ch] text-pretty text-[17px] leading-[1.5] text-white/55">A language model may read your sentence, propose what companies do, and explain the outcome. It never changes a number. Every quantity on screen comes from CASCADE, a simulation engine written in Rust.</p>
          </div>
        </Aura>
      </Reveal>
    </section>
  );
}

export function Run() {
  return (
    <section className="wrap section" id="run">
      <Heading eyebrow="Run it yourself" title="Two terminals. The real thing.">You need Node 20+ and the stable Rust toolchain.</Heading>
      <Reveal className="mx-auto mt-12 max-w-[820px]">
        <pre className="code">{`git clone ${REPO}.git && cd meridian

# 1. the CASCADE engine and API, on http://127.0.0.1:8080
cd backend && cp .env.example .env
cargo run --release -p cascade-server

# 2. the app, on http://localhost:5173 (second terminal, repository root)
npm install
npm run dev`}</pre>
        <div className="mt-7 flex flex-wrap justify-center gap-2">
          {APP && <a className="btn primary" href={APP}>Open the recorded run</a>}
          <a className={APP ? "btn" : "btn primary"} href={REPO} target="_blank" rel="noreferrer">Get the source</a>
          <Link className="btn" href="/paper">Read the white paper</Link>
        </div>
      </Reveal>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="wrap mt-[clamp(80px,13vh,150px)] flex flex-wrap justify-between gap-x-8 gap-y-2 border-t border-white/[0.07] py-7 text-[13px] text-white/35">
      <p>The world is synthetic and calibrated, not real trade data. Results illustrate how shocks propagate. They are not forecasts.</p>
      <p>Meridian · built on CASCADE · interface made with Fragms</p>
    </footer>
  );
}

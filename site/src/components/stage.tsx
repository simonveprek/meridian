"use client";

// The hero: a globe you can run a simulation on. Type an event, approve the reading, and the
// stand-in engine plays ninety days on the globe behind the headline.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Approve } from "@/fragms/approve";
import { Composer } from "@/fragms/composer";
import { Plan, type PlanStep } from "@/fragms/plan";
import { Snow } from "@/engine/ui/Snow";
import { tickDate } from "@/engine/sim/scenarios";
import type { MetricKey, WorldEvent } from "@/engine/sim/types";
import { EXAMPLES, HORIZON, SCENARIOS, read, simulate, world, type Scenario } from "@/lib/sim";
import { Globe, type GlobeFrame } from "./globe";

const EASE = [0.22, 1, 0.36, 1] as const;
const METRIC: Record<string, string> = { production_capacity: "Production capacity", demand: "Demand", trade_capacity: "Trade capacity", lead_time: "Transit time", transport_cost: "Transport cost" };
const CHARTS: { key: MetricKey; label: string; unit: string }[] = [
  { key: "fulfillment", label: "Household demand met", unit: "%" },
  { key: "production", label: "Industrial output", unit: "" },
  { key: "price", label: "Prices", unit: "" },
  { key: "trade", label: "Trade volume", unit: "" },
];
const date = (t: number) => tickDate(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export function Stage() {
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const sim = useMemo(() => (scenario ? simulate(scenario) : null), [scenario]);
  const [draft, setDraft] = useState<{ scenario: Scenario; event: WorldEvent } | null>(null);
  const [note, setNote] = useState("");
  const [day, setDay] = useState(0);
  const [playing, setPlaying] = useState(false);
  const clock = useRef(0);

  const start = useCallback((s: Scenario) => {
    setDraft(null); setNote(""); clock.current = 0; setDay(0); setScenario(s); setPlaying(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);
  const submit = (text: string) => {
    if (!text.trim()) return;
    const got = read(text);
    if (typeof got === "string") { setDraft(null); setNote(got); return; }
    setNote(""); setDraft({ scenario: got, event: got.events()[0] });
  };
  const close = () => { setPlaying(false); setScenario(null); setDay(0); clock.current = 0; };

  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      clock.current = Math.min(HORIZON, clock.current + ((now - last) / 1000) * 5);
      last = now;
      setDay(Math.floor(clock.current));
      if (clock.current >= HORIZON) { setPlaying(false); return; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  const toggle = () => { if (!playing && clock.current >= HORIZON) { clock.current = 0; setDay(0); } setPlaying((p) => !p); };

  const run = sim?.runSet.runs.adaptive ?? null;
  const beats = sim?.story.beats ?? [];
  const title = beats.find((b) => b.kind === "title");
  const outro = beats.find((b) => b.kind === "outro");
  const current = [...beats].reverse().find((b) => b.kind === "beat" && b.tick <= day);
  const done = day >= HORIZON;
  const live = !!sim;

  // The globe reads this every frame, so playback never re-renders the canvas.
  const frame = useRef<GlobeFrame>({ run: null, day: 0, focus: null, live: false });
  frame.current = { run, day, live, focus: live ? (done ? null : current?.lonLat ?? sim?.origin ?? null) : null };
  const getFrame = useCallback(() => frame.current, []);

  const worst = run
    ? world.countries.map((c, i) => ({ name: c.name, s: run.countryStress[day * run.nCountries + i] })).filter((c) => c.s > 0.02).sort((a, b) => b.s - a.s).slice(0, 4)
    : [];
  const steps: PlanStep[] = sim
    ? [
        { title: "Read the sentence", status: "done" },
        { title: "Review and approve the reading", status: "done" },
        { title: "Simulate 90 days, three times", status: "done" },
        { title: "Play it back", detail: `Day ${day} of ${HORIZON}`, status: done ? "done" : "active" },
      ]
    : [];

  return (
    <section className="stage relative isolate h-[100svh] min-h-[780px] overflow-hidden">
      <div className="stars absolute inset-0 -z-10" aria-hidden="true" />
      <Globe frame={getFrame} className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-[#060606] to-transparent" aria-hidden="true" />

      <AnimatePresence mode="wait">
        {!live ? (
          <motion.div key="idle" className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center px-5 pt-[clamp(96px,15vh,170px)] text-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, y: -24, filter: "blur(10px)" }} transition={{ duration: 0.6, ease: EASE }}>
            <motion.a href="#run" className="pill pointer-events-auto" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: EASE }}>
              <i /> Shown live at the presentation <span>Full simulator runs locally</span>
            </motion.a>
            <motion.h1 className="mt-7 max-w-[13ch] text-balance text-[clamp(44px,8.2vw,118px)] font-semibold leading-[0.93] tracking-[-0.055em]" initial={{ opacity: 0, y: 18, filter: "blur(14px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} transition={{ duration: 1.1, delay: 0.1, ease: EASE }}>
              One sentence moves the world.
            </motion.h1>
            <motion.p className="mt-6 max-w-[46ch] text-pretty text-[clamp(16px,1.5vw,20px)] leading-[1.45] text-white/70" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 1, delay: 0.35 }}>
              Type what happens. Meridian simulates ninety days of global trade and tells you what it means for the thing you are waiting for.
            </motion.p>
          </motion.div>
        ) : (
          <motion.div key="live" className="pointer-events-none absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.6, delay: 0.2 }}>
            <div className="absolute inset-x-0 top-[86px] flex flex-col items-center px-5 text-center">
              <span className="eyebrow">Simulating · in your browser</span>
              <h2 className="mt-2 text-[clamp(22px,2.6vw,34px)] font-semibold tracking-[-0.035em]">{sim.events[0].title}</h2>
            </div>

            <div className="hud absolute left-[clamp(16px,3vw,44px)] top-1/2 w-[min(330px,calc(100vw-32px))] -translate-y-1/2 max-lg:top-auto max-lg:bottom-[232px] max-lg:left-1/2 max-lg:-translate-x-1/2 max-lg:translate-y-0">
              <div className="flex items-baseline gap-2">
                <b className="font-mono text-[44px] font-medium leading-none tracking-[-0.04em] tabular-nums">{String(day).padStart(2, "0")}</b>
                <span className="text-[13px] text-white/50">day · {date(day)}</span>
              </div>
              <AnimatePresence mode="wait">
                <motion.div key={done ? "end" : current?.id ?? "start"} className="glass mt-4 rounded-[22px] p-5" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6, filter: "blur(6px)" }} transition={{ duration: 0.4, ease: EASE }} aria-live="polite">
                  {done && outro ? (
                    <>
                      <span className="eyebrow">After {HORIZON} days</span>
                      <p className="mt-2 text-[19px] leading-[1.28] tracking-[-0.02em]">{outro.text}</p>
                    </>
                  ) : current ? (
                    <>
                      <span className="eyebrow">{current.label ?? "Turning point"}{current.where ? ` · ${current.where}` : ""}</span>
                      <p className="mt-2 text-[19px] leading-[1.28] tracking-[-0.02em]">{current.text.replace(/_/g, " ")}</p>
                    </>
                  ) : (
                    <>
                      <span className="eyebrow">Scenario · {HORIZON} days from {date(0)}</span>
                      <p className="mt-2 text-[19px] leading-[1.28] tracking-[-0.02em]">{title?.note ?? sim.scenario.blurb}</p>
                    </>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            <aside className="hud glass absolute right-[clamp(16px,3vw,44px)] top-1/2 w-[296px] -translate-y-1/2 rounded-[24px] p-5 max-lg:hidden">
              <Plan steps={steps} fold={3} progress={false} style={{ fontSize: 13.5 }} />
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-white/[0.07] pt-3 text-[11.5px] text-white/50">
                <span className="key"><i className="bg-white" />adapting</span>
                <span className="key"><i className="bg-[#eb6263]" />no adaptation</span>
                <span className="key"><i className="dash" />no shock</span>
              </div>
              {run && CHARTS.map((c) => <Chart key={c.key} label={c.label} unit={c.unit} day={day} a={run.metrics[c.key]} d={sim.runSet.runs.disrupted.metrics[c.key]} b={sim.runSet.runs.baseline.metrics[c.key]} />)}
              <h4 className="mb-1.5 mt-3 text-[11.5px] text-white/50">Most affected</h4>
              {worst.length === 0 ? <p className="text-[12.5px] text-white/35">No economy is under stress yet.</p> : (
                <ul>{worst.map((c) => (
                  <li key={c.name} className="grid grid-cols-[92px_1fr_34px] items-center gap-2 py-[3px] text-[12.5px]">
                    <span>{c.name}</span>
                    <i className="h-[3px] overflow-hidden rounded-full bg-white/10"><i className="block h-full rounded-full bg-[#eb6263] transition-[width] duration-200" style={{ width: `${Math.min(100, c.s * 100)}%` }} /></i>
                    <b className="text-right font-mono text-[12px] font-normal">{Math.round(c.s * 100)}%</b>
                  </li>
                ))}</ul>
              )}
            </aside>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.div className="dock absolute bottom-[26px] left-1/2 grid w-[min(680px,calc(100vw-32px))] -translate-x-1/2 gap-2.5" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, delay: 0.5, ease: EASE }}>
        {draft && (
          <div className="glass rounded-[26px] p-1">
            <Approve
              key={draft.event.id + draft.scenario.blurb}
              agent="Interpreter (stand-in)"
              action={draft.event.title}
              details={[
                `Day ${draft.event.startTick} to ${Math.min(HORIZON, draft.event.endTickExclusive)}`,
                ...draft.event.effects.map((f) => `${METRIC[f.metric]} ×${f.multiplier.toFixed(2)} on ${f.label ?? `${f.targetIds.length} targets`}`),
                ...draft.event.assumptions,
              ]}
              undo="Runs in your browser. Nothing is sent anywhere."
              approveLabel="Hold to run the simulation"
              denyLabel="Discard"
              hold={650}
              onApprove={() => start(draft.scenario)}
              onDeny={() => setDraft(null)}
              style={{ width: "100%" }}
            />
          </div>
        )}
        {note && <p className="glass rounded-2xl px-4 py-2.5 text-[13.5px] text-white/60" role="status">{note}</p>}

        {live && (
          <div className="glass flex items-center gap-3 rounded-full py-1.5 pl-1.5 pr-4">
            <button className="grid h-9 w-9 flex-none place-items-center rounded-full bg-white text-black transition-transform active:scale-95" onClick={toggle} aria-label={playing ? "Pause" : done ? "Play again" : "Play"}>
              {playing ? <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><rect x="1.5" y="1" width="3.2" height="10" rx="1" /><rect x="7.3" y="1" width="3.2" height="10" rx="1" /></svg>
                : <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M2.5 1.2v9.6a.6.6 0 0 0 .9.5l8-4.8a.6.6 0 0 0 0-1L3.4.7a.6.6 0 0 0-.9.5Z" /></svg>}
            </button>
            <input className="scrub" type="range" min={0} max={HORIZON} value={day} onChange={(e) => { setPlaying(false); clock.current = Number(e.target.value); setDay(Number(e.target.value)); }} aria-label="Simulation day" />
            <span className="flex-none whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-white/60">day {day} / {HORIZON}</span>
            <button className="flex-none text-[12.5px] text-white/50 transition-colors hover:text-white" onClick={close}>Close</button>
          </div>
        )}

        <div className="snowbox">
          <Snow />
          <Composer
            variant="glass" size="medium" attachments={false}
            style={{ background: "rgb(16 16 16 / 0.78)", color: "#f2f2f2" }}
            onSubmit={({ text }) => submit(text)}
            placeholder={["Describe something that happens in the world", ...EXAMPLES]}
            actions={SCENARIOS.map((s) => ({ id: s.id, label: s.title, note: s.blurb, onSelect: () => start(s) }))}
          />
        </div>
        {!live && !draft && (
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <span className="mr-1 font-mono text-[10.5px] uppercase tracking-[0.14em] text-white/35">Try</span>
            {EXAMPLES.map((t) => <button key={t} className="chip" onClick={() => submit(t)}>{t}</button>)}
          </div>
        )}
      </motion.div>
    </section>
  );
}

function Chart({ label, unit, day, a, d, b }: { label: string; unit: string; day: number; a: Float32Array; d: Float32Array; b: Float32Array }) {
  const w = 240, h = 34;
  let lo = Infinity, hi = -Infinity;
  for (const s of [a, d, b]) for (let t = 0; t <= HORIZON; t++) { lo = Math.min(lo, s[t]); hi = Math.max(hi, s[t]); }
  const pad = Math.max(0.004, (hi - lo) * 0.15);
  lo -= pad; hi += pad;
  const x = (t: number) => (t / HORIZON) * w, y = (v: number) => h - ((v - lo) / (hi - lo)) * h;
  const line = (s: Float32Array, to: number) => Array.from({ length: to + 1 }, (_, t) => `${t ? "L" : "M"}${x(t).toFixed(1)} ${y(s[t]).toFixed(1)}`).join("");
  const delta = (a[day] - b[day]) * 100;
  const same = Math.abs(delta) < 0.05;
  return (
    <div className="mt-2.5 border-t border-white/[0.07] pt-2.5">
      <p className="flex items-baseline gap-2 text-[12px] text-white/50">
        <span className="flex-1">{label}</span>
        <b className="font-mono text-[13.5px] font-medium tabular-nums text-white">{(a[day] * 100).toFixed(1)}{unit}</b>
        <small className={`w-[52px] text-right font-mono text-[11px] ${same ? "" : "text-[#ff9c9c]"}`}>{same ? "normal" : `${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(1)}`}</small>
      </p>
      <svg className="mt-1.5 block h-[34px] w-full overflow-visible" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
        <path d={line(b, HORIZON)} fill="none" stroke="#7d7d7d" strokeWidth="1.25" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        <path d={line(d, day)} fill="none" stroke="#eb6263" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        <path d={line(a, day)} fill="none" stroke="#fff" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

// Guided playback. The camera travels to each turning point (the director lives in App);
// this overlay explains it: a caption with the local numbers on the left, and the state of
// the whole economy on the right as charts that draw themselves as the days pass.
import { Speed } from './Bar';
import { useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { tickDate } from '../sim/scenarios';
import { SECTORS, SECTOR_LABEL } from '../sim/types';
import type { MetricKey, Run, World, WorldEvent } from '../sim/types';
import type { Beat, Story } from '../story';
import type { Globe } from '../globe/Globe';
import type { DeliveryEstimate } from '../estimate';

const EASE = [0.22, 1, 0.36, 1] as const;
const date = (t: number) => tickDate(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const pct = (v: number, d = 0) => `${(v * 100).toFixed(d)}%`;
const signed = (v: number, unit: string, d = 1) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}${unit}`;

/** Words fade up one after another. */
function Words({ text, delay = 0 }: { text: string; delay?: number }) {
  return (
    <>
      {text.split(/\s+/).map((w, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <span key={i} className="cine-word" style={{ animationDelay: `${delay + i * 24}ms` }}>{w} </span>
      ))}
    </>
  );
}

interface Series { key: MetricKey; label: string; fmt: (v: number) => string; delta: (v: number, b: number) => string; worse: (v: number, b: number) => boolean }
const SERIES: Series[] = [
  { key: 'fulfillment', label: 'Household demand met', fmt: (v) => pct(v, 1), delta: (v, b) => signed((v - b) * 100, ' pts'), worse: (v, b) => v < b - 0.002 },
  { key: 'production', label: 'Industrial output', fmt: (v) => (v * 100).toFixed(1), delta: (v, b) => signed((v - b) * 100, ''), worse: (v, b) => v < b - 0.01 },
  { key: 'price', label: 'Prices', fmt: (v) => (v * 100).toFixed(1), delta: (v, b) => signed((v - b) * 100, ''), worse: (v, b) => v > b + 0.01 },
  { key: 'trade', label: 'Trade volume', fmt: (v) => (v * 100).toFixed(1), delta: (v, b) => signed((v - b) * 100, ''), worse: (v, b) => v < b - 0.01 },
];

/** One indicator: the baseline as a dashed reference, this run drawn up to today. */
function Chart({ s, run, base, tick, events }: { s: Series; run: Run; base: Run; tick: number; events: WorldEvent[] }) {
  const H = run.horizon;
  const a = run.metrics[s.key];
  const b = base.metrics[s.key];
  let lo = Infinity, hi = -Infinity;
  for (let t = 0; t <= H; t++) { lo = Math.min(lo, a[t], b[t]); hi = Math.max(hi, a[t], b[t]); }
  const padY = Math.max((hi - lo) * 0.18, 0.004);
  lo -= padY; hi += padY;
  const y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100;
  const path = (arr: Float32Array, to: number) => { let d = ''; for (let t = 0; t <= to; t++) d += `${t ? 'L' : 'M'}${t} ${y(arr[t]).toFixed(2)}`; return d; };
  const v = a[tick], bv = b[tick];
  const same = Math.abs(v - bv) < 0.0005;
  return (
    <div className="cine-chart">
      <div className="cine-chart-head">
        <span>{s.label}</span>
        <small className={!same && s.worse(v, bv) ? 'bad' : ''}>{same ? 'as normal' : s.delta(v, bv)}</small>
        <b>{s.fmt(v)}</b>
      </div>
      <div className="cine-plot">
        <svg viewBox={`0 0 ${H} 100`} preserveAspectRatio="none" aria-hidden="true">
          {events.map((e) => <rect key={e.id} className="span" x={e.startTick} width={Math.max(0, Math.min(H, e.endTickExclusive) - e.startTick)} y="0" height="100" />)}
          <path className="base" d={path(b, H)} />
          <path className="run" d={path(a, tick)} />
        </svg>
        <i className="cine-dot" style={{ left: `${(tick / H) * 100}%`, top: `${y(v)}%` }} />
      </div>
    </div>
  );
}

function Row({ label, value, level, bad }: { label: string; value: string; level: number; bad?: boolean }) {
  return (
    <li className={bad ? 'bad' : ''}>
      <span>{label}</span>
      <b>{value}</b>
      <i><i style={{ width: `${Math.max(0, Math.min(1, level)) * 100}%` }} /></i>
    </li>
  );
}

/** What is happening in the country the camera is looking at, on this day. */
function local(world: World, run: Run, ref: Run, tick: number, countryId: string) {
  const N = run.nNodes, E = run.nEdges;
  const nodes = world.nodes.filter((n) => n.countryId === countryId);
  const hh = nodes.find((n) => n.kind === 'households');
  const makers = nodes.filter((n) => n.kind === 'sector' && n.baseOutput > 0);
  const base = makers.reduce((a, n) => a + n.baseOutput, 0);
  const output = base > 0 ? makers.reduce((a, n) => a + run.nodeRatio[tick * N + n.idx] * n.baseOutput, 0) / base : null;
  const hit = makers.reduce<{ name: string; ratio: number; cover: number } | null>((worst, n) => {
    const r = run.nodeRatio[tick * N + n.idx];
    return !worst || r < worst.ratio ? { name: SECTOR_LABEL[n.sector!], ratio: r, cover: run.nodeCover[tick * N + n.idx] } : worst;
  }, null);
  // The inbound lane that has lost the most volume over the past week, against the same week without the shock.
  let lane: { from: string; what: string; ratio: number } | null = null;
  let lost = 0;
  const from = Math.max(0, tick - 6);
  for (const e of world.edges) {
    if (e.hidden || world.nodes[e.buyer].countryId !== countryId) continue;
    let now = 0, normal = 0;
    for (let t = from; t <= tick; t++) { now += run.edgeFlow[t * E + e.idx]; normal += ref.edgeFlow[t * E + e.idx]; }
    if (normal > 0 && normal - now > lost) {
      lost = normal - now;
      const s = world.nodes[e.supplier];
      lane = { from: world.countryById.get(s.countryId)?.name ?? s.countryId, what: SECTOR_LABEL[e.commodity].toLowerCase(), ratio: now / normal };
    }
  }
  return { demand: hh ? run.nodeRatio[tick * N + hh.idx] : null, output, hit, lane };
}

export function Cinema({ on, beat, story, writing, world, run, base, events, tick, globe, estimate, onExit, speed, onSpeed }: {
  speed?: number; onSpeed?: (s: number) => void;
  globe: Globe | null; estimate: DeliveryEstimate | null; on: boolean; beat: Beat | null; story: Story; writing: boolean; world: World; run: Run; base: Run; events: WorldEvent[]; tick: number; onExit: () => void;
}) {
  const t = Math.min(run.horizon, tick);
  const N = run.nNodes, C = run.nCountries;

  const sectors = useMemo(() => SECTORS.map((id) => {
    const nodes = world.nodes.filter((n) => n.sector === id && n.baseOutput > 0);
    return { id, nodes, base: nodes.reduce((a, n) => a + n.baseOutput, 0) };
  }).filter((s) => s.base > 0), [world]);
  const sectorNow = sectors.map((s) => ({ id: s.id, v: s.nodes.reduce((a, n) => a + run.nodeRatio[t * N + n.idx] * n.baseOutput, 0) / s.base }));
  const stressed = world.countries.map((c, ci) => ({ c, s: run.countryStress[t * C + ci] })).filter((x) => x.s > 0.005).sort((x, y) => y.s - x.s).slice(0, 4);
  const here = beat?.kind === 'beat' && beat.countryId ? local(world, run, base, beat.tick, beat.countryId) : null;
  const beats = story.beats.filter((b) => b.kind === 'beat');

  return (
    <AnimatePresence>
      {on && (
        <motion.div className="cine" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.5, ease: EASE }}>
          <i className="cine-vignette" />
          <motion.i className="cine-bar upper" initial={{ y: '-100%' }} animate={{ y: 0 }} exit={{ y: '-100%' }} transition={{ duration: 0.7, ease: EASE }} />
          <motion.i className="cine-bar lower" initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ duration: 0.7, ease: EASE }} />

          <div className="cine-head">
            <span>{writing ? 'Writing the narration…' : story.llm ? `Narrated by ${story.source}, from the simulation log` : 'Narrated from the simulation log'}</span>
            <div className="cine-tools">
              {speed !== undefined && onSpeed && <Speed value={speed} onChange={onSpeed} />}
              <button onClick={onExit}>Exit guided playback <kbd>Esc</kbd></button>
            </div>
          </div>

          {beat?.kind !== 'title' && beat?.kind !== 'outro' && (
            <motion.aside className="cine-panel glass" initial={{ opacity: 0, x: 18 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.6, delay: 0.2, ease: EASE }} aria-label="The economy today">
              <header>
                <h3>World economy</h3>
                <span>Day {t} · {date(t)}</span>
              </header>
              <div className="cine-legend"><span><i className="run" />this run</span><span><i className="base" />no shock</span><span><i className="span" />event active</span></div>
              {SERIES.map((s) => <Chart key={s.key} s={s} run={run} base={base} tick={t} events={events} />)}
              <div className="cine-axis" aria-hidden="true"><span>Day 0</span><span>30</span><span>60</span><span>{run.horizon}</span></div>

              <h4>Output by sector <small>vs normal</small></h4>
              <ul className="cine-rows">
                {sectorNow.map((s) => <Row key={s.id} label={SECTOR_LABEL[s.id]} value={pct(s.v)} level={s.v} bad={s.v < 0.9} />)}
              </ul>

              <h4>Most affected countries <small>stress</small></h4>
              {stressed.length === 0 && <p className="cine-none">No country is under stress yet.</p>}
              <ul className="cine-rows">
                {stressed.map(({ c, s }) => <Row key={c.id} label={c.name} value={pct(s)} level={s * 2.5} bad />)}
              </ul>
            </motion.aside>
          )}

          {/* The camera centres on the place in question; a soft pulse marks it. */}
          {beat?.kind === 'beat' && beat.lonLat && <i key={beat.id} className="cine-here" ref={(el) => { globe?.pin(el, beat.lonLat); return () => globe?.pin(null, null); }}><i /></i>}

          <AnimatePresence mode="wait">
            {beat?.kind === 'title' && (
              <motion.div key="title" className="cine-title" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, filter: 'blur(8px)' }} transition={{ duration: 0.6, ease: EASE }}>
                <span className="cine-kicker">Scenario · {run.horizon} days from {date(0)}</span>
                <motion.h1 initial={{ opacity: 0, filter: 'blur(12px)', y: 8 }} animate={{ opacity: 1, filter: 'blur(0px)', y: 0 }} transition={{ duration: 1.1, delay: 0.2, ease: EASE }}>{beat.text}</motion.h1>
                {beat.note && <motion.p className="cine-order" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, delay: 0.6, ease: EASE }}>{beat.note}</motion.p>}
                <p><Words text={`The same world is simulated three times: without the shock, with it, and with companies adapting. ${beats.length} turning points follow.`} delay={700} /></p>
              </motion.div>
            )}
            {beat?.kind === 'beat' && (
              <motion.div key={beat.id} className="cine-brief glass" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8, filter: 'blur(6px)' }} transition={{ duration: 0.5, ease: EASE }}>
                <span className="cine-kicker">Day {beat.tick} · {date(beat.tick)}{beat.label ? ` · ${beat.label}` : ''}</span>
                {beat.where && <motion.h2 initial={{ opacity: 0, filter: 'blur(10px)' }} animate={{ opacity: 1, filter: 'blur(0px)' }} transition={{ duration: 0.8, delay: 0.15, ease: EASE }}>{beat.where}</motion.h2>}
                <p><Words text={beat.text} delay={200} /></p>
                {here && (
                  <motion.dl initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.5, delay: 0.7, ease: EASE }}>
                    {here.demand !== null && <div className={here.demand < 0.97 ? 'bad' : ''}><dt>Household demand met</dt><dd>{pct(here.demand)}</dd></div>}
                    {here.output !== null && <div className={here.output < 0.9 ? 'bad' : ''}><dt>Industrial output</dt><dd>{pct(here.output)} <small>of normal</small></dd></div>}
                    {here.hit && here.hit.ratio < 0.98 && <div className="bad"><dt>Hardest-hit sector</dt><dd>{here.hit.name} {pct(here.hit.ratio)} <small>{here.hit.cover > 0 ? `· ${here.hit.cover.toFixed(1)} days of inputs left` : ''}</small></dd></div>}
                    {here.lane && here.lane.ratio < 0.95 && <div className="bad"><dt>Weakest supply lane</dt><dd>{here.lane.what} from {here.lane.from} <small>at {pct(here.lane.ratio)} of normal this week</small></dd></div>}
                  </motion.dl>
                )}
              </motion.div>
            )}
            {beat?.kind === 'outro' && (
              <motion.div key="outro" className="cine-title outro" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.7, ease: EASE }}>
                <span className="cine-kicker">After {run.horizon} days · {date(run.horizon)}</span>
                <motion.h1 initial={{ opacity: 0, filter: 'blur(12px)' }} animate={{ opacity: 1, filter: 'blur(0px)' }} transition={{ duration: 1.1, delay: 0.3, ease: EASE }}>{beat.text}</motion.h1>
                <div className="cine-stats glass">
                  {beat.stats?.map((s, i) => (
                    <motion.div key={s.label} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.9 + i * 0.16, ease: EASE }}>
                      <span>{s.label}</span><b>{s.value}</b>{s.note && <small>{s.note}</small>}
                    </motion.div>
                  ))}
                </div>
                {estimate && (
                  <motion.p className="cine-estimate" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 1.5, ease: EASE }}>
                    Your {estimate.item} from {estimate.from} to {estimate.to}{estimate.assumedTo ? ' (assumed)' : ''}: about <b>{estimate.days} days</b>, normally {estimate.normalDays}
                    {estimate.why.length ? `, because ${estimate.why.join(' and ')}` : ', so no real delay'}. {estimate.proposal && <span className="cine-proposal"><b>Proposed route</b> {estimate.proposal.text}{estimate.proposal.edgeIdx !== null ? ' It is the dotted green line on the globe.' : ''}</span>}
                    <small>A rough estimate from one {estimate.mode} lane, not a forecast.</small>
                  </motion.p>
                )}
                <button className="cine-done" onClick={onExit}>Explore the result</button>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

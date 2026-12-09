// Analytics: the whole run at a glance. Every block is a category that can be
// switched off, so the page only shows what you are looking into.
import { useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { flagUrl } from '../data/facts';
import type { ReactNode } from 'react';
import { recoveryTime } from '../sim/engine';
import { CHOKEPOINTS } from '../sim/sealanes';
import { chokepointEdgeIds, tickDate } from '../sim/scenarios';
import { SECTORS, SECTOR_LABEL } from '../sim/types';
import type { Id, MetricKey, RecordType, Run, RunSet, ScenarioKind, SimulationRecord, World, WorldEvent } from '../sim/types';
import { Segmented } from '../ui/Bar';

const KINDS: ScenarioKind[] = ['baseline', 'disrupted', 'adaptive'];
const KIND_LABEL: Record<ScenarioKind, string> = { baseline: 'Baseline', disrupted: 'Disrupted', adaptive: 'Adaptive' };
const VIEWS = KINDS.map((k) => ({ id: k, label: KIND_LABEL[k] }));

type Series = Record<ScenarioKind, ArrayLike<number>>;
type Fmt = (v: number) => string;

const pct: Fmt = (v) => `${(v * 100).toFixed(1)}%`;
const idx: Fmt = (v) => (v * 100).toFixed(1);
const days: Fmt = (v) => `${v.toFixed(1)} d`;
const day = (t: number) => tickDate(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Three scenario lines on one axis, told apart by dash and weight, with a crosshair readout. */
function LineChart({ series, fmt, events, tick, view, height = 150 }: { series: Series; fmt: Fmt; events: WorldEvent[]; tick: number; view: ScenarioKind; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const H = series.baseline.length - 1;
  let lo = Infinity, hi = -Infinity;
  for (const k of KINDS) for (let t = 0; t <= H; t++) { lo = Math.min(lo, series[k][t]); hi = Math.max(hi, series[k][t]); }
  const pad = Math.max((hi - lo) * 0.14, Math.abs(hi) * 0.01, 0.004);
  lo -= pad; hi += pad;
  const y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100;
  const path = (k: ScenarioKind) => Array.from({ length: H + 1 }, (_, t) => `${t ? 'L' : 'M'}${t} ${y(series[k][t]).toFixed(2)}`).join('');
  const at = hover ?? tick;
  const order = [...KINDS.filter((k) => k !== view), view];
  return (
    <div className="lc" style={{ height }}
      onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(Math.max(0, Math.min(H, Math.round(((e.clientX - r.left) / r.width) * H)))); }}
      onPointerLeave={() => setHover(null)}>
      <span className="lc-tick top">{fmt(hi - pad)}</span>
      <span className="lc-tick bottom">{fmt(lo + pad)}</span>
      <svg viewBox={`0 0 ${H} 100`} preserveAspectRatio="none" aria-hidden="true">
        <line className="lc-grid" x1="0" x2={H} y1={y(hi - pad)} y2={y(hi - pad)} />
        <line className="lc-grid" x1="0" x2={H} y1={y(lo + pad)} y2={y(lo + pad)} />
        {events.map((e) => <rect key={e.id} className="chart-event" x={e.startTick} width={Math.max(0, Math.min(H, e.endTickExclusive) - e.startTick)} y="0" height="100" />)}
        {order.map((k) => <path key={k} d={path(k)} className={`chart-line ${k}${k === view ? ' active' : ''}`} />)}
        <line className="chart-cursor" x1={at} x2={at} y1="0" y2="100" />
      </svg>
      {hover !== null && (
        <div className="lc-tip" style={hover > H / 2 ? { right: `${100 - (hover / H) * 100 + 2}%` } : { left: `${(hover / H) * 100 + 2}%` }}>
          <b>Day {hover} · {day(hover)}</b>
          {KINDS.map((k) => <span key={k}><i className={`swatch ${k}`} />{KIND_LABEL[k]}<em>{fmt(series[k][hover])}</em></span>)}
        </div>
      )}
    </div>
  );
}

function Legend({ view }: { view: ScenarioKind }) {
  return <div className="legend">{KINDS.map((k) => <span key={k} className={k === view ? 'on' : ''}><i className={`swatch ${k}`} />{KIND_LABEL[k]}</span>)}</div>;
}

function Card({ title, value, sub, children }: { title: string; value?: string; sub?: string; children: ReactNode }) {
  return (
    <div className="a-card">
      <header><h3>{title}</h3>{value && <b>{value}</b>}{sub && <small>{sub}</small>}</header>
      {children}
    </div>
  );
}

const METRICS: { key: MetricKey; label: string; fmt: Fmt }[] = [
  { key: 'fulfillment', label: 'Demand fulfilled', fmt: pct },
  { key: 'production', label: 'Production index', fmt: idx },
  { key: 'price', label: 'Price index', fmt: idx },
  { key: 'coverage', label: 'Inventory cover', fmt: days },
  { key: 'trade', label: 'Trade volume index', fmt: idx },
  { key: 'unmet', label: 'Cumulative unmet demand', fmt: (v) => v.toFixed(1) },
];
/** For the comparison table: which direction is bad, so we can report each run's worst day. */
const WORST: Record<MetricKey, 'min' | 'max'> = { fulfillment: 'min', production: 'min', price: 'max', coverage: 'min', trade: 'min', unmet: 'max' };

const MOMENTS: { type: RecordType; label: string; pick: 'first' | 'last' }[] = [
  { type: 'event_started', label: 'Event begins', pick: 'first' },
  { type: 'shortage_detected', label: 'First shortage', pick: 'first' },
  { type: 'production_changed', label: 'First output cut', pick: 'first' },
  { type: 'action_applied', label: 'First agent action', pick: 'first' },
  { type: 'event_ended', label: 'Event ends', pick: 'last' },
  { type: 'recovered', label: 'Last recovery', pick: 'last' },
];

const SECTIONS = [
  { id: 'story', label: 'Key moments' },
  { id: 'compare', label: 'Scenario comparison' },
  { id: 'indicators', label: 'Indicators' },
  { id: 'countries', label: 'Countries' },
  { id: 'sectors', label: 'Sectors' },
  { id: 'chokepoints', label: 'Chokepoints' },
  { id: 'agents', label: 'Agents' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

function build(world: World, runSet: RunSet) {
  const per = (f: (run: Run) => Float32Array): Series => ({ baseline: f(runSet.runs.baseline), disrupted: f(runSet.runs.disrupted), adaptive: f(runSet.runs.adaptive) });
  const sectors = SECTORS.map((s) => {
    const nodes = world.nodes.filter((n) => n.kind === 'sector' && n.sector === s);
    const base = nodes.reduce((a, n) => a + n.baseOutput, 0);
    return { id: s, series: per((run) => Float32Array.from({ length: run.horizon + 1 }, (_, t) => nodes.reduce((a, n) => a + run.nodeRatio[t * run.nNodes + n.idx] * n.baseOutput, 0) / base)) };
  });
  const edgeIdx = new Map(world.edges.map((e) => [e.id, e.idx]));
  const chokepoints = Object.entries(CHOKEPOINTS).map(([key, c]) => {
    const ids = chokepointEdgeIds(world, key).map((id) => edgeIdx.get(id)!);
    const base = ids.reduce((a, i) => a + world.edges[i].baseFlow, 0);
    return { key, label: c.label, lanes: ids.length, series: per((run) => Float32Array.from({ length: run.horizon + 1 }, (_, t) => (base > 0 ? ids.reduce((a, i) => a + run.edgeFlow[t * run.nEdges + i], 0) / base : 1))) };
  });
  return { sectors, chokepoints };
}

export function Analytics({ world, runSet, events, view, tick, onView, onCountry }: { world: World; runSet: RunSet; events: WorldEvent[]; view: ScenarioKind; tick: number; onView: (v: ScenarioKind) => void; onCountry: (id: Id) => void }) {
  const [shown, setShown] = useState<Set<SectionId>>(() => new Set(SECTIONS.map((s) => s.id)));
  const derived = useMemo(() => build(world, runSet), [world, runSet]);
  const quiet = events.length === 0;
  const kind = quiet ? 'baseline' : view;
  const run = runSet.runs[kind];
  const { disrupted, adaptive } = runSet.runs;
  const T = run.horizon;
  const C = run.nCountries;

  const toggle = (id: SectionId) => setShown((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const metricSeries = (k: MetricKey): Series => ({ baseline: runSet.runs.baseline.metrics[k], disrupted: disrupted.metrics[k], adaptive: adaptive.metrics[k] });

  const countries = useMemo(() => world.countries.map((c, ci) => {
    let peak = 0, peakDay = 0, stressDays = 0;
    const line: number[] = [];
    for (let t = 0; t <= T; t++) {
      const s = run.countryStress[t * C + ci];
      line.push(s);
      if (s > peak) { peak = s; peakDay = t; }
      if (s > 0.02) stressDays++;
    }
    return { c, ci, peak, peakDay, stressDays, line };
  }).sort((a, b) => b.peak - a.peak || a.c.name.localeCompare(b.c.name)), [world, run, T, C]);

  const agents = useMemo(() => {
    const by = new Map<string, { applied: number; rejected: number; kinds: Map<string, number> }>();
    for (const r of adaptive.log) {
      if (r.type !== 'action_applied' && r.type !== 'action_rejected') continue;
      const [name, rest = ''] = r.text.split(' · ');
      const action = rest.split(':')[0];
      const a = by.get(name) ?? { applied: 0, rejected: 0, kinds: new Map() };
      if (r.type === 'action_applied') a.applied++; else a.rejected++;
      a.kinds.set(action, (a.kinds.get(action) ?? 0) + 1);
      by.set(name, a);
    }
    return [...by.entries()].map(([name, a]) => ({ name, ...a })).sort((a, b) => b.applied + b.rejected - (a.applied + a.rejected));
  }, [adaptive]);

  const moments = useMemo(() => MOMENTS.map((m) => {
    const hits = run.log.filter((r) => r.type === m.type);
    const rec: SimulationRecord | undefined = m.pick === 'first' ? hits[0] : hits[hits.length - 1];
    return rec ? { ...m, rec, n: hits.length } : null;
  }).filter((m): m is NonNullable<typeof m> => !!m).sort((a, b) => a.rec.tick - b.rec.tick), [run]);
  const worst = (r: Run, k: MetricKey) => {
    let v = r.metrics[k][0], at = 0;
    for (let t = 1; t <= T; t++) { const x = r.metrics[k][t]; if (WORST[k] === 'min' ? x < v : x > v) { v = x; at = t; } }
    return { v, at };
  };

  const minFul = (r: Run) => Math.min(...r.metrics.fulfillment);
  const maxPrice = (r: Run) => Math.max(...r.metrics.price);
  const unmetD = disrupted.metrics.unmet[T], unmetA = adaptive.metrics.unmet[T];
  const rec = (r: Run) => { const v = recoveryTime(r, events); return v === null ? 'none needed' : v === 'open' ? `beyond day ${T}` : `${v} days`; };
  const maxActions = Math.max(1, ...agents.map((a) => a.applied + a.rejected));

  return (
    <main className="page analytics">
      <header className="page-head">
        <div>
          <h1>Analytics</h1>
          <p className="muted">
            {quiet
              ? 'No events are running, so every scenario sits on the baseline. Describe an event on the globe to see the three runs diverge.'
              : `${events.map((e) => e.title).join(' · ')}. Day ${tick} of ${T} is marked on every chart.`}
          </p>
        </div>
        {!quiet && <Segmented label="Scenario" value={view} options={VIEWS} onChange={onView} />}
      </header>

      <div className="pills cats" role="group" aria-label="Categories">
        {SECTIONS.map((s) => <button key={s.id} aria-pressed={shown.has(s.id)} className={shown.has(s.id) ? 'on' : ''} onClick={() => toggle(s.id)}>{s.label}</button>)}
      </div>

      {!quiet && (
        <section className="tiles">
          <div><span>Lowest demand fulfilment</span><b>{pct(minFul(run))}</b><small>adaptive {pct(minFul(adaptive))} · disrupted {pct(minFul(disrupted))}</small></div>
          <div><span>Peak price index</span><b>{idx(maxPrice(run))}</b><small>adaptive {idx(maxPrice(adaptive))} · disrupted {idx(maxPrice(disrupted))}</small></div>
          <div><span>Unmet demand by day {T}</span><b>{run.metrics.unmet[T].toFixed(1)}</b><small>{unmetD <= 1e-6 ? 'no loss in the disrupted run' : unmetA <= unmetD ? `adaptation avoids ${Math.round((1 - unmetA / unmetD) * 100)}% of the loss` : `adaptation adds ${Math.round((unmetA / unmetD - 1) * 100)}% to the loss`}</small></div>
          <div><span>Recovery time</span><b>{rec(run)}</b><small>adaptive {rec(adaptive)} · disrupted {rec(disrupted)}</small></div>
        </section>
      )}

      {!quiet && shown.has('story') && (
        <section>
          <div className="sec-head"><h2>Key moments</h2><span className="muted small">{KIND_LABEL[kind]} run, in order.</span></div>
          <ol className="moments">
            {moments.map((m) => (
              <li key={m.type}>
                <span className="num">Day {m.rec.tick}<small>{day(m.rec.tick)}</small></span>
                <div><b>{m.label}</b>{m.n > 1 && <small>{m.n} in total</small>}<p>{m.rec.text.replace(/^Event (begins|ends): /, '')}</p></div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {!quiet && shown.has('compare') && (
        <section>
          <div className="sec-head"><h2>Scenario comparison</h2><span className="muted small">Each run's worst day for every indicator.</span></div>
          <table className="a-table">
            <thead><tr><th>Indicator</th>{KINDS.map((k) => <th key={k} className="r">{KIND_LABEL[k]}</th>)}<th className="r">Adaptive vs disrupted</th></tr></thead>
            <tbody>
              {METRICS.map((m) => {
                const w = { baseline: worst(runSet.runs.baseline, m.key), disrupted: worst(disrupted, m.key), adaptive: worst(adaptive, m.key) };
                const gap = w.adaptive.v - w.disrupted.v;
                const better = WORST[m.key] === 'min' ? gap > 1e-4 : gap < -1e-4;
                const same = Math.abs(gap) <= 1e-4;
                return (
                  <tr key={m.key}>
                    <td>{m.label}</td>
                    {KINDS.map((k) => <td key={k} className={`r num${k === kind ? ' cur' : ''}`}>{m.fmt(w[k].v)}{k !== 'baseline' && <small>day {w[k].at}</small>}</td>)}
                    <td className="r">{same ? <span className="muted">no difference</span> : <span className={`verdict ${better ? 'good' : 'bad'}`}>{better ? 'better' : 'worse'}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      {shown.has('indicators') && (
        <section>
          <div className="sec-head"><h2>Indicators</h2><Legend view={kind} /></div>
          <div className="a-grid three">
            {METRICS.map((m) => (
              <Card key={m.key} title={m.label} value={m.fmt(run.metrics[m.key][tick])} sub={`day ${tick}`}>
                <LineChart series={metricSeries(m.key)} fmt={m.fmt} events={events} tick={tick} view={kind} height={130} />
              </Card>
            ))}
          </div>
        </section>
      )}

      {shown.has('countries') && (
        <section>
          <div className="sec-head"><h2>Countries</h2><span className="muted small">Stress is the larger of unmet household demand and 0.7 × lost output. {KIND_LABEL[kind]} run. Click a row to open it on the globe.</span></div>
          <table className="a-table">
            <thead><tr><th>Country</th><th>Stress over time</th><th className="r">Peak</th><th className="r">Peak day</th><th className="r">Days under stress</th><th className="r">Day {tick}</th></tr></thead>
            <tbody>
              {countries.map(({ c, ci, peak, peakDay, stressDays, line }) => (
                <tr key={c.id} className={`link-row${peak > 0.02 ? '' : ' calm'}`} tabIndex={0} onClick={() => onCountry(c.id)} onKeyDown={(e) => { if (e.key === 'Enter') onCountry(c.id); }}>
                  <td><span className="cname">{flagUrl(c.num) && <img src={flagUrl(c.num)!} alt="" loading="lazy" />}{c.name}<ArrowUpRight size={12} /></span></td>
                  <td>
                    <svg className="spark" viewBox={`0 0 ${T} 20`} preserveAspectRatio="none" aria-hidden="true">
                      <path d={`M0 20${line.map((s, t) => `L${t} ${(20 - s * 19).toFixed(2)}`).join('')}L${T} 20Z`} />
                    </svg>
                  </td>
                  <td className="r num">{peak > 0.005 ? pct(peak) : '—'}</td>
                  <td className="r num">{peak > 0.005 ? peakDay : '—'}</td>
                  <td className="r num">{stressDays || '—'}</td>
                  <td className="r num">{pct(run.countryStress[tick * C + ci])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {shown.has('sectors') && (
        <section>
          <div className="sec-head"><h2>Sectors</h2><span className="muted small">World output of each sector, 100 = baseline.</span></div>
          <div className="a-grid three">
            {derived.sectors.map((s) => (
              <Card key={s.id} title={SECTOR_LABEL[s.id]} value={idx(s.series[kind][tick])}>
                <LineChart series={s.series} fmt={idx} events={events} tick={tick} view={kind} height={96} />
              </Card>
            ))}
          </div>
        </section>
      )}

      {shown.has('chokepoints') && (
        <section>
          <div className="sec-head"><h2>Chokepoints</h2><span className="muted small">Goods shipped on the lanes through each passage, 100 = planned flow.</span></div>
          <div className="a-grid three">
            {derived.chokepoints.map((c) => (
              <Card key={c.key} title={c.label} value={idx(c.series[kind][tick])} sub={`${c.lanes} lanes`}>
                <LineChart series={c.series} fmt={idx} events={events} tick={tick} view={kind} height={96} />
              </Card>
            ))}
          </div>
        </section>
      )}

      {shown.has('agents') && (
        <section>
          <div className="sec-head"><h2>Agents</h2><span className="muted small">Actions proposed in the adaptive run and what the engine did with them.</span></div>
          {agents.length === 0 ? <p className="muted">No agent has needed to act.</p> : (
            <table className="a-table">
              <thead><tr><th>Agent</th><th>Actions</th><th className="r">Applied</th><th className="r">Rejected</th><th>Types</th></tr></thead>
              <tbody>
                {agents.map((a) => (
                  <tr key={a.name}>
                    <td>{a.name}</td>
                    <td><span className="hbar" title={`${a.applied} applied, ${a.rejected} rejected`}><i style={{ width: `${(a.applied / maxActions) * 100}%` }} /><i className="rej" style={{ width: `${(a.rejected / maxActions) * 100}%` }} /></span></td>
                    <td className="r num">{a.applied}</td>
                    <td className="r num">{a.rejected}</td>
                    <td className="muted small">{[...a.kinds.entries()].map(([k, n]) => `${k} ×${n}`).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {shown.size === 0 && <p className="muted">Every category is switched off. Pick one above.</p>}
    </main>
  );
}

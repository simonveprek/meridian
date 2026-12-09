import { recoveryTime } from '../sim/engine';
import type { MetricKey, RunSet, ScenarioKind, WorldEvent } from '../sim/types';

const KINDS: ScenarioKind[] = ['baseline', 'disrupted', 'adaptive'];

interface MetricDef { key: MetricKey; label: string; fmt: (v: number) => string; delta: (v: number, b: number) => string; higherIsBetter: boolean }

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const idx = (v: number) => (v * 100).toFixed(1);
const pts = (v: number, b: number) => `${v - b >= 0 ? '+' : '−'}${Math.abs((v - b) * 100).toFixed(1)}`;

const METRICS: MetricDef[] = [
  { key: 'fulfillment', label: 'Demand fulfilled', fmt: pct, delta: (v, b) => `${pts(v, b)} pts`, higherIsBetter: true },
  { key: 'production', label: 'Production index', fmt: idx, delta: pts, higherIsBetter: true },
  { key: 'price', label: 'Price index', fmt: idx, delta: pts, higherIsBetter: false },
  { key: 'coverage', label: 'Inventory cover', fmt: (v) => `${v.toFixed(1)} d`, delta: (v, b) => `${v - b >= 0 ? '+' : '−'}${Math.abs(v - b).toFixed(1)} d`, higherIsBetter: true },
  { key: 'trade', label: 'Trade volume index', fmt: idx, delta: pts, higherIsBetter: true },
];

function Chart({ runSet, metric, view, tick }: { runSet: RunSet; metric: MetricKey; view: ScenarioKind; tick: number }) {
  const H = runSet.runs.baseline.horizon;
  let lo = Infinity, hi = -Infinity;
  for (const k of KINDS) for (const v of runSet.runs[k].metrics[metric]) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const pad = Math.max((hi - lo) * 0.12, Math.abs(hi) * 0.012, 0.004);
  lo -= pad; hi += pad;
  const y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100;
  const path = (k: ScenarioKind) => Array.from(runSet.runs[k].metrics[metric], (v, t) => `${t ? 'L' : 'M'}${t} ${y(v).toFixed(2)}`).join('');
  const order = [...KINDS.filter((k) => k !== view), view];
  return (
    <svg className="chart" viewBox={`0 0 ${H} 100`} preserveAspectRatio="none" aria-hidden="true">
      {runSet.events.map((e) => (
        <rect key={e.id} className="chart-event" x={e.startTick} width={Math.max(0, Math.min(H, e.endTickExclusive) - e.startTick)} y="0" height="100" />
      ))}
      {order.map((k) => <path key={k} d={path(k)} className={`chart-line ${k}${k === view ? ' active' : ''}`} />)}
      <line className="chart-cursor" x1={tick} x2={tick} y1="0" y2="100" />
    </svg>
  );
}

export function Impact({ runSet, view, tick, events }: { runSet: RunSet; view: ScenarioKind; tick: number; events: WorldEvent[] }) {
  const run = runSet.runs[view];
  const base = runSet.runs.baseline;
  const rec = recoveryTime(run, events);
  return (
    <div className="impact">
      <div className="legend">
        {KINDS.map((k) => (
          <span key={k} className={k === view ? 'on' : ''}><i className={`swatch ${k}`} />{k}</span>
        ))}
      </div>
      {METRICS.map((m) => {
        const v = run.metrics[m.key][tick];
        const b = base.metrics[m.key][tick];
        const worse = m.higherIsBetter ? v < b - 1e-4 : v > b + 1e-4;
        const same = Math.abs(v - b) < 5e-4;
        return (
          <div className="kpi" key={m.key}>
            <div className="kpi-head">
              <span className="kpi-label">{m.label}</span>
              <span className="kpi-value">{m.fmt(v)}</span>
              <span className={`kpi-delta${worse && !same ? ' bad' : ''}`}>{same ? 'at baseline' : `${m.delta(v, b)} vs baseline`}</span>
            </div>
            <Chart runSet={runSet} metric={m.key} view={view} tick={tick} />
          </div>
        );
      })}
      <div className="stats">
        <div><span>Cumulative unmet demand</span><b>{run.metrics.unmet[tick].toFixed(1)} <small>units</small></b></div>
        <div><span>Recovery time</span><b>{rec === null ? '—' : rec === 'open' ? `> day ${run.horizon}` : `${rec} days`}</b></div>
      </div>
    </div>
  );
}

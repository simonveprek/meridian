import { compact, countryFacts, useAsync } from '../data/facts';
import type { Selection } from '../globe/Globe';
import { SECTOR_LABEL } from '../sim/types';
import type { Edge, Run, SimulationRecord, World } from '../sim/types';

interface Props {
  world: World;
  run: Run;
  tick: number;
  selection: Selection | null;
  onJump: (rec: SimulationRecord) => void;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

function Bar({ value, alert }: { value: number; alert?: boolean }) {
  return <i className={`bar${alert ? ' bad' : ''}`}><i style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} /></i>;
}

/** Flag, a photo of the capital and a few reference facts, fetched live. */
function CountryCard({ selection }: { selection: Selection }) {
  const f = useAsync(() => countryFacts(selection.num!, selection.name), selection.num);
  if (!selection.num || f === null) return null;
  return (
    <div className="ccard">
      <div className={`ccard-photo${f && !f.photo?.image ? ' empty' : ''}`}>
        {f?.photo?.image && <img className="ccard-img" src={f.photo.image} alt={f.capital ?? ''} loading="lazy" />}
        {f && <img className="ccard-flag" src={f.flag} alt={`Flag of ${selection.name}`} />}
        {f?.capital && f.photo?.image && <span>{f.capital}</span>}
      </div>
      <dl>
        <div><dt>Capital</dt><dd>{f ? f.capital ?? '—' : '…'}</dd></div>
        <div><dt>Population</dt><dd>{f ? (f.population ? compact(f.population.value) : '—') : '…'}{f?.population && <small>{f.population.year}</small>}</dd></div>
        <div><dt>GDP</dt><dd>{f ? (f.gdp ? `$${compact(f.gdp.value)}` : '—') : '…'}{f?.gdp && <small>{f.gdp.year}</small>}</dd></div>
        <div><dt>Region</dt><dd>{f ? f.region ?? '—' : '…'}</dd></div>
      </dl>
      {f && <p className="ccard-src">World Bank · Wikipedia{f.photo && <> · <a href={f.photo.url} target="_blank" rel="noreferrer">about {f.capital}</a></>}</p>}
    </div>
  );
}

export function Explorer(props: Props) {
  return (
    <>
      {props.selection && <CountryCard selection={props.selection} />}
      <Model {...props} />
    </>
  );
}

function Model({ world, run, tick, selection, onJump }: Props) {
  if (!selection) {
    return (
      <div className="empty">
        <p>Select a country on the globe to see its sectors, stock levels, trade links and the chain of causes behind any change.</p>
        <p className="muted">Sixteen economies are modelled individually. Everything else is treated as rest of world.</p>
      </div>
    );
  }
  const country = selection.modelId ? world.countryById.get(selection.modelId) : null;
  if (!country) {
    return (
      <div className="empty">
        <p>Not modelled individually in this dataset. Its trade is aggregated into rest of world.</p>
      </div>
    );
  }
  const N = run.nNodes, E = run.nEdges;
  const nodes = world.nodes.filter((n) => n.countryId === country.id);
  const hh = nodes.find((n) => n.kind === 'households')!;
  const at = (arr: Float32Array, i: number) => arr[tick * N + i];
  const cross = (e: Edge) => world.nodes[e.supplier].countryId !== world.nodes[e.buyer].countryId;
  const flowOf = (e: Edge) => run.edgeFlow[tick * E + e.idx];
  const rank = (list: Edge[]) => list.filter((e) => cross(e) && (e.baseFlow > 0 || flowOf(e) > 1e-6)).sort((a, b) => Math.max(b.baseFlow, flowOf(b)) - Math.max(a.baseFlow, flowOf(a))).slice(0, 6);
  const inbound = rank(world.edges.filter((e) => world.nodes[e.buyer].countryId === country.id));
  const outbound = rank(world.edges.filter((e) => world.nodes[e.supplier].countryId === country.id));
  const byId = new Map(run.log.map((r) => [r.id, r]));
  const records = run.log.filter((r) => r.tick <= tick && r.countryIds.includes(country.id)).slice(-6).reverse();
  const agents = world.agents.filter((a) => a.controlledNodeIds.some((id) => id.startsWith(country.id)));

  const link = (e: Edge, dir: 'in' | 'out') => {
    const other = world.nodes[dir === 'in' ? e.supplier : e.buyer];
    const here = world.nodes[dir === 'in' ? e.buyer : e.supplier];
    const flow = flowOf(e);
    const ratio = e.baseFlow > 0 ? flow / e.baseFlow : 1;
    return (
      <li key={e.id} className="link">
        <span className="link-route">
          <b>{other.kind === 'households' ? `${other.countryId} households` : `${other.place}, ${other.countryId}`}</b>
          <span className="muted">{dir === 'in' ? '→' : '←'} {here.kind === 'households' ? 'households' : here.place}</span>
        </span>
        <span className="link-meta">{SECTOR_LABEL[e.commodity]} · {e.transport ?? e.mode} · {e.leadTime} d{e.candidate ? ' · new' : ''}</span>
        <span className={`num${ratio < 0.7 ? ' bad' : ''}`}>{e.baseFlow > 0 ? pct(ratio) : flow.toFixed(2)}</span>
        <Bar value={Math.min(1, ratio)} alert={ratio < 0.7} />
      </li>
    );
  };

  return (
    <div className="explorer">

      <section>
        <h4>Final demand</h4>
        <div className={`row${at(run.nodeRatio, hh.idx) < 0.97 ? ' bad' : ''}`}>
          <span>Households</span>
          <span className="num">{pct(at(run.nodeRatio, hh.idx))} met</span>
          <span className="num muted">{at(run.nodeCover, hh.idx).toFixed(1)} d stock</span>
          <Bar value={at(run.nodeRatio, hh.idx)} alert={at(run.nodeRatio, hh.idx) < 0.97} />
        </div>
      </section>

      <section>
        <h4>Sectors</h4>
        {nodes.filter((n) => n.kind === 'sector').map((n) => {
          const r = at(run.nodeRatio, n.idx);
          const idle = n.baseOutput <= 0;
          return (
            <div className={`row${!idle && r < 0.85 ? ' bad' : ''}`} key={n.id}>
              <span>{SECTOR_LABEL[n.sector!]} <span className="muted">{n.place}</span></span>
              <span className="num">{idle ? 'idle' : `${pct(r)} output`}</span>
              <span className="num muted">{idle ? 'reserve' : n.inputs.length ? `${at(run.nodeCover, n.idx).toFixed(1)} d inputs` : `price ${(at(run.nodePrice, n.idx) * 100).toFixed(0)}`}</span>
              <Bar value={idle ? 0 : Math.min(1, r)} alert={!idle && r < 0.85} />
            </div>
          );
        })}
      </section>

      {inbound.length > 0 && <section><h4>Depends on</h4><ul>{inbound.map((e) => link(e, 'in'))}</ul></section>}
      {outbound.length > 0 && <section><h4>Supplies</h4><ul>{outbound.map((e) => link(e, 'out'))}</ul></section>}

      <section>
        <h4>What happened here</h4>
        {records.length === 0 && <p className="muted small">Nothing recorded up to day {tick} in this scenario.</p>}
        <ul>
          {records.map((r) => {
            const cause = r.causeIds.map((id) => byId.get(id)).find(Boolean);
            return (
              <li key={r.id} className={`cause t-${r.type}`}>
                <button onClick={() => onJump(r)}><span className="num">D{r.tick}</span> {r.text}</button>
                {r.detail && <p className="muted small">{r.detail}</p>}
                {cause && <button className="because" onClick={() => onJump(cause)}>↳ because, day {cause.tick}: {cause.text}</button>}
              </li>
            );
          })}
        </ul>
      </section>

      {agents.length > 0 && (
        <section>
          <h4>Agents</h4>
          {agents.map((a) => (
            <div className="agent" key={a.id}>
              <b>{a.name}</b>
              <span className="muted">{a.kind} · {a.policy === 'llm' ? (world.source === 'backend' ? 'LLM policy' : 'LLM policy (mocked)') : 'rule-based'} · decides every {a.decisionIntervalTicks} days</span>
            </div>
          ))}
          {run.scenario !== 'adaptive' && <p className="muted small">Agents only act in the Adaptive scenario.</p>}
        </section>
      )}
    </div>
  );
}

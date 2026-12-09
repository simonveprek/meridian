import { ArrowUpRight, ChevronDown, Play } from 'lucide-react';
import { CONFLICTS, CONFLICTS_AS_OF, CONFLICT_KINDS, CONFLICT_SOURCES, CONFLICT_WIKI } from '../data/conflicts';
import type { Conflict, ConflictKind } from '../data/conflicts';
import { useAsync, wikiSummary } from '../data/facts';

interface Props {
  kinds: Set<ConflictKind>;
  active: string | null;
  onKinds: (k: Set<ConflictKind>) => void;
  onPick: (c: Conflict | null) => void;
  onSimulate: (text: string) => void;
}

function Detail({ c, onSimulate }: { c: Conflict; onSimulate: (text: string) => void }) {
  const wiki = useAsync(() => wikiSummary(CONFLICT_WIKI[c.id]), CONFLICT_WIKI[c.id] ?? null);
  return (
    <div className="c-body">
      {wiki?.image && <img className="c-img" src={wiki.image} alt="" loading="lazy" />}
      <p>{c.summary}</p>
      <div className="c-fact"><span>Trade exposure</span>{c.exposure}</div>
      <div className="c-actions">
        {c.whatIf && (
          <button className="c-sim" title={c.whatIf} onClick={() => onSimulate(c.whatIf!)}>
            <Play size={11} fill="currentColor" strokeWidth={0} />Simulate the impact
          </button>
        )}
        {wiki && <a href={wiki.url} target="_blank" rel="noreferrer">Wikipedia<ArrowUpRight size={12} /></a>}
      </div>
      {c.whatIf && <p className="c-note">Runs “{c.whatIf}” through the interpreter for your approval.</p>}
    </div>
  );
}

/** Current conflicts grouped by category. Picking one flies the globe to it. */
export function Conflicts({ kinds, active, onKinds, onPick, onSimulate }: Props) {
  const toggle = (k: ConflictKind) => { const next = new Set(kinds); if (next.has(k)) next.delete(k); else next.add(k); onKinds(next); };
  const shown = CONFLICTS.filter((c) => kinds.has(c.kind)).length;
  return (
    <div className="conflicts">
      <p className="c-lede"><b>{shown}</b> of {CONFLICTS.length} shown on the globe · as of {CONFLICTS_AS_OF}</p>
      <div className="c-cats" role="group" aria-label="Categories">
        {CONFLICT_KINDS.map((k) => {
          const n = CONFLICTS.filter((c) => c.kind === k.id).length;
          return (
            <button key={k.id} aria-pressed={kinds.has(k.id)} onClick={() => toggle(k.id)}>
              <i className={`dot k-${k.id}`} />
              <span><b>{k.label}</b><small>{k.note}</small></span>
              <em>{n}</em>
            </button>
          );
        })}
      </div>

      {shown === 0 && <p className="muted">Every category is switched off.</p>}
      {CONFLICT_KINDS.filter((k) => kinds.has(k.id)).map((k) => (
        <section key={k.id}>
          <h3>{k.label}</h3>
          <ul>
            {CONFLICTS.filter((c) => c.kind === k.id).map((c) => {
              const open = c.id === active;
              return (
                <li key={c.id} className={open ? 'open' : ''}>
                  <button className="c-head" aria-expanded={open} onClick={() => onPick(open ? null : c)}>
                    <i className={`dot k-${c.kind}`} />
                    <span><b>{c.name}</b><small>{c.region}</small></span>
                    <ChevronDown size={15} strokeWidth={1.5} />
                  </button>
                  {open && <Detail c={c} onSimulate={onSimulate} />}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <footer>
        <p>A hand-compiled snapshot, not a live feed. Red zones are indicative, not front lines. Nothing here affects the simulation until you simulate it.</p>
        {CONFLICT_SOURCES.map((s) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer">{s.label}<ArrowUpRight size={12} /></a>)}
      </footer>
    </div>
  );
}

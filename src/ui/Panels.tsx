import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import type { Layers } from '../globe/Globe';
import { SECTORS, SECTOR_LABEL } from '../sim/types';
import type { RecordType, Run, SectorId, SimulationRecord } from '../sim/types';

const EASE = [0.22, 1, 0.36, 1] as const;

/** A floating card that slides in from its side and can always be closed. */
export function Panel({ open, side, title, onClose, children }: { open: boolean; side: 'left' | 'right'; title: string; onClose: () => void; children: ReactNode }) {
  const dx = side === 'left' ? -16 : 16;
  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          className={`panel glass ${side}`}
          aria-label={title}
          initial={{ opacity: 0, x: dx }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: dx }}
          transition={{ duration: 0.3, ease: EASE }}
        >
          <header>
            <h2>{title}</h2>
            <button className="close" aria-label={`Close ${title}`} onClick={onClose}><X size={15} strokeWidth={1.75} /></button>
          </header>
          <div className="panel-body">{children}</div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

const FILTERS: { id: string; label: string; types: RecordType[] | null }[] = [
  { id: 'all', label: 'All', types: null },
  { id: 'production', label: 'Output', types: ['production_changed', 'recovered'] },
  { id: 'shortage', label: 'Shortages', types: ['shortage_detected'] },
  { id: 'agents', label: 'Agents', types: ['agent_proposed', 'action_applied', 'action_rejected', 'agent_fallback'] },
];

const TYPE_LABEL: Record<RecordType, string> = {
  event_started: 'Event',
  event_ended: 'Event',
  action_applied: 'Applied',
  action_rejected: 'Rejected',
  production_changed: 'Output',
  shortage_detected: 'Shortage',
  recovered: 'Recovered',
  agent_proposed: 'Proposed',
  agent_fallback: 'Fallback',
  shipment_delayed: 'Delayed',
};

export function Log({ run, tick, onJump }: { run: Run; tick: number; onJump: (r: SimulationRecord) => void }) {
  const [filter, setFilter] = useState('all');
  const types = FILTERS.find((f) => f.id === filter)!.types;
  const visible = useMemo(() => {
    const out: SimulationRecord[] = [];
    for (let i = run.log.length - 1; i >= 0 && out.length < 60; i--) {
      const r = run.log[i];
      if (r.tick <= tick && (!types || types.includes(r.type))) out.push(r);
    }
    return out;
  }, [run, tick, types]);

  return (
    <div className="log">
      <div className="pills">
        {FILTERS.map((f) => <button key={f.id} className={filter === f.id ? 'on' : ''} onClick={() => setFilter(f.id)}>{f.label}</button>)}
      </div>
      {visible.length === 0 && (
        <p className="muted">{run.log.length ? `Nothing has happened by day ${tick}.` : 'Nothing to report. Describe an event below to disturb the world.'}</p>
      )}
      <ol>
        {visible.map((r) => (
          <li key={r.id} className={`t-${r.type}`}>
            <button onClick={() => onJump(r)}>
              <span className="meta"><b>Day {r.tick}</b> {TYPE_LABEL[r.type]}</span>
              <span className="text">{r.text}</span>
              {r.detail && <span className="muted detail">{r.detail}</span>}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

const LAYERS: { id: keyof Layers; label: string }[] = [
  { id: 'links', label: 'Supply links' },
  { id: 'shipments', label: 'Shipments' },
  { id: 'flights', label: 'Air traffic' },
  { id: 'labels', label: 'Labels' },
  { id: 'conflicts', label: 'Conflicts' },
];

export function LayersMenu({ open, layers, commodity, onLayers, onCommodity }: {
  open: boolean; layers: Layers; commodity: SectorId | null; onLayers: (l: Layers) => void; onCommodity: (c: SectorId | null) => void;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="menu glass" initial={{ opacity: 0, y: -8, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8, scale: 0.98 }} transition={{ duration: 0.22, ease: EASE }}>
          {LAYERS.map((l) => (
            <label className="switch" key={l.id}>
              <span>{l.label}</span>
              <input type="checkbox" checked={layers[l.id]} onChange={(e) => onLayers({ ...layers, [l.id]: e.target.checked })} />
              <i />
            </label>
          ))}
          <h3>Show only</h3>
          <div className="pills">
            <button className={commodity === null ? 'on' : ''} onClick={() => onCommodity(null)}>Everything</button>
            {SECTORS.map((s) => (
              <button key={s} className={commodity === s ? 'on' : ''} onClick={() => onCommodity(commodity === s ? null : s)}>{SECTOR_LABEL[s]}</button>
            ))}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

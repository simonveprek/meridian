// The one thing always on screen: a Fragms Composer for describing events,
// the event waiting for approval, and a slim timeline.
import { Snow } from './Snow';
import { useEffect, useId, useState } from 'react';
import { motion } from 'framer-motion';
import { Pause, Play, X } from 'lucide-react';
import { interpretEvent, presets } from '../api';
import { Approve } from '../fragms/approve';
import { PRESENTING, RECORDING, SENTENCE, SPEEDS } from '../presentation';
import { Composer } from '../fragms/composer';
import { HORIZON } from '../sim/engine';
import { tickDate } from '../sim/scenarios';
import type { ScenarioKind, WorldEvent } from '../sim/types';

const METRIC: Record<string, string> = {
  production_capacity: 'Production capacity',
  demand: 'Demand',
  trade_capacity: 'Trade capacity',
  lead_time: 'Transit time',
  transport_cost: 'Transport cost',
};

const VIEWS: { id: ScenarioKind; label: string; hint: string }[] = [
  { id: 'baseline', label: 'Baseline', hint: 'The world with no shock' },
  { id: 'disrupted', label: 'Disrupted', hint: 'The shock, nobody adapts' },
  { id: 'adaptive', label: 'Adaptive', hint: 'The shock, agents respond' },
];

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { id: T; label: string; hint?: string }[]; onChange: (v: T) => void; label: string;
}) {
  const glide = useId();
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} title={o.hint} onClick={() => onChange(o.id)}>
          {o.id === value && <motion.span layoutId={glide} className="segmented-pill" transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }} />}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

interface Props {
  /** Engine progress or the last simulation error, shown above the composer. */
  status?: string | null;
  /** A button shown with the status line. */
  action?: { label: string; onClick: () => void } | null;
  events: WorldEvent[];
  view: ScenarioKind;
  tick: number;
  playing: boolean;
  onEvents: (e: WorldEvent[]) => void;
  onView: (v: ScenarioKind) => void;
  onTick: (t: number) => void;
  onPlay: (p: boolean) => void;
  /** A sentence sent from elsewhere in the app (e.g. a conflict's what-if) to interpret. */
  seed?: { text: string; n: number } | null;
  /** Playback speed, offered while presenting. */
  speed?: number;
  onSpeed?: (s: number) => void;
}

const FIXED = PRESENTING || RECORDING;

/** 1×, 5×, 10×, 20×: how fast the days run. */
export function Speed({ value, onChange }: { value: number; onChange: (s: number) => void }) {
  return (
    <div className="speed" role="radiogroup" aria-label="Playback speed">
      {SPEEDS.map((s) => <button key={s} role="radio" aria-checked={s === value} onClick={() => onChange(s)}>{s}×</button>)}
    </div>
  );
}

export function Bar({ status, action, events, view, tick, playing, onEvents, onView, onTick, onPlay, seed, speed, onSpeed }: Props) {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<WorldEvent | null>(null);
  const [note, setNote] = useState('');

  const submit = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true); setNote(''); setDraft(null);
    // Presenting or recording: whatever was typed is read as the recorded sentence.
    const res = await interpretEvent(FIXED ? SENTENCE : text, tick);
    setBusy(false);
    if (res.event) setDraft(res.event); else setNote(res.note);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (seed) void submit(seed.text); }, [seed?.n]);

  const date = tickDate(tick).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const pos = (t: number) => `${(Math.min(HORIZON, Math.max(0, t)) / HORIZON) * 100}%`;

  return (
    <div className="dock">
      {(status || note) && <p className="dock-note" role="status">{status || note}{status && action && <button type="button" className="dock-act" onClick={action.onClick}>{action.label}</button>}</p>}

      {draft && (
        <div className="glass approve">
          <Approve
            key={draft.id}
            agent="Interpreter"
            action={draft.title}
            details={[
              `Day ${draft.startTick} to ${Math.min(HORIZON, draft.endTickExclusive)}`,
              ...draft.effects.map((f) => `${METRIC[f.metric]} ×${f.multiplier.toFixed(2)} on ${f.label ?? `${f.targetIds.length} targets`}`),
              ...draft.assumptions,
            ]}
            undo="You can remove it afterwards"
            approveLabel="Hold to run the simulation"
            denyLabel="Discard"
            hold={650}
            onApprove={() => { onEvents([...events, draft]); setDraft(null); }}
            onDeny={() => setDraft(null)}
            style={{ width: '100%' }}
          />
        </div>
      )}

      {events.length > 0 && (
        <ul className="chips" aria-label="Active events">
          {events.map((e) => (
            <li key={e.id} className="glass">
              <span>{e.title}</span>
              <small>day {e.startTick}–{Math.min(HORIZON, e.endTickExclusive)}</small>
              <button aria-label={`Remove ${e.title}`} onClick={() => onEvents(events.filter((x) => x.id !== e.id))}><X size={12} strokeWidth={2} /></button>
            </li>
          ))}
        </ul>
      )}

      <div className="snowbox">
      <Snow />
      <Composer
        variant="glass"
        size="medium"
        style={{ background: 'rgb(16 16 16 / 0.78)', color: '#f2f2f2' }}
        attachments={false}
        busy={busy}
        onSubmit={({ text }) => submit(text)}
        placeholder={[
          'Describe something that happens in the world',
          'A port strike in Germany cuts trade by 60% for 4 weeks',
          'Chip plants in Taiwan shut down for 6 weeks',
          'The Suez Canal closes for a month',
          'Panic buying lifts demand in the US by 30%',
        ]}
        actions={presets.map((p) => ({
          id: p.id,
          label: p.title,
          note: p.blurb,
          onSelect: () => { if (FIXED) { void submit(SENTENCE); return; } setDraft(null); setNote(''); onEvents(p.events()); },
        }))}
      />
      </div>

      <div className="time">
        <button className="round" aria-label={playing ? 'Pause' : 'Play'} onClick={() => { if (!playing && tick >= HORIZON) onTick(0); onPlay(!playing); }}>
          {playing ? <Pause size={13} fill="currentColor" strokeWidth={0} /> : <Play size={13} fill="currentColor" strokeWidth={0} />}
        </button>
        <div className="scrub">
          <div className="track">
            {view !== 'baseline' && events.map((e) => (
              <i key={e.id} className="span" title={e.title} style={{ left: pos(e.startTick), width: `calc(${pos(e.endTickExclusive)} - ${pos(e.startTick)})` }} />
            ))}
            <i className="fill" style={{ width: pos(tick) }} />
            <i className="head" style={{ left: pos(tick) }} />
          </div>
          <input type="range" min={0} max={HORIZON} step={1} value={tick} aria-label="Simulation day"
            onChange={(e) => { onPlay(false); onTick(Number(e.target.value)); }} />
        </div>
        <span className="when"><b>Day {tick}</b> {date}</span>
        {speed !== undefined && onSpeed && <Speed value={speed} onChange={onSpeed} />}
        {events.length > 0 && <Segmented label="Scenario" value={view} options={VIEWS} onChange={onView} />}
      </div>
    </div>
  );
}

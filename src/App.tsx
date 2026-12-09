import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChartLine, Clapperboard, Layers as LayersIcon, ScrollText, Swords } from 'lucide-react';
import { CONFLICTS, CONFLICT_KINDS } from './data/conflicts';
import type { Conflict, ConflictKind } from './data/conflicts';
import { Analytics } from './pages/Analytics';
import { Conflicts } from './ui/Conflicts';
import { createRuns, engine, narrate, world } from './api';
import { NARRATION_PROMPT, engineStory, llmStory } from './story';
import type { Beat, Story } from './story';
import { Cinema } from './ui/Cinema';
import { FragmsTheme } from './fragms/theme';
import type { Globe, Layers, Selection } from './globe/Globe';
import { GlobeView } from './globe/GlobeView';
import { HORIZON } from './sim/engine';
import { buildFlights } from './sim/flights';
import type { RunSet, ScenarioKind, SectorId, SimulationRecord, WorldEvent } from './sim/types';
import { Bar, Segmented } from './ui/Bar';
import { Explorer } from './ui/Explorer';
import { Impact } from './ui/Impact';
import { LayersMenu, Log, Panel } from './ui/Panels';

const Method = lazy(() => import('./pages/Method'));

type Page = 'globe' | 'analytics' | 'method';
const PAGES: { id: Page; label: string }[] = [
  { id: 'globe', label: 'Globe' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'method', label: 'Method' },
];
const readPage = (): Page => { const h = window.location.hash.replace(/^#\/?/, ''); return h === 'analytics' || h === 'method' ? h : 'globe'; };

const DAYS_PER_SECOND = 2.2;
const CINEMA_SPEED = 2.4;
const THEME = {
  accent: '#ffffff',
  glow: ['#ffffff', '#9a9a9a', '#d6d6d6', '#6e6e6e'] as [string, string, string, string],
  font: "'Geist Variable', ui-sans-serif, system-ui, sans-serif",
};

export function App({ initial }: { initial: RunSet }) {
  const flights = useMemo(() => buildFlights(), []);
  // `events` is what the user asked for; `runSet` is what the engine has finished simulating.
  const [events, setEvents] = useState<WorldEvent[]>(initial.events);
  const [runSet, setRunSet] = useState<RunSet>(initial);
  const [sim, setSim] = useState<{ progress: number | null; error: string | null }>({ progress: null, error: null });
  const [view, setView] = useState<ScenarioKind>('adaptive');
  const [tick, setTickState] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [layers, setLayers] = useState<Layers>({ links: true, shipments: true, flights: true, labels: true, conflicts: true });
  const [commodity, setCommodity] = useState<SectorId | null>(null);
  const [open, setOpen] = useState({ impact: false, log: false, layers: false, conflicts: false });
  const [page, setPageState] = useState<Page>(readPage);
  const [kinds, setKinds] = useState<Set<ConflictKind>>(() => new Set(CONFLICT_KINDS.map((k) => k.id)));
  const [conflict, setConflict] = useState<string | null>(null);
  const [seed, setSeed] = useState<{ text: string; n: number } | null>(null);
  const [globe, setGlobe] = useState<Globe | null>(null);
  const clock = useRef(0);
  // Cinematic playback: the director slows time at each story beat and sends the camera there.
  const [cinema, setCinema] = useState(false);
  const [beat, setBeat] = useState<Beat | null>(null);
  const [narration, setNarration] = useState<{ set: RunSet; story: Story } | null>(null);
  const [writing, setWriting] = useState(false);
  const director = useRef({ next: 0, holdUntil: 0, holding: null as Beat | null });
  const shown = runSet.events;
  const quiet = shown.length === 0;
  const run = runSet.runs[quiet ? 'baseline' : view];
  const story = useMemo<Story>(() => {
    if (narration && narration.set === runSet && view === 'adaptive') return narration.story;
    return engineStory(world, runSet, quiet ? 'baseline' : view);
  }, [runSet, view, quiet, narration]);
  const storyRef = useRef(story);
  storyRef.current = story;
  const cinemaRef = useRef(cinema);
  cinemaRef.current = cinema;
  useEffect(() => {
    // A new script (the LLM's narration arriving, or another scenario): resume from the current day.
    storyRef.current = story;
    const at = story.beats.findIndex((b) => b.kind !== 'title' && b.tick > clock.current);
    director.current.next = clock.current < 1 && !director.current.holding ? 0 : at < 0 ? story.beats.length : at;
  }, [story]);

  const setTick = useCallback((raw: number) => {
    const t = Math.max(0, Math.min(HORIZON, raw));
    clock.current = t;
    globe?.setTick(t);
    setTickState(Math.floor(t));
  }, [globe]);

  useEffect(() => { globe?.setRun(run, shown); globe?.setTick(clock.current); }, [globe, run, shown]);
  useEffect(() => { globe?.setLayers(layers); }, [globe, layers]);
  useEffect(() => { globe?.setCommodity(commodity); }, [globe, commodity]);

  useEffect(() => {
    const onHash = () => setPageState(readPage());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const setPage = (p: Page) => { window.location.hash = p === 'globe' ? '/' : `/${p}`; setPageState(p); };
  useEffect(() => { globe?.setPaused(page !== 'globe'); }, [globe, page]);

  const pickConflict = useCallback((c: Conflict | null) => {
    setConflict(c ? c.id : null);
    if (c) { setOpen((o) => ({ ...o, conflicts: true, log: false })); globe?.focus(c.lonLat, 1.15); }
  }, [globe]);
  useEffect(() => {
    globe?.setMarkers(CONFLICTS.map((c) => ({ id: c.id, lonLat: c.lonLat, label: c.name, kind: c.kind, zone: c.radiusKm ? { radiusKm: c.radiusKm, strength: c.kind === 'war' ? 1 : 0.6 } : undefined })), (id) => pickConflict(CONFLICTS.find((c) => c.id === id) ?? null));
  }, [globe, pickConflict]);
  useEffect(() => {
    globe?.setMarkerState(new Set(CONFLICTS.filter((c) => kinds.has(c.kind)).map((c) => c.id)), conflict);
  }, [globe, kinds, conflict]);

  useEffect(() => {
    if (!playing || !globe || page !== 'globe') return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.max(0, Math.min(0.1, (now - last) / 1000)); // rAF time can precede performance.now()
      last = now;
      let rate = DAYS_PER_SECOND;
      if (cinemaRef.current) {
        const d = director.current;
        const beats = storyRef.current.beats;
        if (now < d.holdUntil) rate *= d.holding?.kind === 'title' ? 0 : 0.1;
        else {
          rate *= CINEMA_SPEED; // between turning points the days run fast
          if (d.holding) {
            // Caption read: pull the camera back out and let time run again.
            if (d.holding.lonLat) globe.focus(d.holding.lonLat, 1.7);
            d.holding = null;
            setBeat(null);
          }
          const b = beats[d.next];
          if (b && b.kind !== 'outro' && clock.current >= b.tick) {
            d.next++;
            d.holding = b;
            d.holdUntil = now + 1900 + b.text.length * 32;
            setBeat(b);
            if (b.lonLat) globe.focus(b.lonLat, b.kind === 'title' ? 1.5 : 0.75);
          }
        }
      }
      let next = clock.current + dt * rate;
      // With nothing happening the world just keeps turning; a scenario plays once and stops.
      if (next >= HORIZON) next = quiet ? 0 : HORIZON;
      clock.current = next;
      globe.setTick(next);
      setTickState((prev) => (Math.floor(next) !== prev ? Math.floor(next) : prev));
      if (next >= HORIZON) {
        if (cinemaRef.current) { setBeat(storyRef.current.beats.find((b) => b.kind === 'outro') ?? null); globe.resetView(); }
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, globe, quiet, page]);

  const select = useCallback((s: Selection | null, fly = true) => {
    setSelection(s);
    globe?.select(s ? s.key : null, fly);
  }, [globe]);

  const changeEvents = (next: WorldEvent[]) => setEvents(next);

  const exitCinema = () => { globe?.setDrift(false); setCinema(false); setBeat(null); director.current.holding = null; director.current.holdUntil = 0; };
  const startCinema = () => {
    select(null, false);
    setOpen({ impact: false, log: false, layers: false, conflicts: false });
    // A short beat of black-bar silence first, so the new run's script is in place before the title.
    director.current = { next: 0, holdUntil: performance.now() + 300, holding: null };
    globe?.setDrift(true);
    setBeat(null);
    setTick(0);
    setCinema(true);
    setPlaying(true);
  };

  useEffect(() => {
    if (events === runSet.events) return;
    let stale = false;
    setSim({ progress: 0, error: null });
    createRuns(events, (p) => { if (!stale) setSim({ progress: p, error: null }); })
      .then((next) => {
        if (stale) return;
        setRunSet(next);
        setSim({ progress: null, error: null });
        if (next.events.length) startCinema(); else { exitCinema(); setTick(0); setPlaying(true); }
        // One LLM call per simulation writes the captions; the engine log narrates until it arrives.
        const runId = next.runIds?.adaptive;
        if (next.events.length && runId && engine.llm) {
          setWriting(true);
          void narrate(runId, NARRATION_PROMPT).then((n) => {
            if (stale) return;
            setWriting(false);
            const written = n && llmStory(world, next, 'adaptive', n.findings, n.model);
            if (written) setNarration({ set: next, story: written });
          });
        }
      })
      .catch((err: unknown) => {
        if (stale) return;
        setSim({ progress: null, error: err instanceof Error ? err.message : String(err) });
        setEvents(runSet.events); // keep showing the last finished simulation
      });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events]);

  const jump = (rec: SimulationRecord) => {
    setPlaying(false);
    setTick(rec.tick);
    const s = rec.countryIds[0] ? globe?.selectionFor(rec.countryIds[0]) : null;
    if (s) select(s);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || page !== 'globe') return;
      if (e.code === 'Space') { e.preventDefault(); if (!playing && clock.current >= HORIZON) setTick(0); setPlaying((p) => !p); }
      if (e.code === 'ArrowRight') { setPlaying(false); setTick(Math.floor(clock.current) + 1); }
      if (e.code === 'ArrowLeft') { setPlaying(false); setTick(Math.floor(clock.current) - 1); }
      if (e.code === 'Escape' && cinemaRef.current) { exitCinema(); return; }
      if (e.code === 'Escape') { select(null); setOpen({ impact: false, log: false, layers: false, conflicts: false }); setConflict(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playing, setTick, select, page]);

  // Log and Conflicts share the left side, so opening one closes the other.
  const toggle = (k: keyof typeof open) => setOpen((o) => ({ ...o, ...(k === 'log' && !o.log ? { conflicts: false } : {}), ...(k === 'conflicts' && !o.conflicts ? { log: false } : {}), [k]: !o[k] }));
  const onGlobe = page === 'globe';

  return (
    <FragmsTheme theme={THEME}>
      <div className={`app${cinema && onGlobe ? ' cinema' : ''}`}>
        <GlobeView world={world} flights={flights} onReady={setGlobe} onSelect={select} />

        <header className="top">
          <div className="top-left">
            <button className="brand" onClick={() => { if (!onGlobe) { setPage('globe'); return; } select(null); globe?.resetView(); }} title={onGlobe ? 'Reset the view' : 'Back to the globe'}>Meridian</button>
            <Segmented label="Page" value={page} options={PAGES} onChange={setPage} />
            {engine.source === 'mock' && <span className="engine-tag mock" title={engine.reason}>{engine.label}</span>}
          </div>
          {onGlobe && (
            <nav className="toggles glass" aria-label="Panels">
              {!quiet && <button aria-pressed={cinema} onClick={startCinema} title="Replay this simulation as a narrated walkthrough"><Clapperboard size={15} strokeWidth={1.75} />Guided</button>}
              <button aria-pressed={open.conflicts} onClick={() => toggle('conflicts')}><Swords size={15} strokeWidth={1.75} />Conflicts</button>
              <button aria-pressed={open.impact} onClick={() => toggle('impact')}><ChartLine size={15} strokeWidth={1.75} />Impact</button>
              <button aria-pressed={open.log} onClick={() => toggle('log')}><ScrollText size={15} strokeWidth={1.75} />Log</button>
              <button aria-pressed={open.layers} onClick={() => toggle('layers')}><LayersIcon size={15} strokeWidth={1.75} />Layers</button>
            </nav>
          )}
          {onGlobe && <LayersMenu open={open.layers} layers={layers} commodity={commodity} onLayers={setLayers} onCommodity={setCommodity} />}
        </header>

        {onGlobe && (
          <>
            <Panel open={open.log} side="left" title="Log" onClose={() => toggle('log')}>
              <Log run={run} tick={tick} onJump={jump} />
            </Panel>
            <Panel open={open.conflicts && layers.conflicts} side="left" title="Current conflicts" onClose={() => { toggle('conflicts'); setConflict(null); }}>
              <Conflicts kinds={kinds} active={conflict} onKinds={setKinds} onPick={pickConflict} onSimulate={(text) => setSeed((s) => ({ text, n: (s?.n ?? 0) + 1 }))} />
            </Panel>

            <Panel open={!!selection} side="right" title={selection?.name ?? ''} onClose={() => select(null)}>
              <Explorer world={world} run={run} tick={tick} selection={selection} onJump={jump} />
            </Panel>
            <Panel open={open.impact && !selection} side="right" title="Impact" onClose={() => toggle('impact')}>
              <Impact runSet={runSet} view={quiet ? 'baseline' : view} tick={tick} events={shown} />
            </Panel>
          </>
        )}

        <Cinema on={cinema && onGlobe} beat={beat} story={story} writing={writing} world={world} run={run} base={runSet.runs.baseline} events={shown} tick={tick} globe={globe} onExit={exitCinema} />

        <div hidden={!onGlobe}>
          <Bar events={events} view={view} tick={tick} playing={playing} seed={seed}
            status={sim.error ?? (sim.progress !== null ? `Simulating in the engine… ${Math.round(sim.progress * 100)}%` : null)}
            onEvents={changeEvents} onView={setView} onTick={setTick} onPlay={setPlaying} />
        </div>

        {page === 'analytics' && <Analytics world={world} runSet={runSet} events={shown} view={view} tick={tick} onView={setView}
          onCountry={(id) => { setPage('globe'); const s = globe?.selectionFor(id); if (s) select(s); }} />}
        {page === 'method' && <Suspense fallback={<main className="page" />}><Method world={world} /></Suspense>}
      </div>
    </FragmsTheme>
  );
}

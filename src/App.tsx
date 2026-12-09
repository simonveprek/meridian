import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChartLine, Clapperboard, Layers as LayersIcon, ScrollText, Swords } from 'lucide-react';
import { CONFLICTS, CONFLICT_KINDS } from './data/conflicts';
import type { Conflict, ConflictKind } from './data/conflicts';
import { Analytics } from './pages/Analytics';
import { Conflicts } from './ui/Conflicts';
import { createRuns, engine, narrate, world } from './api';
import { deliveryEstimate } from './estimate';
import { chokepointOf, mentionsIn, wordsOf } from './scene';
import { epicentre } from './story';
import type { Spot, Theatre } from './globe/war';
import { PRESENTING, RECORDING, SPEEDS } from './presentation';
import { NARRATION_PROMPT, engineStory, llmStory, sceneBeats, withScene } from './story';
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

// An event reads as a war when its wording says so. Labour strikes and trade wars are not wars.
const WAR = /\b(war|invasion|invad(es?|ed|ing)|blockad(e|es|ed|ing)|armed conflict|military|naval|missiles?|air ?strikes?|bomb(s|ing|ed)?|attack(s|ed|ing)?|fighting|troops|army|navy|shelling)\b/i;
const ATTACKS = /^\S+(\s+\S+)?\s+(attack(s|ed|ing)?|invad(es?|ed|ing)|blockad(es?|ed|ing)|blocks?|closes?|shuts?|mines?|seizes?|strikes?|bombs?|shells?|declares? war|launch(es)?)\b/;
const ATTACKED = /\b(attack(s|ed|ing)?|invad(es?|ed|ing)|blockades?|bombs?|shells?|strikes?|attack on|invasion of|blockade of|war (on|with|against)|against)\s+(the\s+)?$/;
const DEFENDS = /^\S+(\s+\S+)?\s+(defends?|helps?|supports?|joins?|intervenes?|backs?|sends?)\b/;
const NOT_WAR = /\b(trade war|price war|tariff war)\b/i;
/** Who is drawn defending a country when the scenario names no ally. A visual assumption, not a modelled one. */
const ASSUMED_ALLY: Record<string, string[]> = { TWN: ['USA'], JPN: ['USA'], KOR: ['USA'], DEU: ['USA'], FRA: ['USA'], NLD: ['USA'], CZE: ['USA'] };
const CINEMA_SPEED = 2.4;
const SHOW_SPEED = PRESENTING || RECORDING;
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
  // The opening screen: a still globe and the title, until the visitor clicks in.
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
  // `hold` is how long the current caption still stays up, in milliseconds of playback time.
  const director = useRef({ next: 0, hold: 0, holding: null as Beat | null, country: null as string | null });
  // Presentation mode can run the whole playback 5, 10 or 20 times faster.
  const [speed, setSpeed] = useState(1);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const shown = runSet.events;
  const quiet = shown.length === 0;
  const run = runSet.runs[quiet ? 'baseline' : view];
  const plain = useMemo<Story>(() => {
    if (narration && narration.set === runSet && view === 'adaptive') return narration.story;
    return engineStory(world, runSet, quiet ? 'baseline' : view);
  }, [runSet, view, quiet, narration]);
  const cinemaRef = useRef(cinema);
  cinemaRef.current = cinema;

  const setTick = useCallback((raw: number) => {
    const t = Math.max(0, Math.min(HORIZON, raw));
    clock.current = t;
    globe?.setTick(t);
    setTickState(Math.floor(t));
  }, [globe]);

  useEffect(() => { globe?.setRun(run, shown); globe?.setTick(clock.current); }, [globe, run, shown]);
  // Warships, jets and missiles appear only for a war the user is simulating.
  const theatres = useMemo<Theatre[]>(() => {
    if (view === 'baseline') return [];
    return runSet.events.flatMap((ev) => {
      const words = wordsOf(ev);
      const low = words.toLowerCase();
      const named = mentionsIn(world, low);
      // Who attacks whom is read from the verb: "X attacks Y", "Y is invaded by X", "an attack on Y".
      const next = (x: { at: number }) => low.slice(x.at, x.at + 48), prev = (x: { at: number }) => low.slice(0, x.at);
      const attacker = (named.find((x) => ATTACKS.test(next(x))) ?? named.find((x) => /\bby\s+(the\s+)?$/.test(prev(x))))?.c;
      const strait = chokepointOf(ev);
      // A war by its wording, or a strait that somebody is closing.
      if (NOT_WAR.test(words) || !(WAR.test(words) || (strait && attacker))) return [];
      const hit = strait ? undefined : named.find((x) => x.c.id !== attacker?.id && ATTACKED.test(prev(x)))?.c ?? world.countryById.get(epicentre(world, [ev]) ?? '');
      const side = (c: { id: string; name: string; coordinates: [number, number] }) => ({ id: c.id, name: c.name, at: c.coordinates });
      const target = strait ? { name: strait.name, at: strait.at } : hit ? side(hit) : null;
      if (!target) return [];
      // Anyone else the scenario names fights for the target; failing that, its usual security partner is assumed.
      const others = named.filter((x) => x.c.id !== attacker?.id && x.c.id !== hit?.id && (DEFENDS.test(next(x)) || /\b(backed by|supported by|helped by|help from|alongside|allied with)\s+(the\s+)?$/.test(prev(x)))).map((x) => x.c);
      const assumed = !others.length && attacker && hit ? (ASSUMED_ALLY[hit.id] ?? []).filter((id) => id !== attacker.id).flatMap((id) => world.countryById.get(id) ?? []) : [];
      return [{ id: ev.id, label: ev.title, target, attacker: attacker ? side(attacker) : undefined, allies: [...others, ...assumed].slice(0, 2).map(side), assumedAllies: assumed.length > 0, from: ev.startTick, to: ev.endTickExclusive }];
    });
  }, [runSet.events, view]);
  const [spots, setSpots] = useState<Spot[]>([]);
  useEffect(() => { setSpots(globe?.setTheatres(theatres) ?? []); }, [globe, theatres]);

  const estimate = useMemo(() => (runSet.events.length ? deliveryEstimate(world, runSet, runSet.events) : null), [runSet]);
  // The story the camera follows: the narration, plus stops on the forces, the response and the viewer's order.
  const story = useMemo<Story>(() => {
    if (quiet || view === 'baseline') return plain;
    const scene = sceneBeats(world, theatres, spots, runSet.events, estimate, run.horizon);
    return withScene(plain, scene.beats, scene.ending, scene.opening);
  }, [plain, theatres, spots, estimate, quiet, view, runSet, run]);
  const storyRef = useRef(story);
  storyRef.current = story;
  useEffect(() => {
    // A new script (the LLM's narration arriving, or another scenario): resume from the current day.
    storyRef.current = story;
    const at = story.beats.findIndex((b) => b.kind !== 'title' && b.tick > clock.current);
    director.current.next = clock.current < 1 && !director.current.holding ? 0 : at < 0 ? story.beats.length : at;
  }, [story]);
  // The proposed route can be taken up: the order then ships on it. One order does not move the world economy, so the run is not re-simulated.
  const [applied, setApplied] = useState(false);
  useEffect(() => setApplied(false), [runSet]);
  const proposal = estimate?.proposal ?? null;
  useEffect(() => { globe?.setRoute(view !== 'baseline' ? proposal?.edgeIdx ?? null : null, applied); }, [globe, proposal, view, applied]);
  const estimateText = estimate && applied && proposal?.source
    ? `Route applied: your ${estimate.item} now comes from ${proposal.source}, about ${proposal.days} days against ${estimate.days} on the disrupted lane.`
    : estimate
    ? `Your ${estimate.item} from ${estimate.from} to ${estimate.to}${estimate.assumedTo ? ' (assumed)' : ''}: about ${estimate.days} days, normally ${estimate.normalDays}.${estimate.proposal ? ` Proposed: ${estimate.proposal.text}` : ''} A rough estimate.`
    : null;

  useEffect(() => { globe?.setLayers(cinema ? { ...layers, links: true, shipments: true, labels: true } : layers); }, [globe, layers, cinema]);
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
      const fast = speedRef.current;
      let rate = DAYS_PER_SECOND * fast;
      if (cinemaRef.current) {
        const d = director.current;
        const beats = storyRef.current.beats;
        if (d.hold > 0) { d.hold -= dt * 1000 * fast; rate *= d.holding?.kind === 'title' ? 0 : 0.1; }
        else {
          rate *= CINEMA_SPEED; // between turning points the days run fast
          if (d.holding) {
            // Caption read: pull the camera back out and let time run again.
            // Unless the next stop is the same country: then the camera simply stays.
            const coming = beats[d.next];
            const stay = d.holding.kind === 'beat' && coming?.kind === 'beat' && !!coming.countryId && coming.countryId === d.holding.countryId;
            if (!stay) {
              if (d.holding.lonLat) globe.focus(d.holding.lonLat, 1.7);
              globe.spotlight(null);
              d.country = null;
            }
            d.holding = null;
            setBeat(null);
          }
          const b = beats[d.next];
          if (b && b.kind !== 'outro' && clock.current >= b.tick) {
            d.next++;
            d.holding = b;
            d.hold = 1900 + b.text.length * 32;
            setBeat(b);
            // The stop's country comes forward: outline, labelled sites, and the lanes that feed and leave it.
            const lit = b.kind === 'beat' ? globe.spotlight(b.countryId ?? null) : 1.5;
          // A stop with no country is a strait: go in close.
          const alt = b.kind === 'beat' && !b.countryId ? 0.36 : lit;
            const same = b.kind === 'beat' && !!b.countryId && b.countryId === d.country;
            // Already here: glide to the new spot at the height the camera has, never out and back in.
            if (b.lonLat) globe.focus(b.lonLat, same ? Math.min(alt, globe.altitude()) : alt);
            d.country = b.kind === 'beat' ? b.countryId ?? null : null;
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
        if (cinemaRef.current) { setBeat(storyRef.current.beats.find((b) => b.kind === 'outro') ?? null); globe.spotlight(null); globe.resetView(); }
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

  const exitCinema = () => { globe?.setDrift(false); if (cinemaRef.current) globe?.spotlight(null); setCinema(false); setBeat(null); director.current.holding = null; director.current.hold = 0; };
  const startCinema = () => {
    select(null, false);
    setOpen({ impact: false, log: false, layers: false, conflicts: false });
    // A short beat of black-bar silence first, so the new run's script is in place before the title.
    director.current = { next: 0, hold: 300, holding: null, country: null };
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
          // Tell the narrator about the viewer's own order, so the story can say what happens to it.
          const order = deliveryEstimate(world, next, next.events);
          const about = order ? ` The viewer placed an order: a ${order.item} from ${order.from} to ${order.to}. A rough estimate from this run puts it at about ${order.days} days door to door against ${order.normalDays} normally. One finding must say plainly what the events mean for that order.` : '';
          void narrate(runId, NARRATION_PROMPT + about).then((n) => {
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
      if (SHOW_SPEED && /^Digit[1-4]$/.test(e.code)) { setSpeed(SPEEDS[Number(e.code.slice(5)) - 1]); return; }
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
            {engine.recorded && <span className="engine-tag" title="Every answer is replayed from a recorded session of the real engine. No backend or model is called.">Presentation mode · recorded run</span>}
            {RECORDING && <span className="engine-tag mock">Recording</span>}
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

        <Cinema on={cinema && onGlobe} beat={beat} story={story} writing={writing} world={world} run={run} base={runSet.runs.baseline} events={shown} tick={tick} globe={globe} estimate={estimate} onExit={exitCinema} speed={SHOW_SPEED ? speed : undefined} onSpeed={setSpeed} />

        <div hidden={!onGlobe}>
          <Bar events={events} view={view} tick={tick} playing={playing} seed={seed} speed={SHOW_SPEED ? speed : undefined} onSpeed={setSpeed}
            status={sim.error ?? (sim.progress !== null ? `Simulating in the engine… ${Math.round(sim.progress * 100)}%` : estimateText)}
            action={proposal?.edgeIdx != null && sim.progress === null && !sim.error ? { label: applied ? 'Undo' : 'Use this route', onClick: () => setApplied((a) => !a) } : null}
            onEvents={changeEvents} onView={setView} onTick={setTick} onPlay={setPlaying} />
        </div>

        {page === 'analytics' && <Analytics world={world} runSet={runSet} events={shown} view={view} tick={tick} onView={setView}
          onCountry={(id) => { setPage('globe'); const s = globe?.selectionFor(id); if (s) select(s); }} />}
        {page === 'method' && <Suspense fallback={<main className="page" />}><Method world={world} /></Suspense>}
      </div>
    </FragmsTheme>
  );
}

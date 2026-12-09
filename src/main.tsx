import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { App } from './App';
import { connect, createRuns, engine } from './api';
import type { RunSet } from './sim/types';

const STEPS = ['Connecting to the simulation engine', 'Loading the world', 'Running 90 days without a shock'];

/** The preloader: a turning wireframe globe (its meridians), the wordmark and what is loading. */
function Boot({ step, leaving, error }: { step: number; leaving?: boolean; error?: string }) {
  return (
    <div className={`boot${leaving ? ' leaving' : ''}`} role="status" aria-live="polite">
      <svg className="boot-globe" viewBox="-50 -50 100 100" aria-hidden="true">
        <circle r="44" className="rim" />
        {[0, 1, 2, 3].map((i) => <circle key={i} r="44" className="meridian" style={{ animationDelay: `${-i * 0.45}s` }} />)}
        <path className="parallel" d="M-41 -16H41 M-41 16H41 M-44 0H44" />
        <circle r="2.2" className="spark" />
      </svg>
      <h1>{'Meridian'.split('').map((c, i) => <span key={i} style={{ animationDelay: `${0.15 + i * 0.045}s` }}>{c}</span>)}</h1>
      {error
        ? <p className="boot-error">Could not start: {error}</p>
        : <p key={step}>{STEPS[Math.min(step, STEPS.length - 1)]}</p>}
      {!error && <i className="boot-bar"><i style={{ transform: `scaleX(${leaving ? 1 : (step + 0.6) / STEPS.length})` }} /></i>}
    </div>
  );
}

// The world comes from the backend, so nothing renders until it has answered (or timed out to the mock).
const root = createRoot(document.getElementById('root')!);
const shownAt = performance.now();
root.render(<Boot step={0} />);

const start = async (): Promise<RunSet> => {
  await connect();
  root.render(<Boot step={engine.source === 'backend' ? 2 : 1} />);
  const initial = await createRuns([]);
  // Long enough for the mark to resolve; the engine usually answers sooner.
  await new Promise((r) => setTimeout(r, Math.max(0, 1100 - (performance.now() - shownAt))));
  return initial;
};

start()
  .then((initial) => {
    root.render(<><App initial={initial} /><Boot step={STEPS.length} leaving /></>);
    window.setTimeout(() => root.render(<App initial={initial} />), 800);
  })
  .catch((err: unknown) => root.render(<Boot step={0} error={err instanceof Error ? err.message : String(err)} />));

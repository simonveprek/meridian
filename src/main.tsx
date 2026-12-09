import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { App } from './App';
import { connect, createRuns } from './api';

// The world comes from the backend, so nothing renders until it has answered (or timed out to the mock).
const root = createRoot(document.getElementById('root')!);
root.render(<p className="boot">Connecting to the simulation engine…</p>);
connect()
  .then(() => createRuns([]))
  .then((initial) => root.render(<App initial={initial} />))
  .catch((err: unknown) => root.render(<p className="boot">Could not start: {err instanceof Error ? err.message : String(err)}</p>));

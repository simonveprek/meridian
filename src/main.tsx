import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { App } from './App';
import { connect, createRuns } from './api';

// The world comes from the backend (or the mock once it times out); the app starts as soon as it is there.
const root = createRoot(document.getElementById('root')!);
connect()
  .then(() => createRuns([]))
  .then((initial) => root.render(<App initial={initial} />))
  .catch((err: unknown) => root.render(<p className="fatal">Could not start: {err instanceof Error ? err.message : String(err)}</p>));

import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { App } from './App';
import { connect, createRuns } from './api';
import { Opening } from './ui/Opening';

// The world comes from the backend, so the title waits on black until it has answered (or timed
// out to the mock). The app then puts the same title over the globe, so the hand-over is seamless.
const root = createRoot(document.getElementById('root')!);
root.render(<Opening loading />);
connect()
  .then(() => createRuns([]))
  .then((initial) => root.render(<App initial={initial} />))
  .catch((err: unknown) => root.render(<Opening error={err instanceof Error ? err.message : String(err)} />));

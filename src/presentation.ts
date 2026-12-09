// Presentation mode. With VITE_PRESENTATION=1 the app needs no backend and no language model:
// every answer the backend gave during one recorded session is replayed from a file, and whatever
// is typed is read as the one sentence that session was recorded with. The numbers on screen are
// still the real engine's; they were simply computed earlier.
//
//   VITE_PRESENTATION=record   run against the live backend and save its answers (dev server only)
//   VITE_PRESENTATION=1        replay them
//
// `?present=1` in the address turns replay on for one visit, `?present=0` turns it off.

const flag = (import.meta.env.VITE_PRESENTATION as string | undefined) ?? '';
const query = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('present');

export const RECORDING = flag === 'record';
export const PRESENTING = !RECORDING && (query === '1' || (query !== '0' && flag === '1'));
/** What every typed event is read as while presenting or recording. */
export const SENTENCE = 'I want to order a gift for my girlfriend from China, but China attacked Taiwan';
/** How much faster than normal the playback can run. */
export const SPEEDS = [1, 5, 10, 20] as const;

interface Tape { sentence: string; recordedAt: string; calls: Record<string, unknown[]> }

// Three full replays are some 50 MB of JSON, so the file is kept gzipped and unpacked here.
const FILE = `${import.meta.env.BASE_URL}presentation.json.gz`;
const key = (path: string, body: unknown) => `${body === undefined ? 'GET' : 'POST'} ${path}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`;
const route = (k: string) => k.split(' ').slice(0, 2).join(' ');

let tape: Tape | null = null;
const fresh: Tape = { sentence: SENTENCE, recordedAt: '', calls: {} };
let saving = 0;

/** Load the recording before the app makes its first call. Resolves to false when there is none. */
export async function loadTape(): Promise<boolean> {
  if (!PRESENTING) return false;
  try {
    const res = await fetch(FILE);
    if (!res.ok) return false;
    const bytes = await res.arrayBuffer();
    const head = new Uint8Array(bytes, 0, 2);
    // A server may already have unpacked it on the way (Content-Encoding: gzip).
    const packed = head[0] === 0x1f && head[1] === 0x8b;
    const body = packed ? new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))) : new Response(bytes);
    tape = await body.json() as Tape;
    return true;
  } catch {
    return false;
  }
}

export const hasTape = () => tape !== null;

/**
 * The recorded answer to a call. The backend is polled while it works; on replay only the last
 * answer to each question is given, so nothing waits. A call whose body differs slightly from the
 * recording (a reworded prompt, say) gets the answer recorded for the same address.
 */
export function replayCall<T>(path: string, body: unknown): T {
  if (!tape) throw new Error('No recording is loaded.');
  const k = key(path, body);
  const hit = tape.calls[k] ?? Object.entries(tape.calls).find(([other]) => route(other) === route(k))?.[1];
  if (!hit?.length) throw new Error(`The recording has no answer for ${route(k)}. Record it again with VITE_PRESENTATION=record.`);
  return structuredClone(hit[hit.length - 1]) as T;
}

/** Keep an answer, and write the whole recording to disk once the app has gone quiet. */
export function recordCall(path: string, body: unknown, answer: unknown) {
  const k = key(path, body);
  // Polled addresses answer many times; only the last answer is ever replayed.
  fresh.calls[k] = [answer];
  window.clearTimeout(saving);
  saving = window.setTimeout(() => {
    fresh.recordedAt = new Date().toISOString();
    void fetch('/__presentation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fresh) })
      .then((r) => console.info(r.ok ? `[presentation] saved ${Object.keys(fresh.calls).length} answers` : `[presentation] could not save: ${r.status}`));
  }, 1200);
}

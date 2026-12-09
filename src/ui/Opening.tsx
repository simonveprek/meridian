// The opening screen. While the world loads it sits on black; once the globe is there it sits
// over it, still, until a click spins the globe up and hands over to the app.
export function Opening({ loading, leaving, error, onEnter }: { loading?: boolean; leaving?: boolean; error?: string; onEnter?: () => void }) {
  const idle = !loading && !leaving && !error;
  return (
    <button
      className={`opening${loading || error ? ' solid' : ' settled'}${leaving ? ' leaving' : ''}`}
      onClick={onEnter} disabled={!idle} autoFocus={idle} aria-label={idle ? 'Meridian. Click to explore the simulation' : 'Meridian'}
    >
      <h1>{'Meridian'.split('').map((c, i) => <span key={i} style={{ animationDelay: `${0.1 + i * 0.05}s` }}>{c}</span>)}</h1>
      <p className="opening-sub">Global supply chain simulator</p>
      {error
        ? <p className="opening-cue error">Could not start: {error}</p>
        : <p className="opening-cue" key={loading ? 'l' : 'c'}>{loading ? 'Loading the world…' : 'Click to explore the simulation'}</p>}
    </button>
  );
}

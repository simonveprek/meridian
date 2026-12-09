import { useEffect, useRef } from 'react';
import type { Flight } from '../sim/flights';
import type { World } from '../sim/types';
import { Globe } from './Globe';
import type { Selection } from './Globe';

interface Props {
  world: World;
  flights: Flight[];
  onReady: (g: Globe | null) => void;
  onSelect: (s: Selection | null) => void;
}

export function GlobeView({ world, flights, onReady, onSelect }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const select = useRef(onSelect);
  select.current = onSelect;

  useEffect(() => {
    const g = new Globe(host.current!, world, flights, (s) => select.current(s));
    g.setViewShift(0, -44);
    onReady(g);
    return () => { onReady(null); g.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [world, flights]);

  return <div className="globe" ref={host} />;
}

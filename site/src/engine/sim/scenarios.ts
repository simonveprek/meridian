// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
import { CHOKEPOINTS } from './sealanes';
import type { Id, World, WorldEvent } from './types';
import { world as mockWorld } from './world';

export const START_DATE = new Date(Date.UTC(2026, 9, 1)); // day 0 = 1 Oct, so day 85 is 25 Dec

export function tickDate(tick: number): Date {
  return new Date(START_DATE.getTime() + tick * 86400000);
}

/** Our chokepoint keys → the backend's chokepoint ids, used when lanes carry the backend's routing. */
const BACKEND_CHOKEPOINTS: Record<string, string[]> = {
  suez: ['suez', 'bab_el_mandeb'], panama: ['panama'], malacca: ['malacca'], hormuz: ['hormuz'],
};

export function chokepointEdgeIds(world: World, key: string): Id[] {
  const cp = CHOKEPOINTS[key];
  if (!cp) return [];
  const real = BACKEND_CHOKEPOINTS[key];
  return world.edges
    .filter((e) => (e.chokepoints && real ? e.chokepoints.some((c) => real.includes(c)) : e.via.some((w) => cp.wps.includes(w))))
    .map((e) => e.id);
}

export interface Preset { id: Id; title: string; blurb: string; events: (world?: World) => WorldEvent[] }

export const PRESETS: Preset[] = [
  {
    id: 'electronics',
    title: 'Electronics outage',
    blurb: 'A hypothetical epidemic idles chip and component plants in Taiwan and southern China for five weeks.',
    events: () => [{
      id: 'ev-electronics',
      title: 'Epidemic idles East Asian electronics',
      startTick: 5,
      endTickExclusive: 40,
      effects: [
        { targetType: 'sector', targetIds: ['TWN:electronics'], metric: 'production_capacity', multiplier: 0.3, label: 'Hsinchu electronics' },
        { targetType: 'sector', targetIds: ['CHN:electronics'], metric: 'production_capacity', multiplier: 0.6, label: 'Shenzhen electronics' },
      ],
      provenance: 'hypothetical',
      assumptions: ['Capacity cuts of 70 % and 40 % are scenario settings, not forecasts.', 'Plants return to full capacity on day 40 with no ramp-up.'],
    }],
  },
  {
    id: 'redsea',
    title: 'Red Sea closure',
    blurb: 'Carriers avoid Suez for six weeks. Lanes through the canal lose capacity and take longer.',
    events: (world = mockWorld) => [{
      id: 'ev-redsea',
      title: 'Red Sea closed to commercial shipping',
      startTick: 8,
      endTickExclusive: 50,
      effects: [
        { targetType: 'trade_edge', targetIds: chokepointEdgeIds(world, 'suez'), metric: 'trade_capacity', multiplier: 0.45, label: 'lanes via Suez' },
        { targetType: 'trade_edge', targetIds: chokepointEdgeIds(world, 'suez'), metric: 'lead_time', multiplier: 1.5, label: 'lanes via Suez' },
      ],
      provenance: 'hypothetical',
      assumptions: ['Rerouting around the Cape is modelled as +50 % transit time on the same lane.', 'Capacity on affected lanes drops to 45 %.'],
    }],
  },
  {
    id: 'energy',
    title: 'Gulf energy shock',
    blurb: 'Output at the largest energy exporter in the model is cut by 60 % for a month and a half.',
    events: () => [{
      id: 'ev-energy',
      title: 'Gulf energy output cut',
      startTick: 5,
      endTickExclusive: 50,
      effects: [{ targetType: 'sector', targetIds: ['SAU:energy'], metric: 'production_capacity', multiplier: 0.4, label: 'Dhahran energy' }],
      provenance: 'hypothetical',
      assumptions: ['A 60 % cut is a scenario setting, not a forecast.'],
    }],
  },
];

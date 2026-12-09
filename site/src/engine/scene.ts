// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
// Reading a scenario's wording for what the globe should show: which strait it is about,
// and which countries it names, including ones the economic model does not simulate.
import type { LonLat, World, WorldEvent } from './sim/types';

export interface Named { id: string; name: string; coordinates: LonLat }

/** Straits and canals: where they are, and how a sentence refers to them. Ids match the backend's chokepoints. */
export const CHOKEPOINTS: Record<string, { name: string; at: LonLat; aliases: string[] }> = {
  hormuz: { name: 'Strait of Hormuz', at: [56.4, 26.5], aliases: ['hormuz'] },
  suez: { name: 'Suez Canal', at: [32.4, 30.4], aliases: ['suez'] },
  bab_el_mandeb: { name: 'Bab el-Mandeb', at: [43.3, 12.6], aliases: ['bab el', 'bab-el', 'red sea'] },
  malacca: { name: 'Strait of Malacca', at: [101, 2.5], aliases: ['malacca'] },
  panama: { name: 'Panama Canal', at: [-79.7, 9.1], aliases: ['panama'] },
  bosporus: { name: 'Bosporus', at: [29, 41.1], aliases: ['bosporus', 'bosphorus'] },
  gibraltar: { name: 'Strait of Gibraltar', at: [-5.6, 35.95], aliases: ['gibraltar'] },
};

const ALIASES: Record<string, string[]> = {
  CHN: ['china', 'chinese', 'čín'], TWN: ['taiwan'], USA: ['usa', 'united states', 'america', 'the us'], DEU: ['germany', 'german', 'německ'],
  CZE: ['czech', 'česk', 'cesk', 'prague'], JPN: ['japan'], KOR: ['korea'], IND: ['india'], FRA: ['france', 'french'], NLD: ['netherlands', 'dutch', 'holland'],
  BRA: ['brazil'], RUS: ['russia'], SAU: ['saudi'],
};

/**
 * Countries a scenario may name that the model does not simulate. They can be drawn on the globe
 * (their id is the map's own name for them) but have no economy in the engine.
 */
const OUTSIDE: (Named & { aliases: string[] })[] = [
  { id: 'Iran', name: 'Iran', coordinates: [53.7, 32.4], aliases: ['iran'] },
  { id: 'Yemen', name: 'Yemen', coordinates: [45, 15.5], aliases: ['yemen', 'houthi'] },
  { id: 'Israel', name: 'Israel', coordinates: [34.9, 31.5], aliases: ['israel'] },
  { id: 'Egypt', name: 'Egypt', coordinates: [30.8, 26.8], aliases: ['egypt'] },
  { id: 'Turkey', name: 'Turkey', coordinates: [35.2, 39], aliases: ['turkey', 'türkiye'] },
  { id: 'Ukraine', name: 'Ukraine', coordinates: [31.2, 48.4], aliases: ['ukrain'] },
  { id: 'North Korea', name: 'North Korea', coordinates: [127, 40], aliases: ['north korea'] },
  { id: 'Pakistan', name: 'Pakistan', coordinates: [69.3, 30.4], aliases: ['pakistan'] },
];

/** Model countries a lower-cased text names, in the order they first appear. */
export function countriesIn(world: World, low: string) {
  return world.countries
    .map((c) => ({ c, at: Math.min(...[c.name.toLowerCase(), ...(ALIASES[c.id] ?? [])].map((a) => { const i = low.indexOf(a); return i < 0 ? Infinity : i; })) }))
    .filter((x) => x.at < Infinity).sort((x, y) => x.at - y.at);
}

/** Every place a lower-cased text names a country, in order, including countries outside the model. A country named twice appears twice. */
export function mentionsIn(world: World, low: string) {
  const out: { c: Named; at: number }[] = [];
  const all: (Named & { aliases: string[] })[] = [...world.countries.map((c) => ({ id: c.id, name: c.name, coordinates: c.coordinates, aliases: [c.name.toLowerCase(), ...(ALIASES[c.id] ?? [])] })), ...OUTSIDE];
  for (const c of all) for (const a of c.aliases) {
    for (let i = low.indexOf(a); i >= 0; i = low.indexOf(a, i + 1)) {
      // "north korea" is not also a mention of South Korea.
      if (c.id === 'KOR' && low.slice(Math.max(0, i - 6), i) === 'north ') continue;
      if (!out.some((m) => m.c.id === c.id && Math.abs(m.at - i) < 3)) out.push({ c, at: i });
    }
  }
  return out.sort((x, y) => x.at - y.at);
}

export const wordsOf = (ev: WorldEvent) => `${ev.sourceText ?? ''} ${ev.title} ${ev.description ?? ''}`;

/** The strait or canal an event is about: from its effects, else from its wording. */
export function chokepointOf(ev: WorldEvent): { id: string; name: string; at: LonLat } | null {
  const hit = ev.effects.filter((f) => f.targetType === 'chokepoint').flatMap((f) => f.targetIds).find((id) => CHOKEPOINTS[id]);
  const low = wordsOf(ev).toLowerCase();
  const id = hit ?? Object.keys(CHOKEPOINTS).find((k) => CHOKEPOINTS[k].aliases.some((a) => low.includes(a)));
  return id ? { id, name: CHOKEPOINTS[id].name, at: CHOKEPOINTS[id].at } : null;
}

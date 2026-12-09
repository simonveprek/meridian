// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
// Mock of POST /api/events/interpret. A keyword parser standing in for the LLM
// Event Interpreter: free text in, a typed WorldEvent draft with explicit
// assumptions out. Anything it had to guess is listed so the user can edit it.
import { HORIZON } from './engine';
import { CHOKEPOINTS } from './sealanes';
import { chokepointEdgeIds } from './scenarios';
import { SECTOR_LABEL } from './types';
import type { EconomicEffect, Id, SectorId, World, WorldEvent } from './types';

const COUNTRY_ALIASES: Record<Id, string[]> = {
  USA: ['united states', 'usa', 'u.s.', 'america', 'spojen', 'americ'],
  MEX: ['mexic', 'mexik'],
  BRA: ['brazil', 'brazíl'],
  DEU: ['german', 'němec', 'nemec'],
  FRA: ['france', 'french', 'franc'],
  RUS: ['russia', 'rusk', 'rusko'],
  CZE: ['czech', 'česk', 'cesk'],
  NLD: ['netherlands', 'dutch', 'holland', 'nizozem'],
  GBR: ['united kingdom', 'britain', 'british', ' uk ', 'británi', 'britani', 'angli'],
  SAU: ['saudi', 'saúd', 'gulf state'],
  IND: ['india', 'indie', 'indii'],
  CHN: ['china', 'chinese', 'čín', 'cina', 'cine'],
  TWN: ['taiwan', 'tchaj'],
  KOR: ['korea', 'korej'],
  JPN: ['japan', 'japon'],
  VNM: ['vietnam'],
  AUS: ['australia', 'austráli', 'australi'],
  ZAF: ['south africa', 'jihoafric', 'jižní afri'],
};

const SECTOR_ALIASES: Record<SectorId, string[]> = {
  energy: ['energy', 'oil', 'gas', 'lng', 'energi', 'energe', 'ropa', 'ropy', 'plyn'],
  metals: ['metal', 'steel', 'iron', 'alumin', 'kov', 'ocel'],
  electronics: ['electronic', 'chip', 'semiconductor', 'elektronik', 'čip', 'cip', 'polovodič'],
  automotive: ['automotive', 'car ', 'cars', 'vehicle', 'auto'],
  food: ['food', 'grain', 'wheat', 'agri', 'harvest', 'crop', 'potrav', 'zeměděl', 'obil', 'úrod'],
  consumer: ['consumer', 'retail goods', 'toys', 'spotřeb'],
};

const has = (text: string, words: string[]) => words.some((w) => text.includes(w));

export interface Interpretation { event: WorldEvent | null; note: string }

let counter = 0;

const MOCK_NOTE = 'Parsed by the mock interpreter (keyword rules). The LLM interpreter replaces this once the backend is connected.';

export function interpret(world: World, raw: string, currentTick: number, parserNote = MOCK_NOTE): Interpretation {
  const text = ` ${raw.toLowerCase().replace(/\s+/g, ' ')} `;
  const assumptions: string[] = [];

  const countries = Object.entries(COUNTRY_ALIASES).filter(([id, a]) => world.countryById.has(id) && has(text, a)).map(([id]) => id);
  const sectors = (Object.entries(SECTOR_ALIASES) as [SectorId, string[]][]).filter(([, a]) => has(text, a)).map(([id]) => id);
  const chokepoints = Object.entries(CHOKEPOINTS).filter(([, c]) => has(text, c.aliases)).map(([k]) => k);

  // magnitude
  let fraction: number | null = null;
  let isTarget = false;
  const pm = text.match(/(\bto|\bna)?\s*(\d{1,3})\s*%/);
  if (pm) { fraction = Math.min(100, Number(pm[2])) / 100; isTarget = !!pm[1]; }
  if (/\b(halv|half|polovin)/.test(text) && fraction === null) { fraction = 0.5; isTarget = true; }
  if (/\b(shut ?down|shuts|halt|stops|collapse|total|complete|zastav|úpln)/.test(text) && fraction === null) { fraction = 0.1; isTarget = true; }

  // timing
  let duration = 30;
  const dm = text.match(/(\d{1,3})\s*(day|dn|dní|den|week|týd|tyd|month|měs|mes)/);
  if (dm) {
    const n = Number(dm[1]);
    duration = /week|týd|tyd/.test(dm[2]) ? n * 7 : /month|měs|mes/.test(dm[2]) ? n * 30 : n;
  } else assumptions.push('No duration given: assumed 30 days.');
  let start = Math.max(5, Math.min(HORIZON - 10, currentTick + 3));
  const sm = text.match(/(?:from day|on day|starting day|od dne|den)\s*(\d{1,2})/);
  if (sm) start = Number(sm[1]);
  else assumptions.push(`No start given: assumed day ${start}.`);
  duration = Math.max(1, Math.min(duration, HORIZON));

  const isDemand = /demand|panic|hoard|stockpil|poptáv|poptav/.test(text);
  const isTrade = /port|strike|blockade|embargo|sanction|tariff|export ban|shipping|stávk|blokád|embarg|sankc|clo |cla /.test(text);
  const named = (ids: Id[]) => ids.map((id) => world.countryById.get(id)?.name ?? id).join(', ');
  const effects: EconomicEffect[] = [];
  const names: string[] = [];

  for (const key of chokepoints) {
    const ids = chokepointEdgeIds(world, key);
    if (!ids.length) continue;
    const cap = fraction === null ? 0.4 : isTarget ? fraction : 1 - fraction;
    if (fraction === null) assumptions.push(`${CHOKEPOINTS[key].label}: assumed capacity falls to 40 %.`);
    assumptions.push(`${CHOKEPOINTS[key].label}: assumed +50 % transit time for rerouting.`);
    effects.push({ targetType: 'trade_edge', targetIds: ids, metric: 'trade_capacity', multiplier: cap, label: `${ids.length} lanes via ${CHOKEPOINTS[key].label}` });
    effects.push({ targetType: 'trade_edge', targetIds: ids, metric: 'lead_time', multiplier: 1.5, label: `${ids.length} lanes via ${CHOKEPOINTS[key].label}` });
    names.push(CHOKEPOINTS[key].label);
  }

  if (isDemand && (countries.length || !chokepoints.length)) {
    const up = !/drop|fall|slump|declin|pokles|propad/.test(text);
    const m = fraction === null ? (up ? 1.3 : 0.7) : isTarget ? fraction : up ? 1 + fraction : 1 - fraction;
    if (fraction === null) assumptions.push(`No magnitude given: assumed demand ${up ? '+30' : '−30'} %.`);
    const ids = countries.length ? countries : world.countries.map((c) => c.id);
    if (!countries.length) assumptions.push('No country named: applied to households everywhere.');
    effects.push({ targetType: 'country', targetIds: ids, metric: 'demand', multiplier: m, label: countries.length ? `households in ${named(ids)}` : 'households worldwide' });
    names.push(`${up ? 'Demand surge' : 'Demand slump'}${countries.length ? ` in ${named(ids)}` : ''}`);
  } else if (isTrade && countries.length && !sectors.length) {
    const m = fraction === null ? 0.4 : isTarget ? fraction : 1 - fraction;
    if (fraction === null) assumptions.push('No magnitude given: assumed cross-border trade capacity falls to 40 %.');
    effects.push({ targetType: 'country', targetIds: countries, metric: 'trade_capacity', multiplier: m, label: `trade with ${named(countries)}` });
    names.push(`Trade disruption in ${named(countries)}`);
  } else if (countries.length || sectors.length) {
    const nodes = world.nodes.filter((n) => n.kind === 'sector' && n.baseOutput > 0
      && (!countries.length || countries.includes(n.countryId)) && (!sectors.length || sectors.includes(n.sector!)));
    if (nodes.length) {
      const m = fraction === null ? 0.6 : isTarget ? fraction : 1 - fraction;
      if (fraction === null) assumptions.push('No magnitude given: assumed capacity falls to 60 %.');
      if (!sectors.length) assumptions.push('No sector named: applied to every modelled sector in the named countries.');
      if (!countries.length) assumptions.push('No country named: applied to every producer of the named sectors.');
      effects.push({
        targetType: 'sector', targetIds: nodes.map((n) => n.id), metric: 'production_capacity', multiplier: m,
        label: nodes.length <= 3 ? nodes.map((n) => `${n.place} ${SECTOR_LABEL[n.sector!].toLowerCase()}`).join(', ') : `${nodes.length} production sites`,
      });
      names.push(`${sectors.length ? sectors.map((s) => SECTOR_LABEL[s]).join(' & ') : 'Production'} outage${countries.length ? ` in ${named(countries)}` : ''}`);
    }
  }

  if (!effects.length) {
    return { event: null, note: 'Could not map this to the model. Name a modelled country, a sector (energy, metals, electronics, automotive, food, consumer goods) or a chokepoint (Suez, Panama, Malacca, Hormuz).' };
  }
  assumptions.push(parserNote);
  return {
    event: {
      id: `ev-custom-${++counter}`,
      title: names.join(' + '),
      startTick: start,
      endTickExclusive: Math.min(HORIZON + 1, start + duration),
      effects,
      provenance: 'hypothetical',
      assumptions,
    },
    note: raw.trim(),
  };
}

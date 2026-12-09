// Curated snapshot of active conflicts and flashpoints that matter to trade.
// This is NOT a live feed: it was compiled by hand from public trackers on the
// date below. Replace `getConflicts()` in api.ts with a real source (ACLED, UCDP)
// when the backend arrives.
import type { LonLat } from '../sim/types';

export type ConflictKind = 'war' | 'insurgency' | 'maritime' | 'tension';

export const CONFLICT_KINDS: { id: ConflictKind; label: string; note: string }[] = [
  { id: 'war', label: 'Wars', note: 'Interstate and civil wars' },
  { id: 'insurgency', label: 'Insurgencies', note: 'Armed groups and organised violence' },
  { id: 'maritime', label: 'Sea lanes', note: 'Attacks or blockades on shipping' },
  { id: 'tension', label: 'Flashpoints', note: 'No open fighting, high trade exposure' },
];

export interface Conflict {
  id: string;
  name: string;
  kind: ConflictKind;
  region: string;
  lonLat: LonLat;
  summary: string;
  exposure: string; // why a supply chain cares
  whatIf?: string; // a sentence the interpreter can turn into a modelled event
  radiusKm?: number; // rough extent of the zone drawn on the globe; indicative, not a front line
}

export const CONFLICTS_AS_OF = '9 December 2026';

export const CONFLICT_SOURCES: { label: string; url: string }[] = [
  { label: 'Warradar conflict tracker', url: 'https://warradar.org/en/' },
  { label: 'Warmonit list of ongoing wars', url: 'https://warmonit.com/conflicts' },
  { label: 'Wikipedia: ongoing armed conflicts', url: 'https://en.wikipedia.org/wiki/List_of_ongoing_armed_conflicts' },
  { label: "Lloyd's List: Red Sea transits", url: 'https://www.lloydslist.com/LL1159472/The-Week-in-Charts-Red-Sea-transits-hit-postcrisis-highs-despite-Houthi-threat--Not-quite-the-boom-seen-in-tankers-but-dry-bulk-enjoys-a-strong-year' },
  { label: 'Al Jazeera: Bab al-Mandeb traffic', url: 'https://www.aljazeera.com/news/2026/12/5/how-are-ships-getting-through-bab-al-mandeb-despite-houthi-threat' },
];

/** Wikipedia article used for the photo and the "read more" link. */
export const CONFLICT_WIKI: Record<string, string> = {
  ukraine: 'Russo-Ukrainian war (2022–present)',
  iran: 'Strait of Hormuz',
  gaza: 'Gaza war',
  redsea: 'Red Sea crisis',
  sudan: 'Sudanese civil war (2023–present)',
  myanmar: 'Myanmar civil war (2021–present)',
  drc: 'Kivu conflict',
  sahel: 'War in the Sahel',
  nigeria: 'Boko Haram insurgency',
  somalia: 'Somali Civil War (2009–present)',
  ethiopia: 'Amhara war',
  pakistan: 'Insurgency in Balochistan',
  colombia: 'Colombian conflict',
  mexico: 'Mexican drug war',
  taiwan: 'Cross-strait relations',
  scs: 'Territorial disputes in the South China Sea',
};

export const CONFLICTS: Conflict[] = [
  {
    id: 'ukraine', radiusKm: 520, name: 'Russia–Ukraine war', kind: 'war', region: 'Eastern Europe', lonLat: [35.5, 48.6],
    summary: 'Full-scale interstate war since February 2022, ranked by trackers among the most intense in the world.',
    exposure: 'Black Sea grain and fertiliser exports, European energy supply, sanctions on Russian metals and fuel.',
  },
  {
    id: 'iran', radiusKm: 650, name: 'Iran – Israel / United States', kind: 'war', region: 'Middle East', lonLat: [53.5, 31.5],
    summary: 'Listed by trackers as an active interstate conflict and one of the most intense.',
    exposure: 'The Strait of Hormuz carries roughly a fifth of the oil traded by sea; Gulf energy exports sit behind it.',
    whatIf: 'The Strait of Hormuz closes for 3 weeks',
  },
  {
    id: 'gaza', radiusKm: 170, name: 'Israel–Gaza', kind: 'war', region: 'Middle East', lonLat: [34.4, 31.4],
    summary: 'War since October 2023, still listed as active by trackers.',
    exposure: 'Drives the Red Sea shipping threat; eastern Mediterranean ports and gas fields are nearby.',
  },
  {
    id: 'redsea', name: 'Red Sea and Bab el-Mandeb', kind: 'maritime', region: 'Yemen', lonLat: [42.6, 14.2],
    summary: 'Houthi forces threaten merchant shipping. Transits reached a post-crisis high in November but remain well below 2023 levels.',
    exposure: 'The Suez route links Asia and Europe; diversions around Africa add about ten days.',
    whatIf: 'The Suez Canal and Red Sea close for 6 weeks',
  },
  {
    id: 'sudan', radiusKm: 650, name: 'Sudan civil war', kind: 'war', region: 'East Africa', lonLat: [31.5, 14.8],
    summary: 'War between the army and the Rapid Support Forces since April 2023.',
    exposure: 'Port Sudan on the Red Sea, gum arabic and gold exports, regional food supply.',
  },
  {
    id: 'myanmar', radiusKm: 480, name: 'Myanmar civil war', kind: 'war', region: 'Southeast Asia', lonLat: [96.5, 21.2],
    summary: 'Nationwide fighting between the military government and resistance forces since the 2021 coup.',
    exposure: 'Heavy rare-earth and tin mining that feeds Chinese processing; overland routes to China.',
  },
  {
    id: 'drc', radiusKm: 380, name: 'Eastern DR Congo', kind: 'war', region: 'Central Africa', lonLat: [28.8, -1.6],
    summary: 'Long-running war in the Kivu provinces involving M23 and other armed groups.',
    exposure: 'Cobalt, coltan, tin and tungsten used in electronics and batteries.',
  },
  {
    id: 'sahel', radiusKm: 750, name: 'Sahel insurgency', kind: 'insurgency', region: 'Mali and Burkina Faso', lonLat: [-2.4, 14.4],
    summary: 'Jihadist insurgencies across Mali and Burkina Faso, both listed as major armed conflicts.',
    exposure: 'Gold exports and overland corridors to West African ports.',
  },
  {
    id: 'nigeria', radiusKm: 380, name: 'Nigeria', kind: 'insurgency', region: 'West Africa', lonLat: [11.5, 11.2],
    summary: 'Insurgency in the northeast and widespread armed banditry.',
    exposure: 'Oil and gas output from Africa’s largest producer; Gulf of Guinea shipping.',
  },
  {
    id: 'somalia', radiusKm: 420, name: 'Somalia', kind: 'insurgency', region: 'Horn of Africa', lonLat: [45.3, 2.9],
    summary: 'Al-Shabaab insurgency against the federal government.',
    exposure: 'Sits beside the Gulf of Aden approach to the Red Sea; piracy risk.',
  },
  {
    id: 'ethiopia', radiusKm: 380, name: 'Ethiopia', kind: 'insurgency', region: 'Horn of Africa', lonLat: [38.2, 11.4],
    summary: 'Armed conflict in the Amhara and Oromia regions.',
    exposure: 'Relies on the Djibouti corridor for almost all seaborne trade.',
  },
  {
    id: 'pakistan', radiusKm: 430, name: 'Pakistan', kind: 'insurgency', region: 'South Asia', lonLat: [67.2, 29.6],
    summary: 'Insurgencies in Balochistan and Khyber Pakhtunkhwa.',
    exposure: 'Gwadar port and the China–Pakistan corridor; textile exports.',
  },
  {
    id: 'colombia', radiusKm: 380, name: 'Colombia', kind: 'insurgency', region: 'South America', lonLat: [-73.6, 4.2],
    summary: 'Fighting between the state, guerrilla dissidents and criminal groups.',
    exposure: 'Coal, oil and coffee exports; close to the Panama Canal approaches.',
  },
  {
    id: 'mexico', radiusKm: 620, name: 'Mexico cartel violence', kind: 'insurgency', region: 'North America', lonLat: [-103.4, 22.6],
    summary: 'Organised-crime violence counted by trackers as a major armed conflict.',
    exposure: 'Cargo theft and extortion on the road and rail corridors that carry cars and electronics to the United States.',
  },
  {
    id: 'taiwan', name: 'Taiwan Strait', kind: 'tension', region: 'East Asia', lonLat: [119.6, 24.3],
    summary: 'No open fighting. Recurring military exercises around the island.',
    exposure: 'Most of the world’s leading-edge chips are made in Taiwan, and the strait is a main lane for East Asian trade.',
    whatIf: 'Chip plants in Taiwan shut down for 6 weeks',
  },
  {
    id: 'scs', name: 'South China Sea', kind: 'tension', region: 'Southeast Asia', lonLat: [114.8, 12.2],
    summary: 'No open fighting. Disputed reefs and regular confrontations between coast guards.',
    exposure: 'Roughly a third of global shipping passes through, feeding the Strait of Malacca.',
    whatIf: 'The Strait of Malacca closes for 3 weeks',
  },
];

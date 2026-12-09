# CASCADE – průvodce pro frontend (Three.js)

Tento dokument je pro frontend (Three.js glóbus) a pro AI asistenta, který podle něj bude psát volání API.
Identifikátory, názvy polí a endpointy jsou anglicky přesně tak, jak je vrací backend.

> **Pravidlo č. 1:** všechna čísla pocházejí z deterministického enginu. LLM jen navrhuje (události, akce
> agentů, vysvětlení) a engine každý návrh validuje. Frontend nikdy nepočítá ekonomiku sám – jen zobrazuje.

---

## 1. Rychlý start

### Lokálně

```bash
cd backend
cp .env.example .env          # doplň OPENAI_API_KEY (bez něj vše funguje, LLM části padají na pravidla)
cargo run -p cascade-server   # nebo: just dev
```

- API: `http://127.0.0.1:8080`
- Swagger UI: `http://127.0.0.1:8080/docs`
- OpenAPI JSON: `http://127.0.0.1:8080/api/openapi.json`
- Health: `GET /api/health` → `{ status, engineVersion, datasetVersion, llmConfigured, model, agentModel }`

### Docker

```bash
cd backend
cp .env.example .env
docker compose up --build
```

SQLite databáze je ve volume, takže běhy přežijí restart kontejneru.

### Přístup přes LAN (frontend na jiném notebooku)

V `backend/.env`:

```env
HOST=0.0.0.0
PORT=8080
CORS_ORIGINS=*                       # nebo konkrétně: http://192.168.1.20:5173,http://localhost:5173
```

Frontend pak volá `http://<IP-backendu>:8080`. Doporučujeme base URL v env proměnné frontendu
(např. `VITE_API_URL`), aby šlo přepínat local / LAN / deploy bez změny kódu.

---

## 2. Kde je kontrakt

| Soubor                    | Co obsahuje                                                                                                                                   | Jak vzniká                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `shared/openapi.json`     | Kompletní OpenAPI 3 popis všech endpointů                                                                                                     | `cargo run -p cascade-server -- export-contract ../shared` (nebo `just contract`) |
| `shared/types/*.ts`       | TypeScript typy všech DTO (`Frame`, `World`, `RunInfo`, `StreamMessage`, …)                                                                   | generuje `ts-rs` při `cargo test` (`TS_RS_EXPORT_DIR` míří do `shared/types`)     |
| `shared/mock-replay.json` | **Skutečný výstup enginu**: preset pandemie, scénář `adaptive_rules`, 91 snímků (tick 0–90) v `lite` detailu + svět + log + rozhodnutí agentů | `export-contract`                                                                 |

`mock-replay.json` má stejný tvar jako `GET /api/runs/{id}/replay?includeWorld=true`. Díky tomu
můžeš stavět glóbus, timeline i panely **dřív, než backend poběží**: stačí `fetch('/mock-replay.json')`.

```ts
import type { World } from '../shared/types/World';
import type { ReplayResponse } from '../shared/types/ReplayResponse';

const API = import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8080';
const USE_MOCK = import.meta.env.VITE_USE_MOCK === '1';

export async function loadReplay(runId: string): Promise<ReplayResponse> {
  if (USE_MOCK) return (await fetch('/mock-replay.json')).json();
  return (await fetch(`${API}/api/runs/${runId}/replay?detail=lite&includeWorld=true`)).json();
}
```

---

## 3. Hlavní flow s příklady

### 3.1 Statický svět

```ts
const world: World = await (await fetch(`${API}/api/worlds/global-mvp-v1`)).json();
// world.countries[]   { id: 'DEU', name, region, lat, lon, populationMillions, economicWeight, isAggregate }
// world.chokepoints[] { id: 'suez', name, lat, lon }
// world.commodities[] { id: 'electronics', name, unit, baselinePrice }
// world.nodes[]       { id: 'DEU:automotive', countryId, sector, outputCommodity, baselineDailyOutput, ... }
// world.edges[]       { id, supplierId, buyerId, commodityId, mode, baselineDailyFlow, dailyCapacity,
//                       leadTimeDays, unitTransportCost, enabled, distanceKm, chokepoints: ['malacca','suez',...] }
// world.agents[]      { id, name, kind, controlledNodeIds, objectives, decisionIntervalTicks }
// world.synthetic === true  → ZOBRAZ disclaimer (viz §8)
```

`GET /api/worlds` vrací jen přehled (`WorldSummary[]`). Zatím existuje jeden svět, `global-mvp-v1`.

Hrany s `enabled: false` jsou **kandidátní vztahy** (alternativní dodavatelé nebo letecká alternativa).
Na začátku nic nevozí. Ve snímcích se objeví, jakmile je agent aktivuje (`switch_supplier`).

### 3.2 Předpřipravené scénáře

```ts
const presets = await (await fetch(`${API}/api/scenarios`)).json();
// [{ id: 'pandemic-asia-electronics' | 'war-russia-energy' | 'aviation-eu-airspace',
//    title, summary, prompt, events: WorldEvent[] }]
```

`events` jsou plně editovatelné. Můžeš uživateli ukázat multiplikátory, trvání a `assumptions`
a upravené události poslat zpět v `events`.

### 3.3 Vlastní událost z textu (volitelné, LLM)

```ts
const r = await fetch(`${API}/api/events/interpret`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'Sopka uzavře evropský vzdušný prostor na 3 týdny', horizonDays: 90 }),
});
// 200 → InterpretResult { event: WorldEvent, validation: EventValidation, clarifications: string[], model, attempts }
// 503 → OPENAI_API_KEY chybí (zobraz ruční editor události)
// 502 → chyba OpenAI
```

`validation.effects[i].affectedNodeIds / affectedEdgeIds` a `validation.affectedCountryIds` použij
pro **náhled před spuštěním**, tedy zvýrazni na glóbu, koho šok zasáhne. Ruční úpravu ověříš přes
`POST /api/events/validate` `{ event, horizonDays }`, odpověď je `EventValidation`.

### 3.4 Spuštění: porovnání scénářů (doporučeno pro demo)

```ts
const res = await fetch(`${API}/api/comparisons`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    presetId: 'pandemic-asia-electronics', // nebo events: [...]
    horizonDays: 90,
    seed: 42,
    includeLlm: true,                      // přidá scénář adaptive_llm
  }),
});
// 202 → { comparisonId, runs: { baseline: '<runId>', disrupted: '...', adaptive_rules: '...', adaptive_llm: '...' }, warnings }
```

Jeden běh spustíš přes `POST /api/runs`:

```ts
await fetch(`${API}/api/runs`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ scenario: 'adaptive_llm', presetId: 'aviation-eu-airspace', horizonDays: 90, seed: 42 }),
});
// 202 → RunCreated { runId, status: 'queued', streamUrl, replayUrl, warnings }
```

Další pole `RunRequest`: `events`, `decisionIntervalDays` (výchozí 7), `config` (koeficienty enginu),
`orchestration`, `label` a `replayOfRunId`. Poslední přehraje uložené akce jiného běhu bez volání LLM.

### 3.5 Živý průběh (SSE)

```ts
const es = new EventSource(`${API}/api/runs/${runId}/stream`);
es.addEventListener('status',    e => { const m = JSON.parse(e.data); /* { type:'status', status, progressTick } */ });
es.addEventListener('frame',     e => { const { frame } = JSON.parse(e.data); frames[frame.tick] = frame; render(frame); });
es.addEventListener('records',   e => { const { records } = JSON.parse(e.data); eventLog.push(...records); });
es.addEventListener('decisions', e => { const { decisions } = JSON.parse(e.data); agentPanel.push(...decisions); });
es.addEventListener('done',      e => { const m = JSON.parse(e.data); /* { status, summary, digest, error } */ es.close(); });
```

- Stream začíná **dohnáním** z databáze: pošle všechny dosavadní snímky, záznamy a rozhodnutí, pak živá data.
  Připojit se jde kdykoli, i k dokončenému běhu.
- `frame` je vždy v `lite` detailu.
- Záznamy z rozhodnutí agentů v ticku _t_ mohou přijít až s dalším tickem. Deduplikuj podle `record.id`.
- `EventSource` se po výpadku sám znovu připojí. Duplicitní ticky přepiš podle `frame.tick`.

### 3.6 Celý běh najednou (replay, timeline)

```ts
const replay = await (await fetch(`${API}/api/runs/${runId}/replay?detail=lite&includeWorld=false`)).json();
// { run: RunInfo, world: World | null, frames: Frame[] (tick 0..horizon), records: SimulationRecord[], decisions: AgentDecision[] }
```

`detail=lite` (výchozí) obsahuje pole potřebná pro animaci. `detail=full` přidává zásoby, krytí ve dnech,
poptávku domácností atd. Je to několikanásobně větší, proto `full` načítej jen pro jeden tick:
`GET /api/runs/{id}/snapshots?tick=24` (výchozí detail je `full`).

Další užitečné endpointy:

- `GET /api/runs/{id}`: stav a metadata (`RunInfo`: `status`, `progressTick`, `summary`, `digest`)
- `GET /api/runs?limit=50&comparisonId=...`: seznam běhů
- `GET /api/runs/{id}/metrics`: `{ summary, series: [{ tick, date, demandFulfillment, productionIndex, priceIndex, ... }] }`
- `GET /api/runs/{id}/events?kind=shortage_detected&entityId=DEU:automotive&minSeverity=warning&fromTick=0&toTick=90`
- `GET /api/runs/{id}/decisions`
- `POST /api/runs/{id}/cancel`

### 3.7 Klik na uzel: dependency explorer

```ts
const ex = await (await fetch(
  `${API}/api/runs/${runId}/explore?entityId=${encodeURIComponent('DEU:automotive')}&tick=${tick}`,
)).json();
// ExploreResponse {
//   node: SectorNode, frame: NodeFrame | null,
//   upstream:   [{ edge: TradeEdge, frame: EdgeFrame | null }]   // dodavatelé, seřazeno podle objemu
//   downstream: [{ edge, frame }]                                // odběratelé
//   causalChain: SimulationRecord[]   // záznamy o uzlu + jejich příčiny (přes causeIds), chronologicky
//   decisions:  AgentDecision[]       // rozhodnutí agentů, která se uzlu týkají
// }
```

Id obsahuje `:`, a hrany navíc `>`. Vždy použij `encodeURIComponent`.

### 3.8 AI analytik

```ts
const exp = await (await fetch(`${API}/api/runs/${runId}/explain`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ question: 'Proč klesla výroba aut v Německu?', entityId: 'DEU:automotive', tick: 55, language: 'cs' }),
})).json();
// Explanation { answer, keyFindings: [{ text, recordIds, ticks, entityIds }], caveats, source: 'llm' | 'causal_trace', model, invalidCitations }
```

`recordIds` v `keyFindings` jsou ověřené proti logu běhu, neexistující citace backend odstraní.
Udělej je klikací: zvýrazni záznam v event logu a posuň timeline na jeho `tick`.
Bez API klíče vrací backend deterministické vysvětlení `source: 'causal_trace'`, tedy řetězec příčin z logu.

### 3.9 Ověření reprodukovatelnosti

```ts
const v = await (await fetch(`${API}/api/runs/${runId}/verify`, { method: 'POST' })).json();
// { runId, originalDigest, replayDigest, identical: true, ticks: 90, llmCalls: 0 }
```

Hodí se jako odznak v UI: „Replay ověřen, bit po bitu, bez volání AI“.

---

## 4. Mapování na Three.js

### 4.1 lat/lon → pozice na kouli

```ts
import * as THREE from 'three';

export function latLonToVector3(lat: number, lon: number, radius = 1): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - lat);    // polární úhel od severního pólu
  const theta = THREE.MathUtils.degToRad(lon + 180); // azimut
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
     radius * Math.cos(phi),
     radius * Math.sin(phi) * Math.sin(theta),
  );
}
```

Uzel `XXX:sector` umísti do země `XXX`. Sektory jedné země můžeš rozložit do malého kruhu kolem
centroidu, aby se nepřekrývaly. `ROW` (Rest of World) je agregát s `isAggregate: true` a souřadnicí
v Africe. Vykresli ho odlišně, třeba jako prstenec nebo šedý bod s popiskem.

### 4.2 Hrany jako oblouky

```ts
function greatCircleArc(a: THREE.Vector3, b: THREE.Vector3, lift: number, segments = 48): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const p = a.clone().normalize().lerp(b.clone().normalize(), t).normalize(); // dostatečné pro vizuál
    const h = 1 + lift * Math.sin(Math.PI * t);                                   // výška oblouku
    pts.push(p.multiplyScalar(h));
  }
  return pts;
}
```

Doporučení podle `edge.mode`:

| `mode`                     | Vizualizace                                                                                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `air`                      | vysoký oblouk (`lift ≈ 0.25`), tenká rychlá linka                                                                                                                                       |
| `sea`                      | nízko nad povrchem (`lift ≈ 0.02`), trasa **přes `edge.chokepoints` v uvedeném pořadí**: supplier → chokepoint[0] → … → buyer, každý úsek jako oblouk. Body vezmi z `world.chokepoints` |
| `pipeline`, `rail`, `road` | nízký oblouk, jiný styl čáry (čárkovaně pro pipeline)                                                                                                                                   |
| `domestic`                 | obvykle **skrýt** (supplier i buyer jsou ve stejné zemi); zobraz jen v detailu uzlu                                                                                                     |

### 4.3 Barvy a tloušťky

- **Země:** `frame.countries[i].status` je `'ok' | 'warning' | 'critical'` (zelená / oranžová / červená).
  Gradient můžeš udělat z `demandFulfillment` nebo `productionIndex`.
- **Uzly:** `frame.nodes[i].status`, velikost podle `production`, ikona sektoru podle `node.sector`.
  `limitedBy` (`'capacity'` nebo `'input:electronics'`) ukaž v tooltipu, je to nejlepší „proč“.
- **Hrany:** tloušťka podle `flow` (např. `Math.sqrt(flow)`), barva podle `flowIndex`
  (`< 0.9` slábne, `> 1.1` posílená trasa; `null` = nová trasa bez baseline, vykresli speciálně).
  `disrupted: true` znamená, že na hranu právě působí událost (kapacita, zpoždění nebo cena). Zvýrazni pulzováním.
- **Nově aktivovaná hrana** (byla `enabled: false` ve `world.edges`, ve snímku je `enabled: true`)
  znamená adaptaci agenta. To je jeden z „wow“ momentů, dej jí výraznou animaci.

### 4.4 Animace zásilek

`edge.inTransit` je objem na cestě, `edge.leadTimeDays` je aktuální doba přepravy (při události se mění).
Počet částic na hraně odvoď od `inTransit` a rychlost od `1 / leadTimeDays`
(jeden tick = jeden den). Pro plynulost interpoluj mezi snímky `t` a `t+1`.

### 4.5 Timeline

Snímky jsou indexované tickem (`frames[tick]`, tick 0 = výchozí stav). Posuvník pracuje nad načtenými
snímky bez síťových požadavků. Události zobraz jako pásy `startTick` až `endTickExclusive`
(z `run.events`). Záznamy (`records`) dej na osu jako značky podle `tick` a barvy podle `severity`.

### 4.6 Čitelnost glóbu

Aktivních hran je zhruba 700, nevykresluj všechny najednou:

- filtr podle komodity (`edge.commodityId`) a módu (`edge.mode`)
- skryj `domestic`
- práh velikosti: zobraz top N podle `baselineDailyFlow` nebo `flow`
- režim „změny“: jen hrany s `|flowIndex − 1| > 0.1`, `disrupted` nebo nově aktivované
- při výběru uzlu zobraz jen jeho `upstream` a `downstream` z `/explore`

---

## 5. Scénáře a porovnání

| `scenario`       | Co znamená                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `baseline`       | Bez šoku, standardní pravidlové objednávání. Musí být stabilní (všechny indexy 1.0).                                             |
| `disrupted`      | Stejný šok, bez mimořádné adaptace (objednávky běží dál podle plánu).                                                            |
| `adaptive_rules` | Šok + deterministickí pravidloví agenti (přesun dodavatelů a módů, safety stock).                                                |
| `adaptive_llm`   | Šok + LLM agenti. Při chybě LLM se rozhodnutí přepne na pravidla a zaloguje (`agent_fallback`, `policy: 'fallback_rule_based'`). |

Rozdíl `adaptive_llm − adaptive_rules` ukazuje přínos samotného jazykového modelu. Adaptace může
pomoct, nemusí, nebo může situaci zhoršit (agenti si konkurují o vzácné zboží). Ukaž, co engine spočítal.

Grafy porovnání:

```ts
const cmp = await (await fetch(`${API}/api/comparisons/${comparisonId}`)).json();
// cmp.runs: RunInfo[] (status každého běhu; počkej, až budou 'completed', nebo poslouchej jejich streamy)
// cmp.series: { baseline: [{ tick, date, demandFulfillment, productionIndex, priceIndex, inventoryCoverageDays,
//                            tradeVolumeIndex, logisticsCostIndex, unmetDemand, cumulativeUnmetDemand }, ...],
//               disrupted: [...], adaptive_rules: [...], adaptive_llm: [...] }
```

Doporučené tři hlavní grafy: `demandFulfillment`, `productionIndex` a `priceIndex`, každý jako 4 čáry.
Shrnutí (KPI karty) je v `run.summary`: `minDemandFulfillment` (+ `…Tick`), `maxPriceIndex`,
`cumulativeUnmetDemand`, `recoveryTimeDays`, `avgLogisticsCostIndex`.

---

## 6. Sémantika polí

- **Indexy:** `1.0 = baseline`. `productionIndex 0.61` znamená 61 % běžné výroby a `priceIndex 1.17` znamená +17 %.
- **`null` = N/A** (nulový jmenovatel). Backend nikdy neposílá `NaN`. V UI zobraz „–“.
- **Jednotky:** normalizované denní objemy v referenčních cenách (syntetické), ne kusy ani dolary.
- **Id uzlu:** `COUNTRY:sector`, např. `TWN:electronics`, `DEU:households`. Sektory: `energy`, `metals`,
  `electronics`, `automotive`, `agrifood`, `consumer_goods`, `households` (koneční spotřebitelé).
- **Id hrany:** `supplier>buyer:commodity:mode`, např. `TWN:electronics>DEU:automotive:electronics:air`.
- **Země:** ISO alpha-3 + `ROW`: BRA, CHN, CZE, DEU, FRA, IND, JPN, KOR, NLD, ROW, RUS, SAU, TWN, USA.
- **`tick`** = den simulace, `date` = kalendářní datum (tick 0 = 2026-10-01, tick 90 = 2026-12-30).

### Záznamy (event log) a kauzální řetězec

`SimulationRecord { id: 'r123', sequence, tick, kind, severity, message, entityIds, causeIds, payload }`

| `kind`                               | Význam                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `event_started` / `event_ended`      | Začátek a konec světové události (`causeIds` obsahuje id události)        |
| `production_changed`                 | Výroba uzlu omezená kapacitou nebo vstupem (`payload.limitedBy`)          |
| `shortage_detected`                  | Nedostatek: nesplněné objednávky nebo nesplněná poptávka domácností       |
| `recovered`                          | Uzel je zpět v normálu                                                    |
| `agent_proposed`                     | Agent navrhl rozhodnutí (`payload.actions`, `payload.rationale`)          |
| `action_applied` / `action_rejected` | Engine akci přijal (účinná od dalšího dne) nebo odmítl (`payload.reason`) |
| `agent_fallback`                     | LLM selhal a rozhodla pravidla                                            |
| `shipment_delayed`                   | Rezervováno                                                               |

`severity`: `info | warning | critical`.

**Kauzální řetězec:** `causeIds` odkazuje na id jiných záznamů (`r…`) nebo světových událostí (`evt-…`).
Rekurzivním sledováním dostaneš řetězec typu
`DEU:households (nedostatek) ← DEU:automotive (výroba 61 %, omezeno elektronikou) ← TWN:electronics (kritické) ← evt-pandemic`.
`/explore` ti řetězec vrátí rovnou v `causalChain`. Vizualizuj ho jako graf nebo „breadcrumb“
a při kliknutí zvýrazni uzly na glóbu.

### Rozhodnutí agentů

`AgentDecision { agentId, observedTick, effectiveTick, policy, rationale, outcomes: [{ action, accepted, reason, recordId }], model, fallbackReason, latencyMs, toolCalls, recordId }`

Akce (`action.type`): `adjust_order`, `switch_supplier` (`fromEdgeId`, `toEdgeId`, `dailyQuantity`),
`set_safety_stock`, `adjust_production_plan`, `hold`. Agentů je 8, viz `world.agents`
(carmakeři CZE/DEU/USA, čipaři TWN/KOR, čínský výrobce spotřebního zboží, evropský retail
a globální spediter, který smí jen měnit mód dopravy, např. sea → air).

---

## 7. Demo příběh: „Svět před Vánoci“

1. **Baseline:** zdravý glóbus, vše zelené, indexy 1.0.
2. **Pandemie** (`pandemic-asia-electronics`, nebo text přes `/api/events/interpret`): od **dne 5**
   klesne výroba elektroniky v TWN a CHN na 35 % na 45 dní.
3. Na glóbu hned zčervenají `TWN:electronics` a `CHN:electronics`. Letecké zásilky přestanou chodit
   během pár dnů. Námořní „potrubí“ (19–23 dní cesty) zpoždění zatím maskuje.
4. Kolem **dne 50** se zastaví výroba aut: `DEU:automotive` spadne na ~61 % s `limitedBy: 'input:electronics'`.
5. Kolem **dne 60–65** (začátek prosince) dojde elektronika v regálech evropských domácností.
   Vzdálená událost se projeví u spotřebitele s měsíčním zpožděním. To je hlavní wow moment.
6. **Porovnání** 4 scénářů: agenti přesouvají objednávky jinam (`switch_supplier`, nové hrany
   na glóbu), německé automobilce to pomůže (min. ~77 % místo 61 %), globálně to ale může nedostatek
   jen přesunout. Engine ukáže pravdu.
7. Klik na `DEU:automotive` vrátí kauzální řetězec, rozhodnutí agentů a vysvětlení AI analytika s citacemi.

**Letecký scénář** (`aviation-eu-airspace`): sopečný popel uzavře vzdušný prostor nad DEU/FRA/NLD/CZE
na 30 dní (letecký cargo do EU klesne na ~2 %, globálně na 50 %, letecká doprava je pomalejší a dražší,
silnice v EU jsou přetížené). Nejdřív chybí elektronika dovážená letecky (`DEU:electronics` plní
objednávky jen na ~73 % kolem dne 18), pak klesne výroba aut v `CZE`/`FRA` na ~70 % (den ~26) a pokles
poptávky se vrátí k asijským dodavatelům kovů a energie. Globální ukazatel domácností se skoro nehne,
scénář je proto vhodný k ukázce kliku na konkrétní uzly.
Globální spediter přesouvá objem mezi módy. Vizuálně: zhasnou vysoké letecké oblouky nad Evropou.

**Válka** (`war-russia-energy`): ruský export energie a kovů klesne na 10 % na 75 dní a omezí se
Bospor. Evropa hledá energii jinde a `DEU:automotive` se postupně dostane do omezení `input:energy`.

---

## 8. Limity (zobraz v UI)

- **Data jsou syntetická** (`world.synthetic === true`, `world.dataNotes`). Jsou věrohodná a vnitřně
  konzistentní, ale **nejsou to reálné ekonomické statistiky**. Doporučený text v UI:
  „Ilustrativní syntetický model, nejde o prognózu.“
- Ceny jsou relativní indexy nedostatku, ne tržní ceny.
- Konflikty jsou modelované výhradně jako ekonomické šoky.
- Kauzalita vychází z pravidel modelu a porovnání scénářů, ne z prokázaného účinku v reálném světě.
- LLM agenti nejsou deterministickí. Reprodukovatelnost zajišťuje replay uložených akcí (`/verify`).

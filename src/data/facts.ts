// Live reference data from free, key-less public APIs. Everything is cached for
// the session and every call degrades to null so the UI works offline.
//   capital, region, population, GDP: World Bank Open Data (api.worldbank.org)
//   flag:                            flagcdn.com
//   photo and summaries:             Wikipedia REST API
import { useEffect, useState } from 'react';
import { numericToAlpha2 } from 'i18n-iso-countries';

export interface WikiSummary { title: string; extract: string; image: string | null; url: string }

export interface CountryFacts {
  iso2: string;
  flag: string;
  capital: string | null;
  region: string | null;
  population: { value: number; year: string } | null;
  gdp: { value: number; year: string } | null;
  photo: WikiSummary | null; // of the capital
}

/** The World Bank API drops the odd request, so every call gets two retries. */
async function json(url: string, tries = 3): Promise<unknown> {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    return await r.json();
  } catch (err) {
    if (tries <= 1) throw err;
    await new Promise((res) => setTimeout(res, 500));
    return json(url, tries - 1);
  }
}
function safe<T>(p: Promise<T>): Promise<T | null> {
  return p.catch(() => null);
}

const wikiCache = new Map<string, Promise<WikiSummary | null>>();
export function wikiSummary(title: string): Promise<WikiSummary | null> {
  if (!wikiCache.has(title)) {
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    wikiCache.set(title, safe(json(url).then((d) => {
      const s = d as { type?: string; title: string; extract?: string; thumbnail?: { source: string }; content_urls?: { desktop?: { page?: string } } };
      if (s.type === 'disambiguation') return null;
      return { title: s.title, extract: s.extract ?? '', image: s.thumbnail?.source ?? null, url: s.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}` };
    })));
  }
  return wikiCache.get(title)!;
}

async function indicator(iso2: string, id: string): Promise<{ value: number; year: string } | null> {
  const d = (await json(`https://api.worldbank.org/v2/country/${iso2}/indicator/${id}?format=json&mrnev=1`)) as [unknown, { value: number | null; date: string }[] | null];
  const row = d[1]?.[0];
  return row && row.value !== null ? { value: row.value, year: row.date } : null;
}

const toIso2 = (num: string) => numericToAlpha2(num.padStart(3, '0')) ?? null;

const factCache = new Map<string, Promise<CountryFacts | null>>();
/** `num` is the ISO 3166-1 numeric code carried by the map features. */
export function countryFacts(num: string, name: string): Promise<CountryFacts | null> {
  if (!factCache.has(num)) {
    factCache.set(num, (async () => {
      const iso2 = toIso2(num);
      if (!iso2) return null;
      const [meta, population, gdp] = await Promise.all([
        safe(json(`https://api.worldbank.org/v2/country/${iso2}?format=json`)),
        safe(indicator(iso2, 'SP.POP.TOTL')),
        safe(indicator(iso2, 'NY.GDP.MKTP.CD')),
      ]);
      const m = (meta as [unknown, { capitalCity?: string; region?: { value?: string } }[] | null] | null)?.[1]?.[0];
      const capital = m?.capitalCity || null;
      return {
        iso2,
        flag: `https://flagcdn.com/${iso2.toLowerCase()}.svg`,
        capital,
        region: m?.region?.value?.trim() || null,
        population, gdp,
        // an ambiguous capital name (Tripoli, Georgetown) falls back to "City, Country"
        photo: capital ? (await wikiSummary(capital)) ?? (await wikiSummary(capital + ", " + name)) : null,
      };
    })());
  }
  return factCache.get(num)!;
}

export function flagUrl(num: string): string | null {
  const iso2 = toIso2(num);
  return iso2 ? `https://flagcdn.com/${iso2.toLowerCase()}.svg` : null;
}

/** undefined while loading, null when unavailable. */
export function useAsync<T>(load: () => Promise<T | null>, key: string | null): T | null | undefined {
  const [state, setState] = useState<{ key: string | null; value: T | null | undefined }>({ key, value: undefined });
  useEffect(() => {
    if (key === null) return;
    let live = true;
    setState({ key, value: undefined });
    void load().then((value) => { if (live) setState({ key, value }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state.value : undefined;
}

export const compact = (n: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

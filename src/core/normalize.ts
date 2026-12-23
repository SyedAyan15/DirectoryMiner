/** Value parsing for the messy strings both sites emit. */

const LEGAL_SUFFIXES = [
  'incorporated', 'inc', 'llc', 'l l c', 'ltd', 'limited', 'llp', 'lp', 'plc',
  'gmbh', 'ug', 'ag', 'bv', 'nv', 'oy', 'ab', 'as', 'sa', 'srl', 's r l', 'spa',
  'pty', 'pvt', 'private', 'co', 'corp', 'corporation', 'company', 'holdings',
  'sro', 'oyj', 'asa', 'ehf', 'spzoo', 'dooel', 'kk', 'yk',
  'group', 'sas', 'sarl', 'kft', 'zoo', 'sp z o o', 'doo', 'aps', 'sl',
];

const NOISE_WORDS = new Set(['the', 'and', 'a', 'an', 'of']);

const NBSP = /[   ]/g;
const COMBINING = /[̀-ͯ]/g;

/**
 * Collapse a display name to a comparison key: lowercase, de-accented,
 * punctuation stripped, trailing legal suffixes removed.
 *
 * "Acme Software Solutions, Inc." -> "acme software solutions"
 */
export function normalizeName(raw: string): string {
  let s = (raw || '')
    .normalize('NFKD')
    .replace(COMBINING, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  // Dotted legal suffixes survive punctuation-stripping as loose letters
  // ("Netguru S.A." -> "netguru s a"), which no suffix entry can match. Glue
  // runs of consecutive single letters back together so "s a" becomes "sa".
  // Multi-letter words break a run, so "r and d labs" is left alone.
  {
    const out: string[] = [];
    let acronym: string[] = [];
    const flush = () => {
      if (acronym.length) { out.push(acronym.join('')); acronym = []; }
    };
    for (const token of s.split(' ').filter(Boolean)) {
      if (token.length === 1) acronym.push(token);
      else { flush(); out.push(token); }
    }
    flush();
    s = out.join(' ');
  }

  // Strip legal suffixes repeatedly ("Foo Ltd Co" -> "foo").
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of LEGAL_SUFFIXES) {
      if (s.endsWith(' ' + suffix)) {
        s = s.slice(0, -(suffix.length + 1)).trim();
        changed = true;
      }
    }
  }
  return s.replace(/\s+/g, ' ').trim();
}

/** Tokens used for fuzzy comparison - noise words dropped. */
export function nameTokens(normalized: string): string[] {
  return normalized.split(' ').filter((t) => t && !NOISE_WORDS.has(t));
}

/**
 * Registrable-ish domain from any URL or bare host. Strips scheme, www,
 * credentials, port, path, and Clutch/Crunchbase click-through wrappers.
 */
export function extractDomain(input?: string | null): string | undefined {
  if (!input) return undefined;
  let s = String(input).trim();
  if (!s) return undefined;

  // Clutch wraps outbound links: /go-to-website/?u=https%3A%2F%2Facme.com
  const wrapped = s.match(/[?&](?:u|url|target|redirect)=([^&]+)/i);
  if (wrapped) {
    try {
      s = decodeURIComponent(wrapped[1]);
    } catch {
      /* keep original */
    }
  }
  if (!/^[a-z]+:\/\//i.test(s)) s = 'https://' + s;

  let host: string;
  try {
    host = new URL(s).hostname;
  } catch {
    return undefined;
  }
  host = host.toLowerCase().replace(/^www\d?\./, '');
  if (!host.includes('.') || host === 'localhost') return undefined;

  // Ignore aggregator/social hosts - they aren't the company's own domain.
  if (/(^|\.)(clutch\.co|crunchbase\.com|linkedin\.com|facebook\.com|twitter\.com|x\.com|instagram\.com|goo\.gl|bit\.ly)$/.test(host)) {
    return undefined;
  }
  return host;
}

export function cleanUrl(input?: string | null): string | undefined {
  if (!input) return undefined;
  let s = String(input).trim();
  const wrapped = s.match(/[?&](?:u|url|target|redirect)=([^&]+)/i);
  if (wrapped) {
    try {
      s = decodeURIComponent(wrapped[1]);
    } catch { /* noop */ }
  }
  if (!s) return undefined;
  if (!/^[a-z]+:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    // Drop tracking params - they defeat de-duplication.
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref$|source$)/i.test(k)) u.searchParams.delete(k);
    }
    return u.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

const MULTIPLIER: Record<string, number> = {
  k: 1e3, thousand: 1e3,
  m: 1e6, mm: 1e6, mil: 1e6, million: 1e6,
  b: 1e9, bn: 1e9, billion: 1e9,
  t: 1e12, trillion: 1e12,
};

/**
 * Money to a plain number. Handles "$5,000+", "$1.2M", "US$ 4.3 billion",
 * "EUR250K", "1,250,000". Currency is *not* converted - Crunchbase exports
 * already provide a USD column, which the mapper prefers.
 */
export function parseMoney(input?: string | number | null): number | undefined {
  if (input == null || input === '') return undefined;
  if (typeof input === 'number') return Number.isFinite(input) ? input : undefined;

  const s = String(input).replace(NBSP, ' ').trim();
  if (!s || /^(—|-|n\/?a|undisclosed|unknown)$/i.test(s)) return undefined;

  const m = s.match(/(-?[\d][\d,\s]*(?:\.\d+)?)\s*([a-zA-Z]{1,8})?/);
  if (!m) return undefined;

  const value = Number(m[1].replace(/[,\s]/g, ''));
  if (!Number.isFinite(value)) return undefined;

  const unit = (m[2] || '').toLowerCase();
  const mult = MULTIPLIER[unit] ?? 1;
  return value * mult;
}

export interface NumericRange { min?: number; max?: number }

/**
 * "$25 - $49 / hr" -> { min: 25, max: 49 }
 * "50 - 249"       -> { min: 50, max: 249 }
 * "10,000+"        -> { min: 10000 }
 * "< $25 / hr"     -> { max: 25 }
 */
export function parseRange(input?: string | null): NumericRange {
  if (!input) return {};
  const s = String(input).replace(NBSP, ' ').trim();
  if (!s) return {};

  const parts = s.split(/\s*(?:-|–|—|to)\s*/i).filter(Boolean);
  if (parts.length >= 2) {
    const min = parseMoney(parts[0]);
    const max = parseMoney(parts[1]);
    if (min != null || max != null) return { min, max };
  }
  const single = parseMoney(s);
  if (single == null) return {};
  if (/\+|over|more than|greater than|at least/i.test(s)) return { min: single };
  if (/^(<|under|less than|up to|below)/i.test(s)) return { max: single };
  return { min: single, max: single };
}

export interface Location {
  city?: string;
  region?: string;
  country?: string;
}

/**
 * "Lahore, Punjab, Pakistan" -> city/region/country
 * "San Francisco, California, United States" -> ditto
 * "Berlin, Germany" -> city + country
 */
export function parseLocation(input?: string | null): Location {
  if (!input) return {};
  const parts = String(input)
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p && !/^(remote|worldwide)$/i.test(p));
  if (parts.length === 0) return {};
  if (parts.length === 1) {
    // A lone token is more often a country than a city in these datasets.
    return COUNTRY_HINTS.has(parts[0].toLowerCase())
      ? { country: parts[0] }
      : { city: parts[0] };
  }
  if (parts.length === 2) return { city: parts[0], country: parts[1] };
  return {
    city: parts[0],
    region: parts.slice(1, -1).join(', '),
    country: parts[parts.length - 1],
  };
}

const COUNTRY_HINTS = new Set([
  'united states', 'usa', 'united kingdom', 'uk', 'canada', 'india', 'pakistan',
  'germany', 'france', 'spain', 'poland', 'ukraine', 'australia', 'brazil',
  'mexico', 'argentina', 'netherlands', 'sweden', 'israel', 'singapore',
  'united arab emirates', 'china', 'japan', 'philippines', 'vietnam', 'indonesia',
  'nigeria', 'kenya', 'egypt', 'south africa', 'italy', 'portugal', 'romania',
]);

/**
 * ISO-3166 alpha-2 to display name. Clutch's card microdata reports
 * `addressCountry` as a bare code ("US", "GB"), which would otherwise become
 * its own bucket next to "United States" in every grouping.
 */
const ISO2: Record<string, string> = {
  us: 'United States', gb: 'United Kingdom', ca: 'Canada', au: 'Australia',
  nz: 'New Zealand', ie: 'Ireland', in: 'India', pk: 'Pakistan', bd: 'Bangladesh',
  lk: 'Sri Lanka', np: 'Nepal', cn: 'China', hk: 'Hong Kong', tw: 'Taiwan',
  jp: 'Japan', kr: 'South Korea', sg: 'Singapore', my: 'Malaysia', th: 'Thailand',
  vn: 'Vietnam', ph: 'Philippines', id: 'Indonesia',
  de: 'Germany', fr: 'France', es: 'Spain', it: 'Italy', pt: 'Portugal',
  nl: 'Netherlands', be: 'Belgium', lu: 'Luxembourg', ch: 'Switzerland',
  at: 'Austria', dk: 'Denmark', se: 'Sweden', no: 'Norway', fi: 'Finland',
  is: 'Iceland', pl: 'Poland', cz: 'Czechia', sk: 'Slovakia', hu: 'Hungary',
  ro: 'Romania', bg: 'Bulgaria', gr: 'Greece', hr: 'Croatia', si: 'Slovenia',
  rs: 'Serbia', ba: 'Bosnia and Herzegovina', mk: 'North Macedonia',
  al: 'Albania', me: 'Montenegro', ee: 'Estonia', lv: 'Latvia', lt: 'Lithuania',
  ua: 'Ukraine', by: 'Belarus', md: 'Moldova', ru: 'Russia', ge: 'Georgia',
  am: 'Armenia', az: 'Azerbaijan', kz: 'Kazakhstan', uz: 'Uzbekistan',
  tr: 'Turkey', il: 'Israel', ae: 'United Arab Emirates', sa: 'Saudi Arabia',
  qa: 'Qatar', kw: 'Kuwait', bh: 'Bahrain', om: 'Oman', jo: 'Jordan',
  lb: 'Lebanon', eg: 'Egypt', ma: 'Morocco', tn: 'Tunisia', dz: 'Algeria',
  ng: 'Nigeria', gh: 'Ghana', ke: 'Kenya', tz: 'Tanzania', ug: 'Uganda',
  rw: 'Rwanda', et: 'Ethiopia', za: 'South Africa', zw: 'Zimbabwe',
  mx: 'Mexico', br: 'Brazil', ar: 'Argentina', cl: 'Chile', co: 'Colombia',
  pe: 'Peru', uy: 'Uruguay', py: 'Paraguay', bo: 'Bolivia', ec: 'Ecuador',
  ve: 'Venezuela', cr: 'Costa Rica', pa: 'Panama', gt: 'Guatemala',
  sv: 'El Salvador', hn: 'Honduras', ni: 'Nicaragua', do: 'Dominican Republic',
  jm: 'Jamaica', tt: 'Trinidad and Tobago', cu: 'Cuba', pr: 'Puerto Rico',
  cy: 'Cyprus', mt: 'Malta', by_: 'Belarus',
};

/** Normalize the common aliases so grouping doesn't split one country in two. */
const COUNTRY_CANON: Record<string, string> = {
  usa: 'United States',
  us: 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  america: 'United States',
  'united states of america': 'United States',
  uk: 'United Kingdom',
  'u.k.': 'United Kingdom',
  'great britain': 'United Kingdom',
  england: 'United Kingdom',
  uae: 'United Arab Emirates',
  'korea, republic of': 'South Korea',
  'russian federation': 'Russia',
  'viet nam': 'Vietnam',
  'czech republic': 'Czechia',
};

export function canonCountry(input?: string | null): string | undefined {
  if (!input) return undefined;
  const s = String(input).trim();
  if (!s) return undefined;
  const key = s.toLowerCase();

  // A bare two-letter code is an ISO country code, not an abbreviation to
  // title-case. Checked before the alias table so "in" -> India, not "In".
  if (/^[a-z]{2}$/.test(key) && ISO2[key]) return ISO2[key];

  const canon = COUNTRY_CANON[key];
  if (canon) return canon;
  return s
    .split(/\s+/)
    .map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * US state / Canadian province codes, mapped to their country.
 *
 * Clutch renders a US address as "Los Angeles, CA" but a foreign one as
 * "London, United Kingdom" - so the trailing token is sometimes a subdivision
 * and sometimes a country. Read naively, "Greenville, SC" produces a country
 * called "SC" sitting in the country chart next to the United States.
 *
 * Several codes are ambiguous against ISO country codes (IN = Indiana or
 * India, CA = California or Canada, DE = Delaware or Germany), which is why
 * this is consulted ONLY as a fallback, after the card's own
 * `addressCountry` microdata, and only for the subdivision slot.
 */
const SUBDIVISION_COUNTRY: Record<string, string> = {
  // United States
  al: 'United States', ak: 'United States', az: 'United States', ar: 'United States',
  ca: 'United States', co: 'United States', ct: 'United States', dc: 'United States',
  de: 'United States', fl: 'United States', ga: 'United States', hi: 'United States',
  ia: 'United States', id: 'United States', il: 'United States', in: 'United States',
  ks: 'United States', ky: 'United States', la: 'United States', ma: 'United States',
  md: 'United States', me: 'United States', mi: 'United States', mn: 'United States',
  mo: 'United States', ms: 'United States', mt: 'United States', nc: 'United States',
  nd: 'United States', ne: 'United States', nh: 'United States', nj: 'United States',
  nm: 'United States', nv: 'United States', ny: 'United States', oh: 'United States',
  ok: 'United States', or: 'United States', pa: 'United States', ri: 'United States',
  sc: 'United States', sd: 'United States', tn: 'United States', tx: 'United States',
  ut: 'United States', va: 'United States', vt: 'United States', wa: 'United States',
  wi: 'United States', wv: 'United States', wy: 'United States',
  // Canada
  ab: 'Canada', bc: 'Canada', mb: 'Canada', nb: 'Canada', nl: 'Canada',
  ns: 'Canada', nt: 'Canada', nu: 'Canada', on: 'Canada', pe: 'Canada',
  qc: 'Canada', sk: 'Canada', yt: 'Canada',
};

/**
 * Interpret a trailing two-letter token as a subdivision rather than a
 * country. Returns the region code and the country it implies, or null when
 * the token is not a recognised subdivision.
 */
export function resolveSubdivision(token?: string | null): { region: string; country: string } | null {
  if (!token) return null;
  const raw = String(token).trim();
  if (!/^[A-Za-z]{2}$/.test(raw)) return null;
  const country = SUBDIVISION_COUNTRY[raw.toLowerCase()];
  return country ? { region: raw.toUpperCase(), country } : null;
}

/** Any of the date shapes these exports use -> ISO yyyy-mm-dd. */
export function parseDate(input?: string | null): string | undefined {
  if (!input) return undefined;
  const s = String(input).trim();
  if (!s || /^(—|-|n\/?a)$/i.test(s)) return undefined;

  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  if (/^\d{4}$/.test(s)) return `${s}-01-01`;

  const monthYear = s.match(/^([A-Za-z]{3,9})\s+(\d{4})$/);
  if (monthYear) {
    const d = new Date(`${monthYear[1]} 1, ${monthYear[2]} UTC`);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return undefined;
}

export function parseYear(input?: string | number | null): number | undefined {
  if (input == null || input === '') return undefined;
  const m = String(input).match(/(1[89]\d{2}|20\d{2})/);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1800 && y <= new Date().getFullYear() + 1 ? y : undefined;
}

export function parseNumber(input?: string | number | null): number | undefined {
  if (input == null || input === '') return undefined;
  if (typeof input === 'number') return Number.isFinite(input) ? input : undefined;
  const m = String(input).replace(/[,\s]/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return undefined;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : undefined;
}

export function parseRating(input?: string | number | null): number | undefined {
  const n = parseNumber(input);
  if (n == null) return undefined;
  if (n < 0 || n > 5.01) return undefined;
  return Math.round(n * 100) / 100;
}

export function squish(input?: string | null): string | undefined {
  if (input == null) return undefined;
  const s = String(input).replace(NBSP, ' ').replace(/\s+/g, ' ').trim();
  return s || undefined;
}

export function splitList(input?: string | null): string[] {
  if (!input) return [];
  return String(input)
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Dice coefficient over character trigrams - cheap, dependency-free, and good
 * enough to catch "Acme Software" vs "Acme Softwares".
 */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (s: string) => {
    const padded = `  ${s} `;
    const set = new Map<string, number>();
    for (let i = 0; i < padded.length - 2; i++) {
      const g = padded.slice(i, i + 3);
      set.set(g, (set.get(g) || 0) + 1);
    }
    return set;
  };
  const ga = grams(a);
  const gb = grams(b);
  let shared = 0;
  for (const [g, countA] of ga) {
    const countB = gb.get(g);
    if (countB) shared += Math.min(countA, countB);
  }
  const total = [...ga.values()].reduce((s, n) => s + n, 0) +
                [...gb.values()].reduce((s, n) => s + n, 0);
  return total === 0 ? 0 : (2 * shared) / total;
}

import type { Page } from 'playwright';
import { config } from '../config.js';
import { logger } from '../core/logger.js';
import {
  parseMoney, parseRating, parseNumber, canonCountry, squish, cleanUrl,
} from '../core/normalize.js';
import type { CompanyObservation, ServiceFocus } from '../core/types.js';
import { openSession, gotoWithRetry, autoScroll, sleep } from './browser.js';
import { Throttle } from './throttle.js';
import { saveRaw } from './cache.js';
import { ingestBatch } from '../core/ingest.js';
import { startRun } from './run.js';

const log = logger('shopify');

/**
 * Shopify Partner Directory scraper.
 *
 * Unlike Clutch there is no microdata here, no JSON-LD, and no XHR API to
 * intercept - the listing is server-rendered Tailwind markup whose class names
 * are generated and would not survive a reskin. What *is* stable is the partner
 * permalink and the shape of the text inside each card:
 *
 *   <a href="/partners/directory/partner/it-geeks">
 *   IT-Geeks
 *   5.0
 *   (5059)
 *   SALT LAKE CITY, United States
 *   Price range for services
 *   Starting from $1000
 *   Services
 *   Store build or redesign, Store migration, ... + 31 more
 *
 * So we anchor on the one thing that cannot change without breaking Shopify's
 * own routing - the /partners/directory/partner/<slug> link - walk up to the
 * nearest ancestor holding exactly one of them, and mine that block's text.
 * Every field is independently optional: a layout change degrades a record
 * instead of poisoning it.
 */

const ORIGIN = 'https://www.shopify.com';
const PARTNER_SEL = 'a[href*="/partners/directory/partner/"]';

/** Raw, still-stringy card as lifted out of the DOM. */
interface RawCard {
  slug: string;
  profileUrl: string;
  text: string;
}

/** Pull the repeating partner blocks out of the DOM. */
async function extractCards(page: Page): Promise<RawCard[]> {
  return page.evaluate((sel) => {
    const seen = new Set<string>();
    const out: Array<{ slug: string; profileUrl: string; text: string }> = [];

    for (const a of Array.from(document.querySelectorAll(sel))) {
      const href = a.getAttribute('href') || '';
      const slug = href.split('/partners/directory/partner/')[1]?.split(/[?#/]/)[0];
      if (!slug || seen.has(slug)) continue;

      // Nearest ancestor that owns exactly this one partner link and carries
      // enough text to be the card rather than the anchor itself.
      let el: HTMLElement | null = a as HTMLElement;
      let card: HTMLElement | null = null;
      for (let i = 0; i < 8 && el?.parentElement; i++) {
        el = el.parentElement;
        if (el.querySelectorAll(sel).length === 1 && (el.innerText || '').length > 80) {
          card = el;
          break;
        }
      }
      if (!card) continue;

      seen.add(slug);
      out.push({ slug, profileUrl: href, text: card.innerText || '' });
    }
    return out;
  }, PARTNER_SEL);
}

/** Shopify shouts some city names ("SALT LAKE CITY"); keep them readable. */
function titleish(s: string): string {
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_m, lead, ch) => lead + ch.toUpperCase());
}

/** "SALT LAKE CITY, United States" -> city + country. */
function splitLocation(line: string): { city?: string; region?: string; country?: string } {
  const parts = line.split(',')
    .map((s) => squish(s))
    .filter((s): s is string => Boolean(s));
  if (parts.length === 0) return {};
  const country = canonCountry(parts[parts.length - 1]);
  if (!country) return {};
  // Shopify writes "CITY, Country"; a middle segment, when present, is the
  // region as written - resolveSubdivision only understands 2-letter codes.
  return {
    city: parts.length > 1 ? titleish(parts[0]) : undefined,
    region: parts.length > 2 ? titleish(parts[1]) : undefined,
    country,
  };
}

function parseCard(card: RawCard): CompanyObservation | null {
  const lines = card.text.split('\n')
    .map((l) => squish(l))
    .filter((l): l is string => Boolean(l));
  if (lines.length === 0) return null;

  const name = lines[0];
  if (!name || name.length > 120) return null;

  /*
   * Parse the card as one flat string rather than by line index.
   *
   * With images and fonts blocked - which is how the scraper always runs - the
   * layout collapses differently and innerText merges lines that a fully
   * styled page keeps apart ("5.0" + "(5059)", the "|" divider + the city,
   * the "Services" heading + its list). Anchoring on the labels Shopify
   * writes instead of on newlines survives both renderings.
   */
  const flat = lines.join(' ').replace(/\s+/g, ' ');

  // "5.0 (5059)" - rating and review count always travel together.
  const ratingMatch = flat.match(/\b([0-5](?:\.\d)?)\s*\(\s*([\d,]+)\s*\)/);
  const rating = ratingMatch ? parseRating(ratingMatch[1]) : undefined;
  const reviewCount = ratingMatch ? parseNumber(ratingMatch[2]) : undefined;

  // Location is whatever sits between the review count and the price label.
  const afterReviews = ratingMatch
    ? flat.slice(flat.indexOf(ratingMatch[0]) + ratingMatch[0].length)
    : flat.slice(name.length);
  const priceLabel = afterReviews.search(/Price range/i);
  const locRaw = priceLabel >= 0 ? afterReviews.slice(0, priceLabel) : afterReviews;
  // Strip the leading divider glyph the card draws between rating and city.
  const locLine = squish(locRaw.replace(/^[\s|·•\-–]+/, ''));
  const loc = locLine ? splitLocation(locLine) : {};

  const startingMatch = flat.match(/Starting from\s*\$?\s*[\d,.]+/i);
  const minProjectSizeUsd = startingMatch ? parseMoney(startingMatch[0]) : undefined;

  /*
   * Services follow the capital-S "Services" heading. Match case-sensitively
   * and take the last occurrence, because "Price range for services" above it
   * contains the same word in lower case.
   */
  let services: ServiceFocus[] | undefined;
  const svcIdx = flat.lastIndexOf('Services');
  if (svcIdx >= 0) {
    const parsed = flat
      .slice(svcIdx + 'Services'.length)
      .replace(/\+\s*\d+\s*more\s*$/i, '')
      .split(',')
      .map((s) => squish(s))
      .filter((s): s is string => Boolean(s))
      .map((n) => ({ name: n }));
    if (parsed.length > 0) services = parsed;
  }

  return {
    source: 'shopify',
    sourceKey: card.slug,
    sourceUrl: card.profileUrl.startsWith('http') ? card.profileUrl : ORIGIN + card.profileUrl,
    name,
    hqCity: loc.city,
    hqRegion: loc.region,
    hqCountry: loc.country,
    rating,
    reviewCount,
    minProjectSizeUsd,
    services,
  };
}

/** `?page=N`, preserving any filters already on the URL. */
function pageUrl(base: string, pageNum: number): string {
  const u = new URL(base);
  if (pageNum > 1) u.searchParams.set('page', String(pageNum));
  else u.searchParams.delete('page');
  return u.toString();
}

export interface ShopifyScrapeOptions {
  url: string;
  maxPages?: number;
  headless?: boolean;
  /** Also open each partner's profile page to pick up their own website. */
  withProfiles?: boolean;
  /** Cap the profile pass; each profile is one extra page load. */
  maxProfiles?: number;
  /** Filled with the per-partner profile detail, keyed by slug. */
  profiles?: Map<string, ShopifyProfile>;
  /** Parallel profile fetches. Plain HTTP, so this is safe to raise a little. */
  profileConcurrency?: number;
}

/**
 * The listing never links a partner's own site - only their Shopify profile -
 * so a domain costs one extra page load each.
 *
 * On the profile, the first outbound link that is not Shopify, a social
 * network or a .myshopify.com store is the partner's website; the client
 * stores in their portfolio follow it. Checked against a sample of six, where
 * it was right every time the page rendered at all.
 */
/** The extra detail a partner's own profile page carries. */
export interface ShopifyProfile {
  website?: string;
  phone?: string;
  email?: string;
  primaryLocation?: string;
  supportedLocations?: string[];
  languages?: string[];
  priceFrom?: number;
  partnerSince?: string;
}

/** Headings that end whichever block we are reading. */
const PROFILE_HEADINGS = [
  'Contact information',
  'Primary location',
  'Supported locations',
  'Languages',
  'Price range',
  'Industries',
  'Services',
  'Reviews',
  'About',
];

/**
 * Read a partner's profile page.
 *
 * The page labels everything it shows - "Contact information", "Primary
 * location", "Supported locations" - so we read the block under each label
 * rather than guessing from link order. That is both more accurate and more
 * durable: a reskin can move these around freely as long as the words stay.
 */
/** Social and first-party hosts that are never the partner's own site. */
const NOT_A_WEBSITE = /shopify\.com|shopify\.dev|facebook|twitter|x\.com|linkedin|instagram|youtube|tiktok|apple\.com|google|myshopify/i;

/** Crude tag strip - enough to feed the same label parser the DOM text used. */
function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"');
}

/**
 * Read a partner profile over plain HTTP.
 *
 * The profile is server-rendered, so a bare GET returns the whole contact
 * block - no browser, no JS, no layout wait. That matters at directory scale:
 * rendering 1,272 profiles in a throttled browser is ~2 hours, while fetching
 * them is minutes. The browser is still what reads the *listing*, which needs
 * scrolling and lazy-loaded cards.
 */
async function fetchProfileHttp(profileUrl: string): Promise<ShopifyProfile | null> {
  let html: string;
  try {
    const res = await fetch(profileUrl, {
      headers: {
        'user-agent': config.browser.userAgent,
        'accept-language': `${config.browser.locale},en;q=0.9`,
      },
    });
    if (!res.ok) return null;
    html = await res.text();
  } catch {
    return null;
  }

  // The website is a real href, which is sturdier than reading link text.
  let website: string | undefined;
  const contactAt = html.search(/Contact information/i);
  if (contactAt >= 0) {
    for (const m of html.slice(contactAt, contactAt + 6000).matchAll(/href="(https?:\/\/[^"]+)"/g)) {
      if (!NOT_A_WEBSITE.test(m[1])) {
        website = cleanUrl(m[1]);
        break;
      }
    }
  }

  return { ...parseProfileText(htmlToText(html)), website };
}

/** Pull the labelled blocks out of a profile's text. */
function parseProfileText(text: string): ShopifyProfile {
  const lines = text.split('\n')
    .map((l) => squish(l))
    .filter((l): l is string => Boolean(l));

  const isHeading = (l: string) => PROFILE_HEADINGS.some((h) => l.toLowerCase().startsWith(h.toLowerCase()));

  /** Lines under `label`, stopping at the next known heading. */
  const block = (label: string): string[] => {
    const start = lines.findIndex((l) => l.toLowerCase().startsWith(label.toLowerCase()));
    if (start < 0) return [];
    const out: string[] = [];
    for (let i = start + 1; i < lines.length && out.length < 12; i++) {
      if (isHeading(lines[i])) break;
      out.push(lines[i]);
    }
    return out;
  };

  const contact = block('Contact information');
  const email = contact.find((l) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(l));
  const phone = contact.find((l) => /^[+\d][\d\s().-]{6,}$/.test(l));

  const priceLine = block('Price range').find((l) => /starting from/i.test(l));
  // Not line-anchored: after tag-stripping, "Partner since <Month Year>" often
  // shares a line with whatever markup sat beside it in the header.
  const since = text.match(/partner since\s+([A-Za-z]+\s+\d{4})/i);

  return {
    phone,
    email,
    primaryLocation: block('Primary location')[0],
    supportedLocations: block('Supported locations').flatMap((l) => l.split(',').map((s) => s.trim())).filter(Boolean),
    languages: block('Languages').flatMap((l) => l.split(',').map((s) => s.trim())).filter(Boolean),
    priceFrom: priceLine ? parseMoney(priceLine) : undefined,
    partnerSince: since?.[1],
  };
}

/**
 * Fetch and parse only - no database, no run record.
 *
 * Split out from scrapeShopify so the directory can be pulled straight to CSV
 * (or inspected) without a writable warehouse behind it.
 */
export async function collectShopify(
  opts: ShopifyScrapeOptions,
  onPage?: (pageNum: number, cards: number) => void,
): Promise<CompanyObservation[]> {
  const maxPages = Math.min(opts.maxPages ?? 5, config.throttle.maxPagesPerRun);
  const throttle = new Throttle();
  const session = await openSession({ source: 'shopify', headless: opts.headless });
  const observations: CompanyObservation[] = [];
  const seen = new Set<string>();

  try {
    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      await throttle.wait();
      const url = pageUrl(opts.url, pageNum);
      log.info(`page ${pageNum}/${maxPages} -> ${url}`);

      const ok = await gotoWithRetry(session.page, url, log);
      if (!ok) {
        throttle.backoff();
        log.warn(`page ${pageNum} unreachable`);
        break;
      }

      await autoScroll(session.page, 6, 300);
      await sleep(600);
      saveRaw('shopify', url, await session.page.content(), 'html');

      const cards = await extractCards(session.page);
      if (cards.length === 0) {
        log.warn(`page ${pageNum} yielded no partner cards - the markup may have changed`);
        break;
      }

      let fresh = 0;
      for (const card of cards) {
        if (seen.has(card.slug)) continue;
        seen.add(card.slug);
        const obs = parseCard(card);
        if (obs) {
          observations.push(obs);
          fresh++;
        }
      }
      onPage?.(pageNum, fresh);

      // A page that adds nothing new means we have run past the last one.
      if (fresh === 0) break;
    }

    if (opts.withProfiles) {
      const cap = Math.min(opts.maxProfiles ?? 25, observations.length);
      const workers = Math.max(1, Math.min(opts.profileConcurrency ?? 6, 12));
      log.info(`profile pass: ${cap} of ${observations.length} partners, ${workers} at a time`);

      /*
       * The one place this project runs requests in parallel, and deliberately:
       * these are plain unauthenticated GETs of public profile pages, no
       * session and no browser. Serially at the browser throttle the pass takes
       * about two hours for a full directory, which is not a sane way to read
       * 1,272 static pages. The listing crawl above stays single-threaded and
       * throttled - that is the part a site actually notices.
       */
      let cursor = 0;
      let done = 0;
      const worker = async () => {
        for (;;) {
          const i = cursor++;
          if (i >= cap) return;
          const obs = observations[i];
          if (!obs.sourceUrl) continue;

          const profile = await fetchProfileHttp(obs.sourceUrl);
          done++;
          if (done % 100 === 0) log.info(`  ...${done}/${cap} profiles`);
          if (!profile) continue;

          opts.profiles?.set(obs.sourceKey, profile);
          obs.website = profile.website ?? obs.website;
          obs.contactEmail = profile.email ?? obs.contactEmail;
          obs.phone = profile.phone ?? obs.phone;
          // The profile's price is per selected service and more precise than
          // the listing's, so it wins where both exist.
          obs.minProjectSizeUsd = profile.priceFrom ?? obs.minProjectSizeUsd;
        }
      };
      await Promise.all(Array.from({ length: workers }, worker));

      const got = observations.filter((o) => o.website).length;
      log.info(`websites found: ${got}/${cap}`);
    }

    return observations;
  } finally {
    await session.close();
  }
}

export async function scrapeShopify(opts: ShopifyScrapeOptions) {
  const maxPages = Math.min(opts.maxPages ?? 5, config.throttle.maxPagesPerRun);
  const throttle = new Throttle();
  const runHandle = startRun('shopify', 'scrape', opts.url);
  const session = await openSession({ source: 'shopify', headless: opts.headless });

  const observations: CompanyObservation[] = [];
  const seen = new Set<string>();

  try {
    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      await throttle.wait();
      const url = pageUrl(opts.url, pageNum);
      log.info(`page ${pageNum}/${maxPages} -> ${url}`);

      const ok = await gotoWithRetry(session.page, url, log);
      if (!ok) {
        throttle.backoff();
        runHandle.fail(`page ${pageNum} unreachable: ${url}`);
        break;
      }

      await autoScroll(session.page, 6, 300);
      await sleep(600);
      saveRaw('shopify', url, await session.page.content(), 'html');

      const cards = await extractCards(session.page);
      if (cards.length === 0) {
        runHandle.fail(`page ${pageNum} yielded no partner cards - the markup may have changed`);
        break;
      }

      let fresh = 0;
      for (const card of cards) {
        if (seen.has(card.slug)) continue;
        seen.add(card.slug);
        const obs = parseCard(card);
        if (obs) {
          observations.push(obs);
          fresh++;
        }
      }
      runHandle.bump({ pages: 1 });
      log.debug(`page ${pageNum}: ${cards.length} cards, ${fresh} new`);

      // A page that adds nothing new means we have run past the last one.
      if (fresh === 0) break;
    }

    const totals = ingestBatch(observations, runHandle.id);
    runHandle.bump({ items: observations.length });
    runHandle.finish();
    log.success(
      `${observations.length} partners (${totals.newCompanies} new, ${totals.updatedCompanies} updated)`,
    );
    return { runId: runHandle.id, ...totals };
  } catch (err) {
    runHandle.fail((err as Error).message);
    runHandle.finish('failed', (err as Error).message);
    throw err;
  } finally {
    await session.close();
  }
}

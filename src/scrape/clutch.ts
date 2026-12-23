import type { Page } from 'playwright';
import { config } from '../config.js';
import { logger } from '../core/logger.js';
import {
  parseRange, parseMoney, parseRating, parseNumber, parseLocation,
  canonCountry, resolveSubdivision, squish, cleanUrl,
} from '../core/normalize.js';
import type { CompanyObservation, ReviewObservation, ServiceFocus } from '../core/types.js';
import { openSession, gotoWithRetry, autoScroll, hasSession, sleep } from './browser.js';
import { Throttle } from './throttle.js';
import { saveRaw } from './cache.js';
import { ingestBatch } from '../core/ingest.js';
import { startRun } from './run.js';

const log = logger('clutch');

/**
 * Clutch directory scraper.
 *
 * Clutch marks its provider cards up with schema.org microdata plus stable
 * data attributes, which is far better than anything text-mining can do:
 *
 *   <li class="provider-list-item" id="provider-623990">
 *     <div class="provider" data-clutch-pid="623990" data-title="Goji Labs">
 *       <meta itemprop="name" content="Goji Labs">
 *       <span class="sg-rating__number"><meta itemprop="ratingValue" content="5">
 *                                       <meta itemprop="reviewCount" content="87">
 *       <div class="provider__highlights-item min-project-size">$25,000+
 *       <div class="... hourly-rate">$100 - $149 / hr
 *       <div class="... employees-count">50 - 249
 *       <div class="... location"><meta itemprop="addressCountry" content="US">
 *       <div class="provider__services-list-item-text">50% Mobile App Development
 *       <a class="website-link__item" href="https://r.clutch.co/redirect?...&u=<real site>">
 *
 * So we read the microdata first and keep a text-mining fallback for the day a
 * reskin drops a class name. Every field is independently optional - a layout
 * change degrades the record instead of poisoning it.
 */

/** Raw, still-stringy card as lifted out of the DOM. */
interface RawCard {
  pid?: string;
  slug?: string;
  profileUrl?: string;
  name?: string;
  websiteRaw?: string;
  ratingRaw?: string;
  reviewsRaw?: string;
  minProjectRaw?: string;
  hourlyRaw?: string;
  employeesRaw?: string;
  locationText?: string;
  addressLocality?: string;
  addressRegion?: string;
  addressCountry?: string;
  description?: string;
  services: string[];
  verified: boolean;
  /** Whole-card text, for the fallback parser and for debugging. */
  text: string;
}

export interface ClutchScrapeOptions {
  /** A Clutch directory or search URL, with whatever filters you applied. */
  url: string;
  maxPages?: number;
  /** Also open each profile page for reviews + full detail. Much slower. */
  withProfiles?: boolean;
  maxProfiles?: number;
  headless?: boolean;
  /**
   * Attach to a Chrome the user already has open with --remote-debugging-port.
   *
   * Listing pages are served to a launched browser without complaint, but
   * /profile/ pages answer 403 - which is where the "Visit Website" link, and
   * so every non-sponsored company's domain, actually lives. Attaching to a
   * real browser clears that, exactly as it does for Crunchbase.
   */
  attach?: string;
}

/**
 * Clutch's sponsored placements link to their ad redirector rather than to the
 * company. Those URLs carry only tracking ids - the decoded payload holds
 * decision_id / impression_id / provider_id and no destination - so there is no
 * real website in them. Better an empty column than "ppc.clutch.co" recorded as
 * 1,500 companies' domain.
 */
function externalWebsite(raw?: string): string | undefined {
  const cleaned = cleanUrl(raw);
  if (!cleaned) return undefined;
  try {
    const host = new URL(cleaned).hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'clutch.co' || host.endsWith('.clutch.co')) return undefined;
  } catch {
    return undefined;
  }
  return cleaned;
}

/**
 * Copy the caller's filters onto a rel=next link, without touching whatever
 * pagination parameter Clutch itself put there.
 */
function withOriginalFilters(nextUrl: string, originalUrl: string): string {
  try {
    const next = new URL(nextUrl);
    const original = new URL(originalUrl);
    for (const [key, value] of original.searchParams) {
      if (!next.searchParams.has(key)) next.searchParams.set(key, value);
    }
    return next.toString();
  } catch {
    return nextUrl;
  }
}

/** Hooks so a caller can record progress without this function knowing about runs. */
export interface CollectHooks {
  onPage?: (pageNum: number, cards: number, fresh: number) => void;
  onIssue?: (message: string) => void;
}

/**
 * Fetch and parse only - no database, no run record.
 *
 * Split out from scrapeClutch so the directory can be pulled straight to CSV,
 * or inspected, without a writable warehouse behind it.
 */
export async function collectClutch(
  opts: ClutchScrapeOptions,
  hooks: CollectHooks = {},
): Promise<CompanyObservation[]> {
  const maxPages = Math.min(opts.maxPages ?? 5, config.throttle.maxPagesPerRun);
  const throttle = new Throttle();

  if (!hasSession('clutch')) {
    log.warn('no saved Clutch session - continuing anonymously (directory data is public)');
  }

  const session = await openSession({
    source: 'clutch',
    headless: opts.headless,
    cdpEndpoint: opts.attach,
  });
  const seen = new Set<string>();
  const observations: CompanyObservation[] = [];

  try {
    let url: string | null = opts.url;

    for (let pageNum = 0; pageNum < maxPages && url; pageNum++) {
      await throttle.wait();

      log.info(`page ${pageNum + 1}/${maxPages} -> ${url}`);
      const ok = await gotoWithRetry(session.page, url, log);
      if (!ok) {
        throttle.backoff();
        hooks.onIssue?.(`page ${pageNum + 1} unreachable: ${url}`);
        break;
      }
      throttle.ok();

      // A directory page carries 50-80 provider cards and renders the
      // "Visit Website" link lazily, so the default 8 scroll steps leave most
      // of the page unrendered and silently cost us the domain column. Scroll
      // the whole thing before extracting.
      await autoScroll(session.page, 24, 250);
      saveRaw('clutch', url, await session.page.content());

      const { cards, nextUrl } = await extractPage(session.page);
      const fresh = cards.filter((c) => {
        const key = c.pid || c.slug;
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      log.debug(`page ${pageNum + 1}: ${cards.length} cards, ${fresh.length} new`);

      if (cards.length === 0) {
        hooks.onIssue?.(`page ${pageNum + 1} yielded no provider cards - the markup may have changed`);
        log.warn('no provider cards found; the cached HTML is in data/cache/clutch for inspection');
      }

      for (const card of fresh) {
        const obs = cardToObservation(card);
        if (obs) observations.push(obs);
      }
      hooks.onPage?.(pageNum + 1, cards.length, fresh.length);

      if (fresh.length === 0 && pageNum > 0) {
        log.info('no new providers on this page - end of results');
        break;
      }
      // Follow the site's own rel=next rather than guessing the page index -
      // it knows where the results actually end. But Clutch builds that link
      // from the bare category path, dropping whatever filters the caller put
      // in the query string, so page 2 onwards would silently widen the search.
      // Carry the original parameters across; rel=next still decides the page.
      url = nextUrl ? withOriginalFilters(nextUrl, opts.url) : null;
      if (!url) {
        log.debug('no rel=next link - last page');
        break;
      }
    }

    // Optional deep pass: profile pages carry reviews and the full description.
    if (opts.withProfiles && observations.length) {
      const limit = Math.min(opts.maxProfiles ?? 25, observations.length);
      log.info(`enriching ${limit} profile(s)`);
      for (let i = 0; i < limit; i++) {
        const obs = observations[i];
        // Sponsored cards link to the ad redirector, so sourceUrl is not always
        // a profile. Only a real /profile/ URL is worth opening.
        if (!obs.sourceUrl || !obs.sourceUrl.includes('clutch.co/profile/')) continue;
        await throttle.wait();
        try {
          const detail = await scrapeClutchProfile(session.page, obs.sourceUrl);
          if (detail) Object.assign(obs, mergeDetail(obs, detail));
          throttle.ok();
        } catch (err) {
          throttle.backoff();
          const msg = `profile ${obs.sourceUrl}: ${(err as Error).message}`;
          log.warn(msg);
          hooks.onIssue?.(msg);
        }
      }
    }

    return observations;
  } finally {
    await session.close();
  }
}

export async function scrapeClutch(opts: ClutchScrapeOptions) {
  const runHandle = startRun('clutch', 'scrape', opts.url);

  try {
    const observations = await collectClutch(opts, {
      onPage: () => runHandle.bump({ pages: 1 }),
      onIssue: (msg) => runHandle.fail(msg),
    });

    const totals = ingestBatch(observations, runHandle.id);
    runHandle.bump({
      items: totals.items,
      newCompanies: totals.newCompanies,
      updatedCompanies: totals.updatedCompanies,
    });
    runHandle.finish();

    log.success(
      `${totals.items} providers (${totals.newCompanies} new, ${totals.updatedCompanies} updated), ${totals.reviews} reviews`,
    );
    return { runId: runHandle.id, ...totals };
  } catch (err) {
    runHandle.fail((err as Error).message);
    runHandle.finish('failed', (err as Error).message);
    throw err;
  }
}

/**
 * The DOM-side lift. Runs inside the page; returns only serialisable data.
 *
 * The `chipText` helper below relies on the `__name` shim installed by
 * browser.ts - esbuild's keepNames wraps every named function in that helper,
 * which does not otherwise exist in the page context.
 */
async function extractPage(page: Page): Promise<{ cards: RawCard[]; nextUrl: string | null }> {
  return page.evaluate(() => {
    const roots = Array.from(
      document.querySelectorAll(
        'li.provider-list-item, li[id^="provider-"], .provider-row, [data-clutch-pid]',
      ),
    );

    // A .provider-row nested inside an li.provider-list-item would be counted
    // twice; keep only the outermost match.
    const outermost = roots.filter((el) => !roots.some((other) => other !== el && other.contains(el)));

    const cards: RawCard[] = [];

    for (const root of outermost) {
      const text = (root as HTMLElement).innerText || '';
      if (text.length < 30) continue;

      const holder = root.querySelector('[data-clutch-pid]') ?? root;
      const pid =
        holder.getAttribute('data-clutch-pid') ||
        (root.getAttribute('id') || '').replace(/^provider-/, '') ||
        undefined;

      const profileAnchor =
        root.querySelector('a.provider__title-link[href]') ||
        root.querySelector('h3 a[href*="/profile/"]') ||
        root.querySelector('a[href*="/profile/"]');
      const href = profileAnchor?.getAttribute('href') || '';
      const slug = (href.match(/\/profile\/([^/?#]+)/) || [])[1] || undefined;

      const name =
        holder.getAttribute('data-title') ||
        root.querySelector('meta[itemprop="name"]')?.getAttribute('content') ||
        (root.querySelector('h3.provider__title, .provider__title-link') as HTMLElement | null)?.innerText?.trim() ||
        undefined;

      const websiteAnchor =
        root.querySelector('a.website-link__item[href]') ||
        root.querySelector('a[data-link_text*="Visit Website" i][href]') ||
        root.querySelector('a[title^="Visit" i][href]') ||
        root.querySelector('a[href*="r.clutch.co/redirect"]');

      // Highlight chips: read by their semantic class, fall back to matching
      // the chip text against what the value looks like.
      const chips = Array.from(root.querySelectorAll('.provider__highlights-item, .provider__highlights > *'));
      const chipText = (cls: string, pattern: RegExp) => {
        const byClass = root.querySelector('.' + cls) as HTMLElement | null;
        if (byClass?.innerText?.trim()) return byClass.innerText.trim();
        for (const chip of chips) {
          const t = (chip as HTMLElement).innerText?.trim() || '';
          if (t && pattern.test(t)) return t;
        }
        return undefined;
      };

      // Service focus, e.g. "50% Mobile App Development".
      const services: string[] = [];
      for (const node of Array.from(root.querySelectorAll('.provider__services-list-item-text'))) {
        const t = (node as HTMLElement).innerText?.trim();
        if (t) services.push(t);
      }
      if (services.length === 0) {
        for (const node of Array.from(root.querySelectorAll('.provider__services-chart-item[data-tooltip-content]'))) {
          const t = (node.getAttribute('data-tooltip-content') || '').replace(/<[^>]*>/g, '').trim();
          if (t) services.push(t);
        }
      }

      cards.push({
        pid,
        slug,
        profileUrl: href ? new URL(href, location.origin).toString() : undefined,
        name,
        websiteRaw: websiteAnchor?.getAttribute('href') || undefined,
        ratingRaw:
          root.querySelector('meta[itemprop="ratingValue"]')?.getAttribute('content') ||
          (root.querySelector('.sg-rating__number') as HTMLElement | null)?.innerText?.trim() ||
          undefined,
        reviewsRaw:
          root.querySelector('meta[itemprop="reviewCount"]')?.getAttribute('content') ||
          (root.querySelector('.sg-rating__reviews') as HTMLElement | null)?.innerText?.trim() ||
          undefined,
        minProjectRaw: chipText('min-project-size', /^\$[\d,]+\+?$/),
        hourlyRaw:
          root.querySelector('meta[itemprop="priceRange"]')?.getAttribute('content') ||
          chipText('hourly-rate', /\/\s*hr/i),
        employeesRaw: chipText('employees-count', /^[\d,]+\s*(-|–|—|\+)/),
        // The pattern must reject money: a bare /,/ matched the min-project
        // chip "$10,000+", which then parsed as the city "$10" in the country
        // "000+". Require letters on both sides of the comma and no currency.
        locationText: chipText('location', /^[A-Za-z][^$%/]*,\s*[A-Za-z]/),
        addressLocality: root.querySelector('meta[itemprop="addressLocality"]')?.getAttribute('content') || undefined,
        addressRegion: root.querySelector('meta[itemprop="addressRegion"]')?.getAttribute('content') || undefined,
        addressCountry: root.querySelector('meta[itemprop="addressCountry"]')?.getAttribute('content') || undefined,
        description:
          (root.querySelector('.provider__description-text-more, .provider__description p') as HTMLElement | null)
            ?.innerText?.trim() || undefined,
        services,
        verified: Boolean(root.querySelector('.provider__verified-mark')) || /verified/i.test(text),
        text: text.slice(0, 4000),
      });
    }

    const nextHref =
      document.querySelector('link[rel="next"]')?.getAttribute('href') ||
      document.querySelector('a[rel="next"]')?.getAttribute('href') ||
      null;

    return {
      cards,
      nextUrl: nextHref ? new URL(nextHref, location.origin).toString() : null,
    };
  });
}

/** Turn one card into a typed observation, or null if it isn't a provider. */
function cardToObservation(card: RawCard): CompanyObservation | null {
  const name = squish(card.name);
  // Clutch's numeric provider id comes first: it is the site's own primary key
  // and present on every card, whereas the profile anchor is occasionally
  // missing on lazily-rendered rows. Keying on the slug first meant one company
  // could land twice - once as `acme`, once as `pid-12345`.
  const sourceKey = card.pid ? `pid-${card.pid}` : card.slug;
  // Without a name and a stable key it is not a usable record - dropping it
  // beats inventing a company called "See all 87 projects".
  if (!name || !sourceKey) return null;

  const text = card.text;

  const rating = parseRating(card.ratingRaw) ??
    parseRating(text.match(/\b([0-5](?:\.\d)?)\s*(?:\/\s*5|stars?)\b/i)?.[1]);

  const reviewCount = parseNumber(card.reviewsRaw) ??
    parseNumber(text.match(/([\d,]+)\s*(?:verified\s*)?reviews?/i)?.[1]);

  const hourly = parseRange(
    card.hourlyRaw?.replace(/\s*\/\s*hr\.?/i, '') ??
    text.match(/(\$?[\d,]+\s*(?:-|–|—)\s*\$?[\d,]+)\s*\/\s*hr/i)?.[1],
  );

  const minProject = parseMoney(card.minProjectRaw) ??
    parseMoney(text.match(/min(?:imum)?\.?\s*project\s*size:?\s*(\$[\d,]+\+?)/i)?.[1]);

  const employees = parseRange(card.employeesRaw);

  // Microdata location beats the visible text ("Los Angeles, CA" has no
  // country of its own). Where the microdata is absent, a trailing two-letter
  // token is a state/province, not a country - resolve it as such so the
  // country chart doesn't sprout entries called "SC" and "NY".
  const fallback = parseLocation(card.locationText);
  const subdivision = card.addressCountry ? null : resolveSubdivision(fallback.country);

  const city = squish(card.addressLocality) ?? fallback.city;
  const region = squish(card.addressRegion) ?? subdivision?.region ?? fallback.region;
  const country =
    canonCountry(card.addressCountry) ??
    subdivision?.country ??
    canonCountry(fallback.country);

  const services = parseServices(card.services);

  return {
    source: 'clutch',
    sourceKey,
    sourceUrl: card.profileUrl,
    name,
    website: externalWebsite(card.websiteRaw),
    description: squish(card.description),
    hqCity: city,
    hqRegion: region,
    hqCountry: country,
    employeesMin: employees.min,
    employeesMax: employees.max,
    rating,
    reviewCount,
    hourlyRateMin: hourly.min,
    hourlyRateMax: hourly.max,
    minProjectSizeUsd: minProject,
    services: services.length ? services : undefined,
    verified: card.verified || undefined,
    raw: { pid: card.pid, text: text.slice(0, 1500) },
  };
}

/**
 * "50% Mobile App Development" -> { name: 'Mobile App Development', pct: 50 }.
 *
 * Two bits of laundering matter here:
 *  - The card's slider collapses overflow into the label itself, yielding
 *    "UX/UI Design +1 service". Left alone that becomes its own bogus category
 *    in the dashboard, sitting next to the real "UX/UI Design".
 *  - The same list markup is reused for non-service chips ("10/10 Clients &
 *    Experience"). A percentage is what makes an entry a service allocation,
 *    so entries without one are dropped.
 */
function parseServices(raw: string[]): ServiceFocus[] {
  const map = new Map<string, ServiceFocus>();

  for (const entry of raw) {
    const cleaned = squish(entry);
    if (!cleaned) continue;

    // Percentage can lead or trail.
    const m = cleaned.match(/^(\d{1,3})\s*%\s*(.+)$/) ?? cleaned.match(/^(.+?)\s*[:\-]?\s*(\d{1,3})\s*%$/);
    if (!m) continue;

    const [a, b] = [m[1], m[2]];
    let name: string | undefined;
    let pct: number;
    if (/^\d+$/.test(a)) { pct = Number(a); name = squish(b); }
    else { name = squish(a); pct = Number(b); }

    // Strip the slider's overflow suffix: "… +3 services".
    name = squish(name?.replace(/\s*\+\s*\d+\s+services?$/i, ''));

    if (!name || name.length < 3 || name.length > 60) continue;
    if (!Number.isFinite(pct) || pct < 1 || pct > 100) continue;

    const key = name.toLowerCase();
    const prior = map.get(key);
    // Same service twice (chart span + list item) - keep the larger share.
    if (!prior || pct > (prior.pct ?? 0)) map.set(key, { name, pct });
  }

  return [...map.values()].sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0)).slice(0, 12);
}

/** Detail lifted from a single provider profile page. */
export async function scrapeClutchProfile(page: Page, url: string): Promise<Partial<CompanyObservation> | null> {
  const ok = await gotoWithRetry(page, url, log);
  if (!ok) return null;

  await autoScroll(page, 5);
  await sleep(400);
  saveRaw('clutch', url, await page.content());

  const detail = await page.evaluate(() => {
    const bodyText = document.body.innerText || '';

    const jsonLd: unknown[] = [];
    for (const node of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
      try { jsonLd.push(JSON.parse(node.textContent || '')); } catch { /* ignore */ }
    }

    // Review blocks: Clutch ids them `#review-<n>`; fall back to any container
    // holding a star rating and enough prose to be a review body.
    let reviewNodes = Array.from(document.querySelectorAll('[id^="review-"], li.provider-insight__review'));
    if (reviewNodes.length === 0) {
      reviewNodes = Array.from(document.querySelectorAll('article, section, li')).filter((el) => {
        const t = (el as HTMLElement).innerText || '';
        return t.length > 220 && t.length < 6000 && /\b[0-5]\.\d\b/.test(t);
      });
    }

    const reviews = reviewNodes.slice(0, 40).map((el) => {
      const t = (el as HTMLElement).innerText || '';
      return {
        id: el.getAttribute('id') || undefined,
        text: t.slice(0, 4000),
        title: (el.querySelector('h2,h3,h4') as HTMLElement | null)?.innerText?.trim(),
        ratingRaw:
          el.querySelector('[itemprop="ratingValue"]')?.getAttribute('content') ||
          (t.match(/\b([0-5]\.\d)\b/) || [])[1],
        dateRaw:
          el.querySelector('[itemprop="datePublished"]')?.getAttribute('content') ||
          (t.match(/([A-Z][a-z]{2,8}\.?\s+\d{1,2},?\s+20\d{2})/) || [])[1],
        budgetRaw: (t.match(/\$[\d,]+(?:\s*(?:-|–|to)\s*\$?[\d,]+)?/) || [])[0],
        lengthRaw: (t.match(/(\d+\s*(?:week|month|year)s?)/i) || [])[1],
        reviewer: (el.querySelector('[itemprop="author"]') as HTMLElement | null)?.innerText?.trim(),
        verified: /verified/i.test(t),
      };
    });

    return {
      bodyText: bodyText.slice(0, 20000),
      description:
        (document.querySelector('[itemprop="description"]') as HTMLElement | null)?.innerText?.trim() ||
        (document.querySelector('meta[name="description"]') as HTMLMetaElement | null)?.content ||
        undefined,
      websiteRaw:
        document.querySelector('a.website-link__item[href]')?.getAttribute('href') ||
        document.querySelector('a[href*="r.clutch.co/redirect"]')?.getAttribute('href') ||
        undefined,
      linkedin: (document.querySelector('a[href*="linkedin.com"]') as HTMLAnchorElement | null)?.href,
      twitter: (document.querySelector('a[href*="twitter.com"], a[href*="x.com"]') as HTMLAnchorElement | null)?.href,
      facebook: (document.querySelector('a[href*="facebook.com"]') as HTMLAnchorElement | null)?.href,
      phone:
        document.querySelector('meta[itemprop="telephone"]')?.getAttribute('content') ||
        (bodyText.match(/(\+?\d[\d\s().-]{8,18}\d)/) || [])[1],
      email: (bodyText.match(/[\w.+-]+@[\w-]+\.[\w.]{2,12}/) || [])[0],
      foundedRaw: (bodyText.match(/founded\s*:?\s*(\d{4})/i) || [])[1],
      jsonLd,
      reviews,
    };
  });

  const reviews: ReviewObservation[] = (detail.reviews || []).map((r, i) => ({
    externalId: r.id || `${url}#${i}`,
    title: squish(r.title),
    body: squish(r.text)?.slice(0, 2000),
    rating: parseRating(r.ratingRaw),
    reviewDate: r.dateRaw ? isoDate(r.dateRaw) : undefined,
    projectBudget: squish(r.budgetRaw),
    projectLength: squish(r.lengthRaw),
    reviewer: squish(r.reviewer),
    verified: r.verified,
  })).filter((r) => r.body);

  return {
    description: squish(detail.description),
    website: externalWebsite(detail.websiteRaw),
    linkedin: cleanUrl(detail.linkedin),
    twitter: cleanUrl(detail.twitter),
    facebook: cleanUrl(detail.facebook),
    contactEmail: squish(detail.email),
    phone: squish(detail.phone),
    foundedYear: detail.foundedRaw ? Number(detail.foundedRaw) : undefined,
    rating: parseRating(findInJson(detail.jsonLd, ['aggregateRating', 'ratingValue']) as string | undefined),
    reviewCount: parseNumber(findInJson(detail.jsonLd, ['aggregateRating', 'reviewCount']) as string | undefined),
    reviews: reviews.length ? reviews : undefined,
  };
}

function isoDate(raw: string): string | undefined {
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

/** Non-empty detail fields win over listing fields. */
function mergeDetail(
  base: CompanyObservation,
  detail: Partial<CompanyObservation>,
): Partial<CompanyObservation> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail)) {
    if (v == null) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    const current = (base as unknown as Record<string, unknown>)[k];
    if (current == null || current === '' || Array.isArray(v)) out[k] = v;
  }
  return out as Partial<CompanyObservation>;
}

/** Depth-first hunt for a key path anywhere inside parsed JSON-LD. */
function findInJson(input: unknown, path: string[]): unknown {
  const [head, ...rest] = path;
  const visit = (node: unknown): unknown => {
    if (node == null || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = visit(item);
        if (hit !== undefined) return hit;
      }
      return undefined;
    }
    const obj = node as Record<string, unknown>;
    if (head in obj) {
      return rest.length ? findInJson(obj[head], rest) : obj[head];
    }
    for (const value of Object.values(obj)) {
      const hit = visit(value);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  return visit(input);
}

import type { Page, Response } from 'playwright';
import { config } from '../config.js';
import { logger } from '../core/logger.js';
import {
  parseMoney, parseNumber, parseDate, parseYear, canonCountry, squish, cleanUrl,
} from '../core/normalize.js';
import type { CompanyObservation, FundingRoundObservation } from '../core/types.js';
import { openSession, gotoWithRetry, autoScroll, hasSession, sleep } from './browser.js';
import { Throttle } from './throttle.js';
import { saveRaw } from './cache.js';
import { ingestBatch } from '../core/ingest.js';
import { startRun } from './run.js';

const log = logger('crunchbase');

/**
 * Authenticated Crunchbase scraper - OPT-IN, off by default.
 *
 * Read this before enabling it. Crunchbase's terms forbid automated
 * collection, their bot detection is genuinely good, and the penalty lands on
 * the account you pay for. `cli import:crunchbase` (CSV export) gets the same
 * data with none of that exposure and is the intended default.
 *
 * Technique: instead of scraping their React DOM (which changes constantly and
 * renders numbers as formatted strings), we let the logged-in app make its own
 * calls and capture the `/v4/data/` JSON responses. That is the same payload
 * their UI renders from - typed, unformatted, and stable across redesigns.
 */

interface Captured {
  url: string;
  json: unknown;
}

export interface CrunchbaseScrapeOptions {
  /** A Crunchbase discover/search URL, or omit and pass `orgs`. */
  url?: string;
  /** Specific organisation permalinks to fetch directly. */
  orgs?: string[];
  maxPages?: number;
  headless?: boolean;
}

export async function scrapeCrunchbase(opts: CrunchbaseScrapeOptions) {
  if (!config.crunchbase.allowScrape) {
    throw new Error(
      'Crunchbase scraping is disabled. Use `npm run cli -- import:crunchbase <file.csv>` ' +
      '(no account risk), or set ALLOW_CRUNCHBASE_SCRAPE=true to override. ' +
      'See the Crunchbase section of the README first.',
    );
  }
  if (!opts.url && !opts.orgs?.length) {
    throw new Error('scrapeCrunchbase needs either a search url or a list of org permalinks');
  }
  if (!hasSession('crunchbase')) {
    throw new Error('no saved Crunchbase session - run `npm run cli -- login crunchbase` first');
  }

  const maxPages = Math.min(opts.maxPages ?? 3, config.throttle.maxPagesPerRun);
  const runHandle = startRun('crunchbase', 'scrape', opts.url ?? opts.orgs?.join(','));
  const throttle = new Throttle();
  const session = await openSession({ source: 'crunchbase', headless: opts.headless });

  const captured: Captured[] = [];
  const onResponse = async (res: Response) => {
    const url = res.url();
    if (!/\/v4\/data\//.test(url)) return;
    if (!res.ok()) return;
    try {
      const json = await res.json();
      captured.push({ url, json });
      saveRaw('crunchbase', url, JSON.stringify(json), 'json');
    } catch {
      /* non-JSON or already-consumed body */
    }
  };
  session.page.on('response', onResponse);

  const byPermalink = new Map<string, CompanyObservation>();

  try {
    if (opts.url) {
      for (let pageNum = 0; pageNum < maxPages; pageNum++) {
        await throttle.wait();
        const before = captured.length;

        if (pageNum === 0) {
          log.info(`search page 1 -> ${opts.url}`);
          const ok = await gotoWithRetry(session.page, opts.url, log);
          if (!ok) {
            throttle.backoff();
            runHandle.fail(`search page unreachable: ${opts.url}`);
            break;
          }
        } else {
          log.info(`search page ${pageNum + 1}`);
          const advanced = await clickNextPage(session.page);
          if (!advanced) {
            log.info('no next-page control - end of results');
            break;
          }
        }

        // The grid loads its rows after navigation settles.
        await session.page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
        await autoScroll(session.page, 6);
        await sleep(1_200);

        const fresh = captured.slice(before);
        const found = harvestObservations(fresh);
        for (const obs of found) {
          if (!byPermalink.has(obs.sourceKey)) byPermalink.set(obs.sourceKey, obs);
        }
        log.debug(`page ${pageNum + 1}: +${found.length} entities (${fresh.length} api responses)`);
        runHandle.bump({ pages: 1 });
        throttle.ok();

        if (found.length === 0) break;
      }
    }

    for (const permalink of opts.orgs ?? []) {
      await throttle.wait();
      const url = `https://www.crunchbase.com/organization/${permalink}`;
      const before = captured.length;
      log.info(`org -> ${permalink}`);

      const ok = await gotoWithRetry(session.page, url, log);
      if (!ok) {
        throttle.backoff();
        runHandle.fail(`org unreachable: ${permalink}`);
        continue;
      }
      await session.page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
      await autoScroll(session.page, 5);
      await sleep(1_000);

      for (const obs of harvestObservations(captured.slice(before))) {
        const prior = byPermalink.get(obs.sourceKey);
        byPermalink.set(obs.sourceKey, prior ? { ...prior, ...stripEmpty(obs) } : obs);
      }
      runHandle.bump({ pages: 1 });
      throttle.ok();
    }

    const observations = [...byPermalink.values()];
    if (observations.length === 0) {
      const msg = 'no entities captured - the session is probably expired; re-run `cli login crunchbase`';
      log.warn(msg);
      runHandle.fail(msg);
    }

    const totals = ingestBatch(observations, runHandle.id);
    runHandle.bump({
      items: totals.items,
      newCompanies: totals.newCompanies,
      updatedCompanies: totals.updatedCompanies,
    });
    runHandle.finish();

    log.success(
      `${totals.items} organisations (${totals.newCompanies} new, ${totals.updatedCompanies} updated), ${totals.rounds} rounds`,
    );
    return { runId: runHandle.id, ...totals };
  } catch (err) {
    runHandle.fail((err as Error).message);
    runHandle.finish('failed', (err as Error).message);
    throw err;
  } finally {
    session.page.off('response', onResponse);
    await session.close();
  }
}

const NEXT_SELECTORS = [
  'button[aria-label*="next" i]:not([disabled])',
  'a[aria-label*="next" i]',
  '[data-testid="next-page"]:not([disabled])',
  'button.page-button-next:not([disabled])',
  'mat-icon[aria-label*="next" i]',
];

async function clickNextPage(page: Page): Promise<boolean> {
  for (const selector of NEXT_SELECTORS) {
    const el = page.locator(selector).first();
    if (await el.count() && await el.isVisible().catch(() => false)) {
      await el.click({ timeout: 8_000 }).catch(() => {});
      return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * JSON -> observation mapping
 * ------------------------------------------------------------------ */

/**
 * Crunchbase nests entities differently per endpoint (`entities[]` on searches,
 * a bare `properties` on an entity fetch, `cards.*` on detail views). Rather
 * than special-casing each, walk the whole payload and collect every object
 * that carries an organisation identifier.
 */
function harvestObservations(captured: Captured[]): CompanyObservation[] {
  const byKey = new Map<string, CompanyObservation>();

  for (const { json } of captured) {
    for (const entity of collectEntities(json)) {
      const obs = mapEntity(entity);
      if (!obs) continue;
      const prior = byKey.get(obs.sourceKey);
      byKey.set(obs.sourceKey, prior ? { ...prior, ...stripEmpty(obs) } : obs);
    }
    // Funding rounds arrive as their own entity type; attach them by org.
    for (const [permalink, rounds] of collectRounds(json)) {
      const target = byKey.get(permalink);
      if (!target) continue;
      const merged = [...(target.fundingRounds ?? []), ...rounds];
      const seen = new Set<string>();
      target.fundingRounds = merged.filter((r) => {
        const k = r.externalId || `${r.announcedDate}|${r.roundType}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
  }
  return [...byKey.values()];
}

type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Every object in the tree that looks like an organisation entity. */
function collectEntities(root: unknown): Json[] {
  const found: Json[] = [];
  const seen = new Set<unknown>();

  const visit = (node: unknown, depth: number) => {
    if (depth > 12 || node == null || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const obj = node as Json;
    const props = isObj(obj.properties) ? obj.properties : obj;
    const identifier = isObj(props.identifier) ? props.identifier : undefined;

    // An organisation identifier has a permalink and an entity_def_id of
    // "organization" (searches sometimes omit the def id).
    if (identifier && typeof identifier.permalink === 'string') {
      const defId = String(identifier.entity_def_id ?? props.entity_def_id ?? 'organization');
      if (defId === 'organization') found.push(obj);
    }
    for (const value of Object.values(obj)) visit(value, depth + 1);
  };

  visit(root, 0);
  return found;
}

/** Funding-round entities, grouped by the org permalink they belong to. */
function collectRounds(root: unknown): Array<[string, FundingRoundObservation[]]> {
  const grouped = new Map<string, FundingRoundObservation[]>();
  const seen = new Set<unknown>();

  const visit = (node: unknown, depth: number) => {
    if (depth > 12 || node == null || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const obj = node as Json;
    const props = isObj(obj.properties) ? obj.properties : obj;
    const identifier = isObj(props.identifier) ? props.identifier : undefined;
    const defId = String(identifier?.entity_def_id ?? props.entity_def_id ?? '');

    if (defId === 'funding_round') {
      const orgIds = props.funded_organization_identifier ?? props.funded_organization;
      const org = isObj(orgIds) ? orgIds : undefined;
      const permalink = typeof org?.permalink === 'string' ? org.permalink : undefined;
      if (permalink) {
        const list = grouped.get(permalink) ?? [];
        list.push(mapRound(props));
        grouped.set(permalink, list);
      }
    }
    for (const value of Object.values(obj)) visit(value, depth + 1);
  };

  visit(root, 0);
  return [...grouped.entries()];
}

function mapEntity(entity: Json): CompanyObservation | null {
  const props = isObj(entity.properties) ? entity.properties : entity;
  const identifier = isObj(props.identifier) ? props.identifier : undefined;
  const permalink = typeof identifier?.permalink === 'string' ? identifier.permalink : undefined;
  if (!permalink) return null;

  const name = squish(
    (typeof identifier?.value === 'string' ? identifier.value : undefined) ??
    (typeof props.name === 'string' ? props.name : undefined),
  );
  if (!name) return null;

  const location = mapLocation(props.location_identifiers);
  const employees = parseEmployeeEnum(props.num_employees_enum);

  const cards = isObj(entity.cards) ? entity.cards : undefined;
  const rounds = collectRounds(cards ?? {}).flatMap(([, list]) => list);

  return {
    source: 'crunchbase',
    sourceKey: permalink,
    sourceUrl: `https://www.crunchbase.com/organization/${permalink}`,
    name,
    website: cleanUrl(valueOf(props.website) ?? valueOf(props.website_url) ?? valueOf(props.homepage_url)),
    description: squish(
      str(props.short_description) ?? str(props.description) ?? str(props.about),
    ),
    foundedYear: parseYear(valueOf(props.founded_on)),
    hqCity: location.city,
    hqRegion: location.region,
    hqCountry: canonCountry(location.country),
    employeesMin: employees.min,
    employeesMax: employees.max,
    totalFundingUsd:
      numberOf(props.funding_total, 'value_usd') ??
      numberOf(props.funding_total, 'value'),
    lastFundingType: prettyEnum(str(props.last_funding_type)),
    lastFundingDate: parseDate(valueOf(props.last_funding_at) ?? valueOf(props.last_funding_on)),
    fundingRoundsCount: parseNumber(str(props.num_funding_rounds)),
    investorsCount: parseNumber(str(props.num_investors)),
    cbRank: parseNumber(str(props.rank_org_company) ?? str(props.rank_org)),
    operatingStatus: prettyEnum(str(props.operating_status)),
    companyType: prettyEnum(str(props.company_type)),
    industries: listOfValues(props.categories ?? props.category_groups),
    linkedin: cleanUrl(valueOf(props.linkedin)),
    twitter: cleanUrl(valueOf(props.twitter)),
    facebook: cleanUrl(valueOf(props.facebook)),
    contactEmail: squish(str(props.contact_email)),
    phone: squish(str(props.phone_number)),
    fundingRounds: rounds.length ? rounds : undefined,
    raw: props,
  };
}

function mapRound(props: Json): FundingRoundObservation {
  const identifier = isObj(props.identifier) ? props.identifier : undefined;
  return {
    externalId: typeof identifier?.permalink === 'string' ? identifier.permalink : undefined,
    announcedDate: parseDate(valueOf(props.announced_on)),
    roundType: prettyEnum(str(props.investment_type) ?? str(props.funding_type)),
    amountUsd:
      numberOf(props.money_raised, 'value_usd') ??
      numberOf(props.money_raised, 'value'),
    investors: listOfValues(props.investor_identifiers),
    leadInvestors: listOfValues(props.lead_investor_identifiers),
    raw: props,
  };
}

/* --- small readers for Crunchbase's {value, value_usd, ...} wrappers --- */

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (isObj(v) && typeof v.value === 'string') return v.value;
  if (isObj(v) && typeof v.value === 'number') return String(v.value);
  return undefined;
}

function valueOf(v: unknown): string | undefined {
  if (v == null) return undefined;
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (isObj(v)) {
    for (const key of ['value', 'url', 'permalink']) {
      const candidate = v[key];
      if (typeof candidate === 'string' || typeof candidate === 'number') return String(candidate);
    }
  }
  return undefined;
}

function numberOf(v: unknown, key: string): number | undefined {
  if (isObj(v) && typeof v[key] === 'number') return v[key] as number;
  if (isObj(v) && typeof v[key] === 'string') return parseMoney(v[key] as string);
  if (typeof v === 'number') return v;
  return undefined;
}

function listOfValues(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((item) => squish(valueOf(item)))
    .filter((s): s is string => Boolean(s))
    .slice(0, 30);
}

function mapLocation(v: unknown): { city?: string; region?: string; country?: string } {
  if (!Array.isArray(v)) return {};
  const byType = new Map<string, string>();
  for (const item of v) {
    if (!isObj(item)) continue;
    const type = String(item.location_type ?? '');
    const value = squish(valueOf(item));
    if (type && value && !byType.has(type)) byType.set(type, value);
  }
  return {
    city: byType.get('city'),
    region: byType.get('region') ?? byType.get('regions'),
    country: byType.get('country'),
  };
}

/** "c_00051_c_00100" -> { min: 51, max: 100 }; "c_10001_max" -> { min: 10001 } */
function parseEmployeeEnum(v: unknown): { min?: number; max?: number } {
  const s = str(v);
  if (!s) return {};
  const m = s.match(/c_?(\d+)_(?:c_?(\d+)|max)/i);
  if (!m) {
    const single = parseNumber(s);
    return single != null ? { min: single, max: single } : {};
  }
  return {
    min: Number(m[1]),
    max: m[2] != null ? Number(m[2]) : undefined,
  };
}

/** "series_a" -> "Series A"; "for_profit" -> "For Profit" */
function prettyEnum(v?: string): string | undefined {
  if (!v) return undefined;
  return v
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => (w.length === 1 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ');
}

function stripEmpty<T extends object>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out as Partial<T>;
}

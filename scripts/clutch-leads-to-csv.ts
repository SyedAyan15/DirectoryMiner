/**
 * Clutch directory -> leads CSV: company, domain, public contact email, reviews.
 *
 *   npx tsx scripts/clutch-leads-to-csv.ts "<clutch url>" [companies] [out.csv]
 *
 * Three sources, because no single page has all of it:
 *
 *   1. the Clutch listing   - company name, and a domain for the minority of
 *                             providers whose card carries a website link
 *   2. the Clutch profile   - the remaining domains, and the review text
 *   3. the company's site   - the published contact address (info@, hello@),
 *                             which Clutch never shows
 *
 * Only addresses a company publishes on its own site are read - the generic
 * role mailboxes a business puts up to be contacted on. No personal addresses
 * are guessed, permuted or looked up anywhere else.
 */
import fs from 'node:fs';
import path from 'node:path';
import { collectClutch, scrapeClutchProfile } from '../src/scrape/clutch.js';
import { openSession, sleep } from '../src/scrape/browser.js';
import { logger } from '../src/core/logger.js';

const log = logger('clutch-leads');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
const REVIEWS_PER_COMPANY = 3;

/** Generic mailboxes a business publishes to be contacted on. */
const ROLE_PREFIX = /^(info|hello|hi|contact|enquiries|inquiries|sales|team|admin|office|support|marketing|newbusiness|new\.business)@/i;
/** Addresses that belong to tooling rather than the company. */
const NOT_A_CONTACT = /@(sentry|wixpress|example|domain|email|yourdomain|sentry\.io|\d+\.\d+)|\.(png|jpg|jpeg|gif|svg|webp|css|js)$/i;

const cell = (v: unknown) => {
  if (v == null) return '';
  const s = String(v).replace(/\s+/g, ' ').trim();
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const domainOf = (url?: string) => {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Read the contact address a company publishes on its own site.
 *
 * Homepage first, then the usual contact paths. Role mailboxes are preferred
 * over anything else found, and a match on the company's own domain is
 * preferred over a third-party one.
 */
async function findContactEmail(domain: string): Promise<string> {
  if (!domain) return '';
  const candidates: string[] = [];

  /*
   * Clutch sometimes links a landing-page subdomain (lp.digitalbrew.com)
   * rather than the company's site, and those rarely publish an address.
   * Fall back to the registrable domain when that happens.
   */
  const hosts = [domain];
  const parts = domain.split('.');
  if (parts.length > 2) {
    const root = parts.slice(-2).join('.');
    if (root !== domain) hosts.push(root);
  }

  for (const host of hosts) {
    if (candidates.some((c) => ROLE_PREFIX.test(c))) break;
    for (const suffix of ['', '/contact', '/contact-us', '/about']) {
      if (candidates.some((c) => ROLE_PREFIX.test(c))) break;
      try {
        const res = await fetch(`https://${host}${suffix}`, {
          headers: { 'user-agent': UA },
          redirect: 'follow',
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) continue;
        const html = await res.text();
        // mailto: links first - those are deliberate, published addresses.
        for (const m of html.matchAll(/mailto:([^"'?>\s]+)/gi)) candidates.push(m[1]);
        for (const m of html.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) candidates.push(m[0]);
      } catch {
        /* unreachable site, wrong TLS, timeout - just move on */
      }
      await sleep(400);
    }
  }

  const clean = [...new Set(candidates.map((c) => c.toLowerCase().trim()))].filter(
    (c) => !NOT_A_CONTACT.test(c) && c.includes('@'),
  );
  return (
    clean.find((c) => ROLE_PREFIX.test(c) && c.endsWith('@' + domain)) ??
    clean.find((c) => ROLE_PREFIX.test(c)) ??
    clean.find((c) => c.endsWith('@' + domain)) ??
    ''
  );
}

const COLS = [
  'company_name',
  'domain',
  'contact_email',
  'review_1',
  'review_2',
  'review_3',
  'clutch_profile',
] as const;

async function main() {
  const [url, countArg, outArg, reviewsArg] = process.argv.slice(2);
  if (!url) {
    log.error(
      'usage: tsx scripts/clutch-leads-to-csv.ts "<clutch url>" [companies] [out.csv] [reviews:yes|no]',
    );
    process.exitCode = 1;
    return;
  }
  const wanted = Number(countArg) || 3;
  const out = path.resolve(outArg || `data/clutch-leads-${new Date().toISOString().slice(0, 10)}.csv`);
  // Reviews are the slow half - one gated, throttled page load each. Skipping
  // them turns an hour-long run into a few minutes.
  const wantReviews = (reviewsArg ?? 'yes').toLowerCase() !== 'no';

  log.info(`listing: ${url}`);
  const providers = await collectClutch({ url, maxPages: Math.max(1, Math.ceil(wanted / 40) + 1) });
  const targets = providers.slice(0, wanted);
  log.info(`${providers.length} providers found, enriching the first ${targets.length}`);

  const rows: Array<Record<string, string>> = [];

  /*
   * Write the whole file as we go, not once at the end. A long run is likely
   * to be interrupted, and two earlier ones were - each losing everything
   * because the CSV only appeared on the final line. Rewriting a few hundred
   * rows costs nothing next to re-fetching them.
   */
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const flush = () => {
    const csv = [COLS.join(','), ...rows.map((r) => COLS.map((c) => cell(r[c])).join(','))].join('\r\n');
    fs.writeFileSync(out, '﻿' + csv, 'utf8');
  };

  /*
   * Profile pages are gated: Clutch answers 403 to a launched browser, so the
   * review pass needs a Chrome the user started with --remote-debugging-port.
   * When there isn't one, carry on without it - name, domain and email are
   * still worth having, and a missing review column is obvious in the output.
   */
  let session: Awaited<ReturnType<typeof openSession>> | null = null;
  if (wantReviews) {
    try {
      session = await openSession({ source: 'clutch', cdpEndpoint: 'http://127.0.0.1:9222' });
    } catch {
      log.warn('no debugging Chrome on :9222 - skipping reviews, collecting name/domain/email only');
    }
  } else {
    log.info('reviews disabled - name/domain/email only');
  }

  /*
   * Two passes, because the two sources have opposite constraints.
   *
   * Clutch gates /profile/ and watches the pace, so reviews are fetched one at
   * a time through the attached browser, throttled. The company websites are
   * unrelated hosts answering plain GETs, so those run in a small pool - at
   * bulk sizes that is the difference between minutes and an hour.
   */
  try {
    for (const [i, p] of targets.entries()) {
      // The listing carries a domain for only a minority of cards; the
      // profile fills in the rest.
      let domain = p.domain || domainOf(p.website);
      const reviews: string[] = [];

      if (session && p.sourceUrl?.includes('clutch.co/profile/')) {
        const detail = await scrapeClutchProfile(session.page, p.sourceUrl);
        if (detail) {
          domain = domain || domainOf(detail.website);
          for (const r of detail.reviews ?? []) {
            const text = [r.title, r.body].filter(Boolean).join(' - ');
            if (text) reviews.push(text.slice(0, 600));
            if (reviews.length >= REVIEWS_PER_COMPANY) break;
          }
        }
        if ((i + 1) % 25 === 0) log.info(`  profiles ${i + 1}/${targets.length}`);
        await sleep(4_000);
      }

      rows.push({
        company_name: p.name ?? '',
        domain,
        contact_email: '',
        review_1: reviews[0] ?? '',
        review_2: reviews[1] ?? '',
        review_3: reviews[2] ?? '',
        clutch_profile: p.sourceUrl ?? '',
      });
      if (rows.length % 10 === 0) flush();
    }
  } finally {
    await session?.close();
    flush();
  }

  // Email pass: unrelated hosts, plain GETs, so a small pool is fine.
  const EMAIL_WORKERS = 6;
  let cursor = 0;
  let done = 0;
  const emailWorker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= rows.length) return;
      rows[i].contact_email = await findContactEmail(rows[i].domain);
      done++;
      if (done % 25 === 0) {
        log.info(`  emails ${done}/${rows.length}`);
        flush();
      }
    }
  };
  log.info(`email pass: ${rows.length} companies, ${EMAIL_WORKERS} at a time`);
  await Promise.all(Array.from({ length: EMAIL_WORKERS }, emailWorker));
  flush();

  log.success(
    `${rows.length} companies -> ${out}  ` +
      `(domains ${rows.filter((r) => r.domain).length}, emails ${rows.filter((r) => r.contact_email).length}, ` +
      `with a review ${rows.filter((r) => r.review_1).length})`,
  );
}

main().catch((err) => {
  log.error((err as Error).message);
  process.exitCode = 1;
});

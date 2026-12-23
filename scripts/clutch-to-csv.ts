/**
 * Scrape a Clutch directory straight to a CSV file.
 *
 * Deliberately bypasses the SQLite warehouse: no init, no ingest, no run
 * record. Useful when you only want the list, or when the database is
 * unavailable.
 *
 *   npx tsx scripts/clutch-to-csv.ts "<directory url>" [pages] [out.csv]
 */
import fs from 'node:fs';
import path from 'node:path';
import { collectClutch } from '../src/scrape/clutch.js';
import { logger } from '../src/core/logger.js';

const log = logger('clutch-csv');

const COLUMNS = [
  'name',
  'domain',
  'website',
  'rating',
  'review_count',
  'hourly_rate_min',
  'hourly_rate_max',
  'min_project_size_usd',
  'employees_min',
  'employees_max',
  'hq_city',
  'hq_region',
  'hq_country',
  'services',
  'verified',
  'profile_url',
  'slug',
] as const;

/** Bare host, which is what the warehouse matches companies on. */
const domainOf = (url?: string) => {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

const cell = (v: unknown) => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function main() {
  const [url, pagesArg, profilesArg, outArg, attachArg] = process.argv.slice(2);
  if (!url) {
    log.error('usage: tsx scripts/clutch-to-csv.ts "<directory url>" [pages] [profiles] [out.csv] [cdp-endpoint]');
    process.exitCode = 1;
    return;
  }

  const maxPages = Number(pagesArg) || 5;
  const out = outArg
    ? path.resolve(outArg)
    : path.resolve('data', `clutch-${new Date().toISOString().slice(0, 10)}.csv`);

  // Profiles cost one page load each and need an attached browser: Clutch
  // answers 403 to a launched one on /profile/ pages.
  const maxProfiles = Number(profilesArg) || 0;
  const attach = maxProfiles > 0 ? (attachArg || 'http://127.0.0.1:9222') : undefined;

  const rows = await collectClutch(
    { url, maxPages, withProfiles: maxProfiles > 0, maxProfiles, attach },
    { onPage: (pageNum, cards, fresh) => log.debug(`page ${pageNum}: ${cards} cards, ${fresh} new`) },
  );

  const csv = [
    COLUMNS.join(','),
    ...rows.map((r) =>
      [
        cell(r.name),
        cell(r.domain ?? domainOf(r.website)),
        cell(r.website),
        cell(r.rating),
        cell(r.reviewCount),
        cell(r.hourlyRateMin),
        cell(r.hourlyRateMax),
        cell(r.minProjectSizeUsd),
        cell(r.employeesMin),
        cell(r.employeesMax),
        cell(r.hqCity),
        cell(r.hqRegion),
        cell(r.hqCountry),
        // Clutch publishes a focus percentage per service; keep it inline.
        cell(r.services?.map((s) => (s.pct != null ? `${s.name} ${s.pct}%` : s.name)).join('; ')),
        cell(r.verified),
        cell(r.sourceUrl),
        cell(r.sourceKey),
      ].join(','),
    ),
  ].join('\r\n');

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // BOM so Excel reads the UTF-8 company names correctly.
  fs.writeFileSync(out, '﻿' + csv, 'utf8');
  log.success(`${rows.length} providers -> ${out}`);
}

main().catch((err) => {
  log.error((err as Error).message);
  process.exitCode = 1;
});

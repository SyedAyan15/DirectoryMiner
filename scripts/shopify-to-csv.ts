/**
 * Scrape the Shopify Partner Directory straight to a CSV file.
 *
 * Deliberately bypasses the SQLite warehouse: no init, no ingest, no run
 * record. Useful when you only want the list, or when the database is
 * unavailable.
 *
 *   npx tsx scripts/shopify-to-csv.ts "<directory url>" [pages] [out.csv]
 */
import fs from 'node:fs';
import path from 'node:path';
import { collectShopify, type ShopifyProfile } from '../src/scrape/shopify.js';
import { logger } from '../src/core/logger.js';

const log = logger('shopify-csv');

const COLUMNS = [
  'name',
  'domain',
  'website',
  'rating',
  'review_count',
  'min_project_size_usd',
  'hq_city',
  'hq_region',
  'hq_country',
  'services',
  'phone',
  'email',
  'supported_locations',
  'languages',
  'partner_since',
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
  const [url, pagesArg, profilesArg, outArg] = process.argv.slice(2);
  if (!url) {
    log.error('usage: tsx scripts/shopify-to-csv.ts "<directory url>" [pages] [profiles] [out.csv]');
    process.exitCode = 1;
    return;
  }

  const maxPages = Number(pagesArg) || 5;
  const out = outArg
    ? path.resolve(outArg)
    : path.resolve('data', `shopify-partners-${new Date().toISOString().slice(0, 10)}.csv`);

  // Profiles cost one page load each, so they are opt-in via the arg.
  const maxProfiles = Number(profilesArg) || 0;

  const profiles = new Map<string, ShopifyProfile>();
  const rows = await collectShopify(
    { url, maxPages, withProfiles: maxProfiles > 0, maxProfiles, profiles },
    (pageNum, fresh) => log.debug(`page ${pageNum}: +${fresh}`),
  );

  const csv = [
    COLUMNS.join(','),
    ...rows.map((r) =>
      [
        cell(r.name),
        cell(domainOf(r.website)),
        cell(r.website),
        cell(r.rating),
        cell(r.reviewCount),
        cell(r.minProjectSizeUsd),
        cell(r.hqCity),
        cell(r.hqRegion),
        cell(r.hqCountry),
        cell(r.services?.map((s) => s.name).join('; ')),
        cell(profiles.get(r.sourceKey)?.phone),
        cell(profiles.get(r.sourceKey)?.email),
        cell(profiles.get(r.sourceKey)?.supportedLocations?.join('; ')),
        cell(profiles.get(r.sourceKey)?.languages?.join('; ')),
        cell(profiles.get(r.sourceKey)?.partnerSince),
        cell(r.sourceUrl),
        cell(r.sourceKey),
      ].join(','),
    ),
  ].join('\r\n');

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // BOM so Excel reads the UTF-8 company names correctly.
  fs.writeFileSync(out, '﻿' + csv, 'utf8');
  log.success(`${rows.length} partners -> ${out}`);
}

main().catch((err) => {
  log.error((err as Error).message);
  process.exitCode = 1;
});

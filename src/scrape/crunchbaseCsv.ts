import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import { logger } from '../core/logger.js';
import {
  parseMoney, parseNumber, parseRange, parseYear, parseDate,
  parseLocation, canonCountry, splitList, squish, cleanUrl,
} from '../core/normalize.js';
import type { CompanyObservation, FundingRoundObservation } from '../core/types.js';
import { ingestBatch } from '../core/ingest.js';
import { startRun } from './run.js';

const log = logger('cb-csv');

/**
 * Crunchbase CSV export importer - the recommended Crunchbase path.
 *
 * Crunchbase's terms forbid automated collection and their bot detection is
 * good, so the account you pay for is the thing at risk. A Pro/Enterprise plan
 * already lets you export a saved search to CSV, which is the *same data* with
 * zero detection risk. This maps those exports into the warehouse.
 *
 * Column names differ between plans, export types and years, so headers are
 * matched by a normalised alias table rather than exact strings, and anything
 * unrecognised is preserved in `raw` for later re-mapping.
 */

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Candidate headers per field, in priority order (first present wins). */
const FIELD_ALIASES: Record<string, string[]> = {
  name: ['organizationname', 'companyname', 'name', 'organization'],
  cbUrl: ['organizationnameurl', 'crunchbaseurl', 'cburl', 'url', 'organizationurl'],
  description: ['fulldescription', 'description', 'shortdescription', 'about'],
  website: ['website', 'websiteurl', 'domain', 'homepage'],
  location: ['headquarterslocation', 'headquarters', 'location', 'hqlocation'],
  foundedDate: ['foundeddate', 'founded', 'foundedon', 'yearfounded'],
  employees: ['numberofemployees', 'employees', 'employeecount', 'companysize', 'headcount'],
  industries: ['industries', 'categories', 'categorygroups', 'industrygroups', 'tags'],
  operatingStatus: ['operatingstatus', 'status'],
  companyType: ['companytype', 'type', 'organizationtype'],
  // USD-normalised columns first - Crunchbase ships both and mixing currencies
  // would silently corrupt every funding aggregate on the dashboard.
  totalFunding: [
    'totalfundingamountcurrencyinusd', 'totalfundingamountinusd',
    'totalfundingusd', 'totalfundingamount', 'totalfunding',
  ],
  lastFundingAmount: [
    'lastfundingamountcurrencyinusd', 'lastfundingamountinusd',
    'lastfundingamount',
  ],
  lastFundingType: ['lastfundingtype', 'lastequityfundingtype', 'fundingtype'],
  lastFundingDate: ['lastfundingdate'],
  fundingRounds: ['numberoffundingrounds', 'fundingrounds'],
  investors: ['numberofinvestors', 'investors', 'numberofinvestments'],
  cbRank: ['cbrankcompany', 'cbrankorganization', 'cbrank', 'rank'],
  linkedin: ['linkedin', 'linkedinurl'],
  twitter: ['twitter', 'twitterurl', 'x'],
  facebook: ['facebook', 'facebookurl'],
  email: ['contactemail', 'email', 'emailaddress'],
  phone: ['phonenumber', 'phone', 'telephone'],
  revenueRange: ['estimatedrevenuerange', 'revenuerange', 'revenue'],
  ipoStatus: ['ipostatus'],
};

/** Funding-rounds export has its own shape. */
const ROUND_ALIASES: Record<string, string[]> = {
  org: ['organizationname', 'companyname', 'organization'],
  orgUrl: ['organizationnameurl', 'organizationurl'],
  transactionName: ['transactionname', 'name'],
  announcedDate: ['announceddate', 'date'],
  fundingType: ['fundingtype', 'transactiontype', 'roundtype'],
  amount: [
    'moneyraisedcurrencyinusd', 'moneyraisedinusd', 'moneyraised',
    'amountraisedcurrencyinusd', 'amountraised', 'fundingamount',
  ],
  investors: ['investornames', 'investors'],
  leadInvestors: ['leadinvestors', 'leadinvestornames'],
  orgWebsite: ['organizationwebsite', 'website'],
  orgLocation: ['organizationlocation', 'headquarterslocation'],
};

type Row = Record<string, string>;

function buildIndex(headers: string[], aliases: Record<string, string[]>) {
  const normalized = new Map<string, string>();
  for (const h of headers) normalized.set(norm(h), h);

  const index: Record<string, string | undefined> = {};
  for (const [field, candidates] of Object.entries(aliases)) {
    for (const candidate of candidates) {
      const hit = normalized.get(candidate);
      if (hit) { index[field] = hit; break; }
    }
  }
  return index;
}

const pick = (row: Row, header?: string) =>
  header ? squish(row[header]) : undefined;

function readCsv(file: string): Row[] {
  let text = fs.readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  return parse(text, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
    trim: true,
    bom: true,
  }) as Row[];
}

export interface ImportResult {
  runId: number;
  file: string;
  kind: 'companies' | 'rounds';
  rows: number;
  items: number;
  newCompanies: number;
  updatedCompanies: number;
  skipped: number;
}

/** Detect which export this file is and route it. */
export function importCrunchbaseCsv(file: string): ImportResult {
  const rows = readCsv(file);
  if (rows.length === 0) throw new Error(`${file} has no data rows`);

  const headers = Object.keys(rows[0]);
  const normalized = new Set(headers.map(norm));

  const looksLikeRounds =
    (normalized.has('announceddate') || normalized.has('date')) &&
    (normalized.has('fundingtype') || normalized.has('transactiontype') ||
     normalized.has('transactionname') || normalized.has('moneyraised'));

  return looksLikeRounds
    ? importRounds(file, rows, headers)
    : importCompanies(file, rows, headers);
}

function importCompanies(file: string, rows: Row[], headers: string[]): ImportResult {
  const idx = buildIndex(headers, FIELD_ALIASES);
  if (!idx.name) {
    throw new Error(
      `${path.basename(file)}: no organization-name column found. Headers seen: ${headers.slice(0, 12).join(', ')}`,
    );
  }

  const runHandle = startRun('crunchbase', 'import', path.basename(file));
  const known = new Set(Object.values(idx).filter(Boolean) as string[]);
  const observations: CompanyObservation[] = [];
  let skipped = 0;

  for (const row of rows) {
    const name = pick(row, idx.name);
    if (!name) { skipped++; continue; }

    const cbUrl = pick(row, idx.cbUrl);
    const location = parseLocation(pick(row, idx.location));
    const employees = parseRange(pick(row, idx.employees));

    // Everything we didn't map, kept verbatim.
    const raw: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (!known.has(k) && squish(v)) raw[k] = v;
    }

    observations.push({
      source: 'crunchbase',
      sourceKey: permalinkFrom(cbUrl, name),
      sourceUrl: cbUrl,
      name,
      website: cleanUrl(pick(row, idx.website)),
      description: pick(row, idx.description),
      foundedYear: parseYear(pick(row, idx.foundedDate)),
      hqCity: location.city,
      hqRegion: location.region,
      hqCountry: canonCountry(location.country),
      employeesMin: employees.min,
      employeesMax: employees.max,
      totalFundingUsd: parseMoney(pick(row, idx.totalFunding)),
      lastFundingType: pick(row, idx.lastFundingType),
      lastFundingDate: parseDate(pick(row, idx.lastFundingDate)),
      fundingRoundsCount: parseNumber(pick(row, idx.fundingRounds)),
      investorsCount: parseNumber(pick(row, idx.investors)),
      cbRank: parseNumber(pick(row, idx.cbRank)),
      operatingStatus: pick(row, idx.operatingStatus),
      companyType: pick(row, idx.companyType),
      industries: splitList(pick(row, idx.industries)),
      linkedin: cleanUrl(pick(row, idx.linkedin)),
      twitter: cleanUrl(pick(row, idx.twitter)),
      facebook: cleanUrl(pick(row, idx.facebook)),
      contactEmail: pick(row, idx.email),
      phone: pick(row, idx.phone),
      raw: Object.keys(raw).length ? raw : undefined,
    });
  }

  const totals = ingestBatch(observations, runHandle.id);
  runHandle.bump({
    pages: 1,
    items: totals.items,
    newCompanies: totals.newCompanies,
    updatedCompanies: totals.updatedCompanies,
  });
  if (skipped) runHandle.fail(`${skipped} rows skipped (no organization name)`);
  runHandle.finish();

  log.success(
    `${path.basename(file)}: ${totals.items} companies (${totals.newCompanies} new, ${totals.updatedCompanies} updated)${skipped ? `, ${skipped} skipped` : ''}`,
  );

  return {
    runId: runHandle.id, file, kind: 'companies', rows: rows.length,
    items: totals.items, newCompanies: totals.newCompanies,
    updatedCompanies: totals.updatedCompanies, skipped,
  };
}

function importRounds(file: string, rows: Row[], headers: string[]): ImportResult {
  const idx = buildIndex(headers, ROUND_ALIASES);
  if (!idx.org) {
    throw new Error(`${path.basename(file)}: no organization column in funding-rounds export`);
  }

  const runHandle = startRun('crunchbase', 'import', path.basename(file));

  // Group rounds under one observation per organisation so ingest resolves the
  // company once and attaches the whole funding history.
  const byOrg = new Map<string, { obs: CompanyObservation; rounds: FundingRoundObservation[] }>();
  let skipped = 0;

  for (const row of rows) {
    const org = pick(row, idx.org);
    if (!org) { skipped++; continue; }

    const orgUrl = pick(row, idx.orgUrl);
    const key = permalinkFrom(orgUrl, org);

    if (!byOrg.has(key)) {
      const location = parseLocation(pick(row, idx.orgLocation));
      byOrg.set(key, {
        obs: {
          source: 'crunchbase',
          sourceKey: key,
          sourceUrl: orgUrl,
          name: org,
          website: cleanUrl(pick(row, idx.orgWebsite)),
          hqCity: location.city,
          hqRegion: location.region,
          hqCountry: canonCountry(location.country),
        },
        rounds: [],
      });
    }

    const announced = parseDate(pick(row, idx.announcedDate));
    const roundType = pick(row, idx.fundingType);
    byOrg.get(key)!.rounds.push({
      externalId: pick(row, idx.transactionName) || `${announced || ''}|${roundType || ''}`,
      announcedDate: announced,
      roundType,
      amountUsd: parseMoney(pick(row, idx.amount)),
      investors: splitList(pick(row, idx.investors)),
      leadInvestors: splitList(pick(row, idx.leadInvestors)),
    });
  }

  const observations: CompanyObservation[] = [];
  for (const { obs, rounds } of byOrg.values()) {
    rounds.sort((a, b) => (a.announcedDate || '').localeCompare(b.announcedDate || ''));
    const withAmount = rounds.filter((r) => r.amountUsd != null);
    const last = rounds[rounds.length - 1];

    observations.push({
      ...obs,
      fundingRounds: rounds,
      fundingRoundsCount: rounds.length,
      totalFundingUsd: withAmount.length
        ? withAmount.reduce((sum, r) => sum + (r.amountUsd || 0), 0)
        : undefined,
      lastFundingDate: last?.announcedDate,
      lastFundingType: last?.roundType,
    });
  }

  const totals = ingestBatch(observations, runHandle.id);
  runHandle.bump({
    pages: 1,
    items: totals.items,
    newCompanies: totals.newCompanies,
    updatedCompanies: totals.updatedCompanies,
  });
  if (skipped) runHandle.fail(`${skipped} rows skipped (no organization)`);
  runHandle.finish();

  log.success(
    `${path.basename(file)}: ${totals.rounds} rounds across ${totals.items} organisations`,
  );

  return {
    runId: runHandle.id, file, kind: 'rounds', rows: rows.length,
    items: totals.items, newCompanies: totals.newCompanies,
    updatedCompanies: totals.updatedCompanies, skipped,
  };
}

/** `.../organization/acme-software` -> `acme-software`; else a name slug. */
function permalinkFrom(cbUrl: string | undefined, name: string): string {
  if (cbUrl) {
    const m = cbUrl.match(/\/organization\/([^/?#]+)/);
    if (m) return m[1];
  }
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Import every CSV in a directory (defaults to data/imports). */
export function importDirectory(dir: string): ImportResult[] {
  if (!fs.existsSync(dir)) throw new Error(`import directory not found: ${dir}`);
  const files = fs.readdirSync(dir).filter((f) => /\.csv$/i.test(f));
  if (files.length === 0) {
    log.warn(`no CSV files in ${dir}`);
    return [];
  }
  const results: ImportResult[] = [];
  for (const f of files) {
    try {
      results.push(importCrunchbaseCsv(path.join(dir, f)));
    } catch (err) {
      log.error(`${f}: ${(err as Error).message}`);
    }
  }
  return results;
}

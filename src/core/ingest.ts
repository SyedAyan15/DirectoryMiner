import { all, get, run, tx, nowIso } from '../db/index.js';
import type { Source } from '../config.js';
import { findMatch, findDuplicatePairs } from './resolve.js';
import { canonCountry, extractDomain, cleanUrl, normalizeName, squish } from './normalize.js';
import type { CompanyObservation, ReviewObservation, FundingRoundObservation } from './types.js';
import { logger } from './logger.js';

const log = logger('ingest');

/**
 * Field-level merge precedence. Each source is authoritative for what it
 * actually knows: Crunchbase owns funding and firmographics, Clutch owns
 * ratings, reviews and rate cards. For shared fields the more specific source
 * wins, and a present value never loses to an absent one.
 */
const AUTHORITY: Record<string, Source[]> = {
  // Crunchbase-authoritative
  founded_year: ['crunchbase', 'clutch'],
  total_funding_usd: ['crunchbase'],
  last_funding_type: ['crunchbase'],
  last_funding_date: ['crunchbase'],
  funding_rounds_count: ['crunchbase'],
  investors_count: ['crunchbase'],
  cb_rank: ['crunchbase'],
  operating_status: ['crunchbase'],
  company_type: ['crunchbase'],
  industries_json: ['crunchbase', 'clutch'],
  description: ['crunchbase', 'clutch'],

  // Clutch-authoritative
  rating: ['clutch', 'shopify'],
  review_count: ['clutch', 'shopify'],
  hourly_rate_min: ['clutch'],
  hourly_rate_max: ['clutch'],
  min_project_size_usd: ['clutch', 'shopify'],
  services_json: ['clutch', 'shopify'],
  verified: ['clutch'],
  tagline: ['clutch', 'crunchbase'],

  // Either; first non-null wins with Crunchbase preferred for firmographics.
  employees_min: ['crunchbase', 'clutch'],
  employees_max: ['crunchbase', 'clutch'],
  hq_city: ['crunchbase', 'clutch'],
  hq_region: ['crunchbase', 'clutch'],
  hq_country: ['crunchbase', 'clutch'],
  website: ['crunchbase', 'clutch'],
  linkedin: ['crunchbase', 'clutch'],
  twitter: ['crunchbase', 'clutch'],
  facebook: ['crunchbase', 'clutch'],
  contact_email: ['crunchbase', 'clutch'],
  phone: ['clutch', 'crunchbase'],
};

export interface IngestResult {
  companyId: number;
  created: boolean;
  matchedBy: string;
}

export interface IngestTotals {
  items: number;
  newCompanies: number;
  updatedCompanies: number;
  reviews: number;
  rounds: number;
}

/** Upsert a batch of observations. Runs in one transaction per batch. */
export function ingestBatch(
  observations: CompanyObservation[],
  runId?: number,
): IngestTotals {
  const totals: IngestTotals = {
    items: 0, newCompanies: 0, updatedCompanies: 0, reviews: 0, rounds: 0,
  };

  tx(() => {
    for (const obs of observations) {
      try {
        const result = ingestOne(obs, runId);
        totals.items++;
        if (result.created) totals.newCompanies++;
        else totals.updatedCompanies++;
        totals.reviews += obs.reviews?.length ?? 0;
        totals.rounds += obs.fundingRounds?.length ?? 0;
      } catch (err) {
        log.warn(`failed to ingest "${obs.name}": ${(err as Error).message}`);
      }
    }
  });

  return totals;
}

export function ingestOne(obs: CompanyObservation, runId?: number): IngestResult {
  const name = squish(obs.name);
  if (!name) throw new Error('observation has no name');

  const ts = nowIso();
  const domain = extractDomain(obs.website);
  const website = cleanUrl(obs.website);
  const country = canonCountry(obs.hqCountry);

  // Existing record for this exact source key short-circuits resolution.
  const existingSource = get<{ company_id: number }>(
    'SELECT company_id FROM source_records WHERE source = ? AND source_key = ?',
    [obs.source, obs.sourceKey],
  );

  let companyId: number;
  let created = false;
  let matchedBy = 'source-key';

  if (existingSource) {
    companyId = existingSource.company_id;
  } else {
    const match = findMatch({ ...obs, hqCountry: country });
    if (match) {
      companyId = match.companyId;
      matchedBy = match.confidence;
    } else {
      const res = run(
        `INSERT INTO companies
           (canonical_name, normalized_name, domain, first_seen, last_seen, sources_json)
         VALUES (?, ?, ?, ?, ?, '[]')`,
        [name, normalizeName(name), domain ?? null, ts, ts],
      );
      companyId = Number(res.lastInsertRowid);
      created = true;
      matchedBy = 'new';
    }
  }

  applyObservation(companyId, obs, { name, domain, website, country, ts });

  run(
    `INSERT INTO source_records (company_id, source, source_key, url, payload_json, run_id, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source, source_key) DO UPDATE SET
       company_id   = excluded.company_id,
       url          = excluded.url,
       payload_json = excluded.payload_json,
       run_id       = excluded.run_id,
       fetched_at   = excluded.fetched_at`,
    [companyId, obs.source, obs.sourceKey, obs.sourceUrl ?? null,
     JSON.stringify(obs), runId ?? null, ts],
  );

  for (const review of obs.reviews ?? []) insertReview(companyId, obs.source, review, ts);
  for (const round of obs.fundingRounds ?? []) insertRound(companyId, obs.source, round, ts);

  return { companyId, created, matchedBy };
}

interface Derived {
  name: string;
  domain?: string;
  website?: string;
  country?: string;
  ts: string;
}

/**
 * Write the observation's fields onto the company row, honouring AUTHORITY.
 * A column is overwritten only when the incoming source outranks whichever
 * source last wrote it, or when the column is currently empty.
 */
function applyObservation(companyId: number, obs: CompanyObservation, d: Derived) {
  const current = get<Record<string, unknown>>(
    'SELECT * FROM companies WHERE id = ?',
    [companyId],
  );
  if (!current) throw new Error(`company ${companyId} vanished mid-ingest`);

  const provenance: Record<string, Source> = JSON.parse(
    (current.provenance_json as string) || '{}',
  );

  const incoming: Record<string, unknown> = {
    canonical_name: d.name,
    normalized_name: normalizeName(d.name),
    domain: d.domain,
    website: d.website,
    description: squish(obs.description),
    tagline: squish(obs.tagline),
    founded_year: obs.foundedYear,
    hq_city: squish(obs.hqCity),
    hq_region: squish(obs.hqRegion),
    hq_country: d.country,
    employees_min: obs.employeesMin,
    employees_max: obs.employeesMax,
    total_funding_usd: obs.totalFundingUsd,
    last_funding_type: squish(obs.lastFundingType),
    last_funding_date: obs.lastFundingDate,
    funding_rounds_count: obs.fundingRoundsCount,
    investors_count: obs.investorsCount,
    cb_rank: obs.cbRank,
    operating_status: squish(obs.operatingStatus),
    company_type: squish(obs.companyType),
    industries_json: obs.industries?.length ? JSON.stringify(obs.industries) : undefined,
    rating: obs.rating,
    review_count: obs.reviewCount,
    hourly_rate_min: obs.hourlyRateMin,
    hourly_rate_max: obs.hourlyRateMax,
    min_project_size_usd: obs.minProjectSizeUsd,
    services_json: obs.services?.length ? JSON.stringify(obs.services) : undefined,
    verified: obs.verified == null ? undefined : obs.verified ? 1 : 0,
    linkedin: cleanUrl(obs.linkedin),
    twitter: cleanUrl(obs.twitter),
    facebook: cleanUrl(obs.facebook),
    contact_email: squish(obs.contactEmail),
    phone: squish(obs.phone),
  };

  const sets: string[] = [];
  const params: unknown[] = [];

  for (const [column, value] of Object.entries(incoming)) {
    if (value == null || value === '') continue;

    // canonical_name / normalized_name / domain are identity, not attributes:
    // only fill when empty so a fuzzy match can't rename an existing company.
    if (column === 'canonical_name' || column === 'normalized_name' || column === 'domain') {
      if (current[column] != null && current[column] !== '') continue;
    } else if (current[column] != null && current[column] !== '') {
      const ranking = AUTHORITY[column];
      if (ranking) {
        const owner = provenance[column];
        // A source not in the ranking never overwrites a ranked source's value.
        const incomingRank = ranking.indexOf(obs.source);
        if (incomingRank === -1) continue;
        if (owner) {
          const ownerRank = ranking.indexOf(owner);
          // Same source refreshes its own value; a weaker source does not.
          if (ownerRank !== -1 && incomingRank > ownerRank) continue;
        }
      }
    }

    sets.push(`${column} = ?`);
    params.push(value);
    provenance[column] = obs.source;
  }

  const sources: Source[] = JSON.parse((current.sources_json as string) || '[]');
  if (!sources.includes(obs.source)) sources.push(obs.source);

  sets.push('sources_json = ?', 'provenance_json = ?', 'last_seen = ?');
  params.push(JSON.stringify(sources.sort()), JSON.stringify(provenance), d.ts);
  params.push(companyId);

  run(`UPDATE companies SET ${sets.join(', ')} WHERE id = ?`, params);
}

function insertReview(companyId: number, source: Source, r: ReviewObservation, ts: string) {
  const externalId = r.externalId
    ?? `${(r.reviewer || '').slice(0, 40)}|${r.reviewDate || ''}|${(r.title || '').slice(0, 60)}`;
  run(
    `INSERT INTO reviews
       (company_id, source, external_id, reviewer, reviewer_role, reviewer_company,
        title, body, rating, review_date, project_budget, project_length, verified,
        payload_json, fetched_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(source, company_id, external_id) DO UPDATE SET
       body = excluded.body, rating = excluded.rating,
       payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`,
    [companyId, source, externalId, squish(r.reviewer) ?? null,
     squish(r.reviewerRole) ?? null, squish(r.reviewerCompany) ?? null,
     squish(r.title) ?? null, squish(r.body) ?? null, r.rating ?? null,
     r.reviewDate ?? null, squish(r.projectBudget) ?? null,
     squish(r.projectLength) ?? null, r.verified == null ? null : r.verified ? 1 : 0,
     JSON.stringify(r), ts],
  );
}

function insertRound(companyId: number, source: Source, f: FundingRoundObservation, ts: string) {
  const externalId = f.externalId ?? `${f.announcedDate || ''}|${f.roundType || ''}`;
  run(
    `INSERT INTO funding_rounds
       (company_id, source, external_id, announced_date, round_type, amount_usd,
        investors_json, lead_investors_json, payload_json, fetched_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(source, company_id, external_id) DO UPDATE SET
       amount_usd = excluded.amount_usd,
       investors_json = excluded.investors_json,
       payload_json = excluded.payload_json,
       fetched_at = excluded.fetched_at`,
    [companyId, source, externalId, f.announcedDate ?? null,
     squish(f.roundType) ?? null, f.amountUsd ?? null,
     f.investors?.length ? JSON.stringify(f.investors) : null,
     f.leadInvestors?.length ? JSON.stringify(f.leadInvestors) : null,
     JSON.stringify(f), ts],
  );
}

/** Merge `drop` into `keep`: re-point children, fill blanks, delete the dupe. */
export function mergeCompanies(keep: number, drop: number) {
  if (keep === drop) return;
  const a = get<Record<string, unknown>>('SELECT * FROM companies WHERE id = ?', [keep]);
  const b = get<Record<string, unknown>>('SELECT * FROM companies WHERE id = ?', [drop]);
  if (!a || !b) return;

  const fillable = Object.keys(a).filter(
    (k) => !['id', 'first_seen', 'last_seen', 'sources_json', 'provenance_json'].includes(k),
  );
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const col of fillable) {
    if ((a[col] == null || a[col] === '') && b[col] != null && b[col] !== '') {
      sets.push(`${col} = ?`);
      params.push(b[col]);
    }
  }

  const sourcesA: Source[] = JSON.parse((a.sources_json as string) || '[]');
  const sourcesB: Source[] = JSON.parse((b.sources_json as string) || '[]');
  const merged = [...new Set([...sourcesA, ...sourcesB])].sort();
  sets.push('sources_json = ?');
  params.push(JSON.stringify(merged));
  params.push(keep);

  run(`UPDATE companies SET ${sets.join(', ')} WHERE id = ?`, params);

  // Re-point children; UNIQUE collisions mean the child already exists on keep.
  for (const table of ['source_records', 'reviews', 'funding_rounds']) {
    const rows = all<{ id: number }>(`SELECT id FROM ${table} WHERE company_id = ?`, [drop]);
    for (const row of rows) {
      try {
        run(`UPDATE ${table} SET company_id = ? WHERE id = ?`, [keep, row.id]);
      } catch {
        run(`DELETE FROM ${table} WHERE id = ?`, [row.id]);
      }
    }
  }
  run('DELETE FROM companies WHERE id = ?', [drop]);
}

/** Second-pass dedupe over the whole warehouse. */
export function dedupe(threshold = 0.92, dryRun = false) {
  const pairs = findDuplicatePairs(threshold);
  if (dryRun) return pairs;
  tx(() => {
    // Chase merge chains: if 5->3 and 3->1, everything lands on 1.
    const redirect = new Map<number, number>();
    const resolveId = (id: number): number => {
      let cur = id;
      while (redirect.has(cur)) cur = redirect.get(cur)!;
      return cur;
    };
    for (const p of pairs) {
      const keep = resolveId(p.keep);
      const drop = resolveId(p.drop);
      if (keep === drop) continue;
      mergeCompanies(keep, drop);
      redirect.set(drop, keep);
    }
  });
  return pairs;
}

import { all, get } from './index.js';

/**
 * Read layer for the dashboard. Every filter is applied in SQL against one
 * shared WHERE builder so the KPI tiles, the charts and the table always
 * describe the exact same slice - the filter row above the dashboard scopes
 * everything below it.
 */

export interface CompanyFilters {
  q?: string;
  source?: string;
  country?: string;
  service?: string;
  industry?: string;
  minRating?: number;
  minReviews?: number;
  maxHourly?: number;
  minEmployees?: number;
  minFunding?: number;
  hasFunding?: boolean;
  verifiedOnly?: boolean;
}

export interface ListOptions extends CompanyFilters {
  sort?: string;
  dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

const SORTABLE: Record<string, string> = {
  name: 'canonical_name',
  rating: 'rating',
  reviews: 'review_count',
  funding: 'total_funding_usd',
  employees: 'employees_max',
  hourly: 'hourly_rate_min',
  founded: 'founded_year',
  rank: 'cb_rank',
  country: 'hq_country',
  updated: 'last_seen',
};

/**
 * The one place filters become SQL. `alias` qualifies every column so the same
 * builder works inside a join (e.g. the funding timeline joins rounds to
 * companies) without any string surgery on the generated SQL.
 */
function buildWhere(f: CompanyFilters, alias = '') {
  const c = alias ? `${alias.replace(/\.$/, '')}.` : '';
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (f.q) {
    clauses.push(`(
      ${c}canonical_name LIKE ? OR ${c}domain LIKE ? OR ${c}description LIKE ?
      OR ${c}hq_city LIKE ? OR ${c}industries_json LIKE ? OR ${c}services_json LIKE ?
    )`);
    const like = `%${f.q}%`;
    params.push(like, like, like, like, like, like);
  }
  if (f.source) {
    clauses.push(`${c}sources_json LIKE ?`);
    params.push(`%"${f.source}"%`);
  }
  if (f.country) {
    clauses.push(`${c}hq_country = ?`);
    params.push(f.country);
  }
  if (f.service) {
    clauses.push(`${c}services_json LIKE ?`);
    params.push(`%${f.service}%`);
  }
  if (f.industry) {
    clauses.push(`${c}industries_json LIKE ?`);
    params.push(`%${f.industry}%`);
  }
  if (f.minRating != null) {
    clauses.push(`${c}rating >= ?`);
    params.push(f.minRating);
  }
  if (f.minReviews != null) {
    clauses.push(`COALESCE(${c}review_count, 0) >= ?`);
    params.push(f.minReviews);
  }
  if (f.maxHourly != null) {
    // A "< $25 / hr" card parses to max-only, so coalesce - otherwise the
    // cheapest providers are the ones missing from a "cheap" filter.
    clauses.push(
      `COALESCE(${c}hourly_rate_min, ${c}hourly_rate_max) IS NOT NULL
       AND COALESCE(${c}hourly_rate_min, ${c}hourly_rate_max) <= ?`,
    );
    params.push(f.maxHourly);
  }
  if (f.minEmployees != null) {
    clauses.push(`COALESCE(${c}employees_max, ${c}employees_min, 0) >= ?`);
    params.push(f.minEmployees);
  }
  if (f.minFunding != null) {
    clauses.push(`COALESCE(${c}total_funding_usd, 0) >= ?`);
    params.push(f.minFunding);
  }
  if (f.hasFunding) clauses.push(`${c}total_funding_usd IS NOT NULL AND ${c}total_funding_usd > 0`);
  if (f.verifiedOnly) clauses.push(`${c}verified = 1`);

  return {
    sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    /** Same clauses without the leading WHERE, for appending to an existing one. */
    and: clauses.length ? `AND ${clauses.join(' AND ')}` : '',
    params,
  };
}

const COMPANY_COLUMNS = `
  id, canonical_name AS name, domain, website, tagline, description,
  founded_year, hq_city, hq_region, hq_country,
  employees_min, employees_max,
  total_funding_usd, last_funding_type, last_funding_date,
  funding_rounds_count, investors_count, cb_rank,
  operating_status, company_type, industries_json,
  rating, review_count, hourly_rate_min, hourly_rate_max,
  min_project_size_usd, services_json, verified,
  linkedin, contact_email, phone, sources_json, first_seen, last_seen
`;

export function listCompanies(opts: ListOptions) {
  const { sql: where, params } = buildWhere(opts);
  const sortCol = SORTABLE[opts.sort ?? 'rating'] ?? 'rating';
  const dir = opts.dir === 'asc' ? 'ASC' : 'DESC';
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);

  const total = get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM companies ${where}`, params,
  )?.n ?? 0;

  // NULLs always sort last regardless of direction - an unknown rating is not
  // "the worst rating", and burying them keeps the first page useful.
  const rows = all(
    `SELECT ${COMPANY_COLUMNS}
       FROM companies ${where}
      ORDER BY (${sortCol} IS NULL), ${sortCol} ${dir}, canonical_name ASC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return { total, limit, offset, rows: rows.map(hydrate) };
}

export function getCompany(id: number) {
  const row = get(`SELECT ${COMPANY_COLUMNS} FROM companies WHERE id = ?`, [id]);
  if (!row) return null;

  const reviews = all(
    `SELECT id, source, reviewer, reviewer_role, reviewer_company, title, body,
            rating, review_date, project_budget, project_length, verified
       FROM reviews WHERE company_id = ?
      ORDER BY (review_date IS NULL), review_date DESC LIMIT 50`,
    [id],
  );
  const rounds = all(
    `SELECT id, announced_date, round_type, amount_usd, investors_json, lead_investors_json
       FROM funding_rounds WHERE company_id = ?
      ORDER BY (announced_date IS NULL), announced_date DESC`,
    [id],
  ).map((r) => ({
    ...r,
    investors: safeJson<string[]>((r as Record<string, unknown>).investors_json as string, []),
    lead_investors: safeJson<string[]>((r as Record<string, unknown>).lead_investors_json as string, []),
  }));
  // Named sourceRecords, not sources: `sources` is already the hydrated
  // string array of which platforms contributed, and shadowing it here made
  // the detail view disagree with the table.
  const sourceRecords = all(
    `SELECT source, source_key, url, fetched_at FROM source_records WHERE company_id = ?`,
    [id],
  );

  return { ...hydrate(row), reviews, rounds, sourceRecords };
}

/** KPI tiles + every chart series, all scoped to the same filter slice. */
export function stats(f: CompanyFilters) {
  const { sql: where, params } = buildWhere(f);

  const totals = get<{
    companies: number;
    avg_rating: number | null;
    total_reviews: number | null;
    funding: number | null;
    funded: number;
    with_rating: number;
    avg_hourly: number | null;
    countries: number;
  }>(
    `SELECT COUNT(*)                                      AS companies,
            AVG(rating)                                   AS avg_rating,
            SUM(COALESCE(review_count, 0))                AS total_reviews,
            SUM(COALESCE(total_funding_usd, 0))           AS funding,
            SUM(CASE WHEN total_funding_usd > 0 THEN 1 ELSE 0 END) AS funded,
            SUM(CASE WHEN rating IS NOT NULL THEN 1 ELSE 0 END)    AS with_rating,
            AVG(COALESCE(hourly_rate_min, hourly_rate_max)) AS avg_hourly,
            COUNT(DISTINCT hq_country)                    AS countries
       FROM companies ${where}`,
    params,
  );

  const byCountry = all<{ label: string; value: number }>(
    `SELECT hq_country AS label, COUNT(*) AS value
       FROM companies ${where}
        ${where ? 'AND' : 'WHERE'} hq_country IS NOT NULL
      GROUP BY hq_country ORDER BY value DESC LIMIT 12`,
    params,
  );

  const bySource = all<{ label: string; value: number }>(
    `SELECT CASE
              WHEN sources_json LIKE '%crunchbase%' AND sources_json LIKE '%clutch%' THEN 'Both sources'
              WHEN sources_json LIKE '%crunchbase%' THEN 'Crunchbase only'
              WHEN sources_json LIKE '%clutch%'     THEN 'Clutch only'
              ELSE 'Unknown'
            END AS label,
            COUNT(*) AS value
       FROM companies ${where}
      GROUP BY label ORDER BY value DESC`,
    params,
  );

  // Service focus lives in a JSON blob; aggregate in JS rather than adding a
  // join table for what is a dozen labels.
  const serviceRows = all<{ services_json: string }>(
    `SELECT services_json FROM companies ${where}
      ${where ? 'AND' : 'WHERE'} services_json IS NOT NULL`,
    params,
  );
  const serviceCounts = new Map<string, number>();
  for (const row of serviceRows) {
    for (const s of safeJson<Array<{ name: string }>>(row.services_json, [])) {
      const name = (s?.name || '').trim();
      if (name) serviceCounts.set(name, (serviceCounts.get(name) ?? 0) + 1);
    }
  }
  const byService = [...serviceCounts.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 12);

  const industryRows = all<{ industries_json: string }>(
    `SELECT industries_json FROM companies ${where}
      ${where ? 'AND' : 'WHERE'} industries_json IS NOT NULL`,
    params,
  );
  const industryCounts = new Map<string, number>();
  for (const row of industryRows) {
    for (const name of safeJson<string[]>(row.industries_json, [])) {
      const clean = (name || '').trim();
      if (clean) industryCounts.set(clean, (industryCounts.get(clean) ?? 0) + 1);
    }
  }
  const byIndustry = [...industryCounts.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 12);

  // COALESCE, because a "< $25 / hr" rate card parses to an upper bound with
  // no lower bound - keyed on the minimum alone, the cheapest tier would be
  // missing from its own distribution.
  const hourlyBands = all<{ label: string; value: number; sort: number }>(
    `SELECT CASE
              WHEN COALESCE(hourly_rate_min, hourly_rate_max) < 25  THEN '< $25'
              WHEN COALESCE(hourly_rate_min, hourly_rate_max) < 50  THEN '$25-49'
              WHEN COALESCE(hourly_rate_min, hourly_rate_max) < 100 THEN '$50-99'
              WHEN COALESCE(hourly_rate_min, hourly_rate_max) < 150 THEN '$100-149'
              WHEN COALESCE(hourly_rate_min, hourly_rate_max) < 200 THEN '$150-199'
              ELSE '$200+'
            END AS label,
            COUNT(*) AS value,
            MIN(COALESCE(hourly_rate_min, hourly_rate_max)) AS sort
       FROM companies ${where}
        ${where ? 'AND' : 'WHERE'} COALESCE(hourly_rate_min, hourly_rate_max) IS NOT NULL
      GROUP BY label ORDER BY sort ASC`,
    params,
  );

  const headcountBands = all<{ label: string; value: number; sort: number }>(
    `SELECT CASE
              WHEN COALESCE(employees_max, employees_min) <= 10   THEN '1-10'
              WHEN COALESCE(employees_max, employees_min) <= 50   THEN '11-50'
              WHEN COALESCE(employees_max, employees_min) <= 250  THEN '51-250'
              WHEN COALESCE(employees_max, employees_min) <= 1000 THEN '251-1K'
              WHEN COALESCE(employees_max, employees_min) <= 5000 THEN '1K-5K'
              ELSE '5K+'
            END AS label,
            COUNT(*) AS value,
            MIN(COALESCE(employees_max, employees_min)) AS sort
       FROM companies ${where}
        ${where ? 'AND' : 'WHERE'} COALESCE(employees_max, employees_min) IS NOT NULL
      GROUP BY label ORDER BY sort ASC`,
    params,
  );

  const ratingVsReviews = all<{ id: number; name: string; rating: number; reviews: number; funding: number | null }>(
    `SELECT id, canonical_name AS name, rating, COALESCE(review_count, 0) AS reviews,
            total_funding_usd AS funding
       FROM companies ${where}
        ${where ? 'AND' : 'WHERE'} rating IS NOT NULL AND review_count > 0
      ORDER BY review_count DESC LIMIT 400`,
    params,
  );

  // Funding timeline comes from the rounds table, scoped by the same slice.
  const joined = buildWhere(f, 'c');
  const fundingByQuarter = all<{ label: string; value: number; deals: number }>(
    `SELECT substr(fr.announced_date, 1, 4) || '-Q' ||
              CAST((CAST(substr(fr.announced_date, 6, 2) AS INTEGER) + 2) / 3 AS TEXT) AS label,
            SUM(COALESCE(fr.amount_usd, 0)) AS value,
            COUNT(*) AS deals
       FROM funding_rounds fr
       JOIN companies c ON c.id = fr.company_id
      WHERE fr.announced_date IS NOT NULL ${joined.and}
      GROUP BY label ORDER BY label ASC`,
    joined.params,
  );

  const topFunded = all(
    `SELECT id, canonical_name AS name, total_funding_usd, last_funding_type, hq_country
       FROM companies ${where}
        ${where ? 'AND' : 'WHERE'} total_funding_usd > 0
      ORDER BY total_funding_usd DESC LIMIT 10`,
    params,
  );

  const foundedByYear = all<{ label: string; value: number }>(
    `SELECT CAST(founded_year AS TEXT) AS label, COUNT(*) AS value
       FROM companies ${where}
        ${where ? 'AND' : 'WHERE'} founded_year IS NOT NULL AND founded_year >= 1990
      GROUP BY founded_year ORDER BY founded_year ASC`,
    params,
  );

  const coverage = get<{
    with_website: number; with_country: number; with_employees: number;
    with_funding: number; with_rating: number; with_services: number;
  }>(
    `SELECT SUM(CASE WHEN website          IS NOT NULL THEN 1 ELSE 0 END) AS with_website,
            SUM(CASE WHEN hq_country       IS NOT NULL THEN 1 ELSE 0 END) AS with_country,
            SUM(CASE WHEN COALESCE(employees_max, employees_min) IS NOT NULL THEN 1 ELSE 0 END) AS with_employees,
            SUM(CASE WHEN total_funding_usd IS NOT NULL THEN 1 ELSE 0 END) AS with_funding,
            SUM(CASE WHEN rating           IS NOT NULL THEN 1 ELSE 0 END) AS with_rating,
            SUM(CASE WHEN services_json    IS NOT NULL THEN 1 ELSE 0 END) AS with_services
       FROM companies ${where}`,
    params,
  );

  return {
    kpis: {
      companies: totals?.companies ?? 0,
      avgRating: totals?.avg_rating ?? null,
      totalReviews: totals?.total_reviews ?? 0,
      totalFunding: totals?.funding ?? 0,
      fundedCompanies: totals?.funded ?? 0,
      ratedCompanies: totals?.with_rating ?? 0,
      avgHourly: totals?.avg_hourly ?? null,
      countries: totals?.countries ?? 0,
    },
    byCountry,
    bySource,
    byService,
    byIndustry,
    hourlyBands: hourlyBands.map(({ label, value }) => ({ label, value })),
    headcountBands: headcountBands.map(({ label, value }) => ({ label, value })),
    ratingVsReviews,
    fundingByQuarter,
    foundedByYear,
    topFunded: topFunded.map(hydrate),
    coverage: coverage ?? null,
  };
}

/** Distinct values for the filter controls. */
export function facets() {
  const countries = all<{ value: string; n: number }>(
    `SELECT hq_country AS value, COUNT(*) AS n FROM companies
      WHERE hq_country IS NOT NULL GROUP BY hq_country ORDER BY n DESC LIMIT 100`,
  );

  const serviceCounts = new Map<string, number>();
  for (const row of all<{ services_json: string }>(
    `SELECT services_json FROM companies WHERE services_json IS NOT NULL`,
  )) {
    for (const s of safeJson<Array<{ name: string }>>(row.services_json, [])) {
      const name = (s?.name || '').trim();
      if (name) serviceCounts.set(name, (serviceCounts.get(name) ?? 0) + 1);
    }
  }

  const industryCounts = new Map<string, number>();
  for (const row of all<{ industries_json: string }>(
    `SELECT industries_json FROM companies WHERE industries_json IS NOT NULL`,
  )) {
    for (const name of safeJson<string[]>(row.industries_json, [])) {
      const clean = (name || '').trim();
      if (clean) industryCounts.set(clean, (industryCounts.get(clean) ?? 0) + 1);
    }
  }

  const rank = (m: Map<string, number>) =>
    [...m.entries()].map(([value, n]) => ({ value, n }))
      .sort((a, b) => b.n - a.n).slice(0, 100);

  return {
    countries,
    services: rank(serviceCounts),
    industries: rank(industryCounts),
    sources: all<{ value: string; n: number }>(
      `SELECT 'crunchbase' AS value, COUNT(*) AS n FROM companies WHERE sources_json LIKE '%crunchbase%'
       UNION ALL
       SELECT 'clutch' AS value, COUNT(*) AS n FROM companies WHERE sources_json LIKE '%clutch%'
       UNION ALL
       SELECT 'shopify' AS value, COUNT(*) AS n FROM companies WHERE sources_json LIKE '%shopify%'`,
    ).filter((r) => r.n > 0),
  };
}

export function runs(limit = 30) {
  return all(
    `SELECT id, source, mode, target, status, pages, items,
            new_companies, updated_companies, errors_json, message,
            started_at, finished_at
       FROM scrape_runs ORDER BY id DESC LIMIT ?`,
    [limit],
  ).map((r) => ({
    ...r,
    errors: safeJson<string[]>((r as Record<string, unknown>).errors_json as string, []),
  }));
}

/** Rows for CSV export, honouring the current filters. */
export function exportRows(f: CompanyFilters) {
  const { sql: where, params } = buildWhere(f);
  return all(
    `SELECT ${COMPANY_COLUMNS} FROM companies ${where}
      ORDER BY (rating IS NULL), rating DESC, canonical_name ASC`,
    params,
  ).map(hydrate);
}

/* ---------------------------------------------------------------- */

function hydrate(row: unknown) {
  const r = row as Record<string, unknown>;
  return {
    ...r,
    industries: safeJson<string[]>(r.industries_json as string, []),
    services: safeJson<Array<{ name: string; pct?: number }>>(r.services_json as string, []),
    sources: safeJson<string[]>(r.sources_json as string, []),
    verified: r.verified === 1,
    industries_json: undefined,
    services_json: undefined,
    sources_json: undefined,
  };
}

function safeJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

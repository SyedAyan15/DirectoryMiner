import { useCallback, useEffect, useRef, useState } from 'react';

export interface Company {
  id: number;
  name: string;
  domain: string | null;
  website: string | null;
  tagline: string | null;
  description: string | null;
  founded_year: number | null;
  hq_city: string | null;
  hq_region: string | null;
  hq_country: string | null;
  employees_min: number | null;
  employees_max: number | null;
  total_funding_usd: number | null;
  last_funding_type: string | null;
  last_funding_date: string | null;
  funding_rounds_count: number | null;
  investors_count: number | null;
  cb_rank: number | null;
  operating_status: string | null;
  company_type: string | null;
  rating: number | null;
  review_count: number | null;
  hourly_rate_min: number | null;
  hourly_rate_max: number | null;
  min_project_size_usd: number | null;
  verified: boolean;
  linkedin: string | null;
  contact_email: string | null;
  phone: string | null;
  first_seen: string;
  last_seen: string;
  industries: string[];
  services: Array<{ name: string; pct?: number }>;
  sources: string[];
}

export interface Review {
  id: number;
  source: string;
  reviewer: string | null;
  reviewer_role: string | null;
  reviewer_company: string | null;
  title: string | null;
  body: string | null;
  rating: number | null;
  review_date: string | null;
  project_budget: string | null;
  project_length: string | null;
  verified: number | null;
}

export interface Round {
  id: number;
  announced_date: string | null;
  round_type: string | null;
  amount_usd: number | null;
  investors: string[];
  lead_investors: string[];
}

export interface CompanyDetail extends Company {
  reviews: Review[];
  rounds: Round[];
  sourceRecords: Array<{ source: string; source_key: string; url: string | null; fetched_at: string }>;
}

export interface Datum { label: string; value: number }

export interface Stats {
  kpis: {
    companies: number;
    avgRating: number | null;
    totalReviews: number;
    totalFunding: number;
    fundedCompanies: number;
    ratedCompanies: number;
    avgHourly: number | null;
    countries: number;
  };
  byCountry: Datum[];
  bySource: Datum[];
  byService: Datum[];
  byIndustry: Datum[];
  hourlyBands: Datum[];
  headcountBands: Datum[];
  ratingVsReviews: Array<{ id: number; name: string; rating: number; reviews: number; funding: number | null }>;
  fundingByQuarter: Array<{ label: string; value: number; deals: number }>;
  foundedByYear: Datum[];
  topFunded: Company[];
  coverage: {
    with_website: number; with_country: number; with_employees: number;
    with_funding: number; with_rating: number; with_services: number;
  } | null;
}

export interface Facets {
  countries: Array<{ value: string; n: number }>;
  services: Array<{ value: string; n: number }>;
  industries: Array<{ value: string; n: number }>;
  sources: Array<{ value: string; n: number }>;
}

export interface Health {
  ok: boolean;
  db: string;
  counts: { companies: number; reviews: number; rounds: number; runs: number };
  sessions: Record<string, { saved: boolean; ageDays: number | null }>;
  crunchbaseScrapeEnabled: boolean;
}

export interface Run {
  id: number;
  source: string;
  mode: string;
  target: string | null;
  status: string;
  pages: number;
  items: number;
  new_companies: number;
  updated_companies: number;
  errors: string[];
  message: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface Filters {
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

export function toQuery<T extends object>(f: T): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (v == null || v === '' || v === false) continue;
    p.set(k, v === true ? '1' : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${path}`, { signal });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${res.status} ${res.statusText}${body ? ` - ${body.slice(0, 200)}` : ''}`);
  }
  return res.json() as Promise<T>;
}

/**
 * Fetch hook that keeps the previous value visible while refetching, so
 * changing a filter never flashes a skeleton or jumps the layout.
 */
export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  const reload = useCallback(() => {
    if (path == null) return;
    const mine = ++seq.current;
    const controller = new AbortController();
    setLoading(true);

    getJson<T>(path, controller.signal)
      .then((json) => {
        if (mine !== seq.current) return; // a newer request already won
        setData(json);
        setError(null);
      })
      .catch((err: unknown) => {
        if ((err as Error).name === 'AbortError' || mine !== seq.current) return;
        setError((err as Error).message);
      })
      .finally(() => {
        if (mine === seq.current) setLoading(false);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    const cancel = reload();
    return cancel;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);

  return { data, error, loading, reload };
}

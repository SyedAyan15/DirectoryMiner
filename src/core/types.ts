import type { Source } from '../config.js';

/**
 * What a scraper/importer produces: one observation of one company from one
 * source. Every field is optional because sources are inconsistent — the
 * ingest layer merges observations into a canonical company row.
 */
export interface CompanyObservation {
  source: Source;
  /** Stable per-source id — a permalink/slug. Used for idempotent upserts. */
  sourceKey: string;
  sourceUrl?: string;

  name: string;
  website?: string;
  description?: string;
  tagline?: string;

  foundedYear?: number;
  hqCity?: string;
  hqRegion?: string;
  hqCountry?: string;

  employeesMin?: number;
  employeesMax?: number;

  // Crunchbase-leaning
  totalFundingUsd?: number;
  lastFundingType?: string;
  lastFundingDate?: string;
  fundingRoundsCount?: number;
  investorsCount?: number;
  cbRank?: number;
  operatingStatus?: string;
  companyType?: string;
  industries?: string[];

  // Clutch-leaning
  rating?: number;
  reviewCount?: number;
  hourlyRateMin?: number;
  hourlyRateMax?: number;
  minProjectSizeUsd?: number;
  /** Service focus, e.g. [{ name: 'Mobile App Dev', pct: 40 }] */
  services?: ServiceFocus[];
  verified?: boolean;

  linkedin?: string;
  twitter?: string;
  facebook?: string;
  contactEmail?: string;
  phone?: string;

  reviews?: ReviewObservation[];
  fundingRounds?: FundingRoundObservation[];

  /** Everything the mapper didn't recognise, kept for later re-mapping. */
  raw?: Record<string, unknown>;
}

export interface ServiceFocus {
  name: string;
  pct?: number;
}

export interface ReviewObservation {
  externalId?: string;
  reviewer?: string;
  reviewerRole?: string;
  reviewerCompany?: string;
  title?: string;
  body?: string;
  rating?: number;
  reviewDate?: string;
  projectBudget?: string;
  projectLength?: string;
  verified?: boolean;
  raw?: Record<string, unknown>;
}

export interface FundingRoundObservation {
  externalId?: string;
  announcedDate?: string;
  roundType?: string;
  amountUsd?: number;
  investors?: string[];
  leadInvestors?: string[];
  raw?: Record<string, unknown>;
}

export interface RunStats {
  runId: number;
  pages: number;
  items: number;
  newCompanies: number;
  updatedCompanies: number;
  errors: string[];
}

/**
 * Schema is intentionally plain SQL so the same DDL can be pointed at Postgres
 * with only type-name edits. `node:sqlite` is used for zero-install operation.
 */
export const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS companies (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_name      TEXT    NOT NULL,
  normalized_name     TEXT    NOT NULL,
  domain              TEXT,
  website             TEXT,
  description         TEXT,
  tagline             TEXT,

  founded_year        INTEGER,
  hq_city             TEXT,
  hq_region           TEXT,
  hq_country          TEXT,

  employees_min       INTEGER,
  employees_max       INTEGER,

  total_funding_usd   REAL,
  last_funding_type   TEXT,
  last_funding_date   TEXT,
  funding_rounds_count INTEGER,
  investors_count     INTEGER,
  cb_rank             INTEGER,
  operating_status    TEXT,
  company_type        TEXT,
  industries_json     TEXT,

  rating              REAL,
  review_count        INTEGER,
  hourly_rate_min     REAL,
  hourly_rate_max     REAL,
  min_project_size_usd REAL,
  services_json       TEXT,
  verified            INTEGER,

  linkedin            TEXT,
  twitter             TEXT,
  facebook            TEXT,
  contact_email       TEXT,
  phone               TEXT,

  sources_json        TEXT NOT NULL DEFAULT '[]',
  provenance_json     TEXT NOT NULL DEFAULT '{}',
  first_seen          TEXT NOT NULL,
  last_seen           TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_domain ON companies(domain) WHERE domain IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_companies_norm    ON companies(normalized_name);
CREATE INDEX IF NOT EXISTS idx_companies_country ON companies(hq_country);
CREATE INDEX IF NOT EXISTS idx_companies_rating  ON companies(rating);
CREATE INDEX IF NOT EXISTS idx_companies_funding ON companies(total_funding_usd);

CREATE TABLE IF NOT EXISTS source_records (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  source      TEXT    NOT NULL,
  source_key  TEXT    NOT NULL,
  url         TEXT,
  payload_json TEXT   NOT NULL,
  run_id      INTEGER,
  fetched_at  TEXT    NOT NULL,
  UNIQUE(source, source_key)
);
CREATE INDEX IF NOT EXISTS idx_source_company ON source_records(company_id);

CREATE TABLE IF NOT EXISTS reviews (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  source        TEXT    NOT NULL,
  external_id   TEXT,
  reviewer      TEXT,
  reviewer_role TEXT,
  reviewer_company TEXT,
  title         TEXT,
  body          TEXT,
  rating        REAL,
  review_date   TEXT,
  project_budget TEXT,
  project_length TEXT,
  verified      INTEGER,
  payload_json  TEXT,
  fetched_at    TEXT NOT NULL,
  UNIQUE(source, company_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_company ON reviews(company_id);

CREATE TABLE IF NOT EXISTS funding_rounds (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id     INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  source         TEXT    NOT NULL,
  external_id    TEXT,
  announced_date TEXT,
  round_type     TEXT,
  amount_usd     REAL,
  investors_json TEXT,
  lead_investors_json TEXT,
  payload_json   TEXT,
  fetched_at     TEXT NOT NULL,
  UNIQUE(source, company_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_rounds_company ON funding_rounds(company_id);
CREATE INDEX IF NOT EXISTS idx_rounds_date    ON funding_rounds(announced_date);

CREATE TABLE IF NOT EXISTS scrape_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT    NOT NULL,
  mode        TEXT    NOT NULL,
  target      TEXT,
  status      TEXT    NOT NULL,
  pages       INTEGER NOT NULL DEFAULT 0,
  items       INTEGER NOT NULL DEFAULT 0,
  new_companies     INTEGER NOT NULL DEFAULT 0,
  updated_companies INTEGER NOT NULL DEFAULT 0,
  errors_json TEXT,
  message     TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_started ON scrape_runs(started_at DESC);
`;

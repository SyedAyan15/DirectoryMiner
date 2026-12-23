# DirectoryMiner

A Playwright + Chromium scraper that collects company data from public business
directories — **Clutch**, the **Shopify Partner Directory**, **Google Partners**
and **Crunchbase**. It reads listing and profile pages, follows each site's own
pagination, and writes company name, website domain, ratings, reviews, pricing
and public contact emails to CSV or to a local SQLite warehouse with a dashboard
on top.

---

## What it collects

| Source | Login | Yields |
|---|---|---|
| **Clutch** | none | name, domain, rating, review count, review text, hourly rate band, minimum project size, headcount, location, service mix |
| **Shopify Partner Directory** | none | name, domain, website, rating, reviews, price from, city/country, services, phone, email, languages, partner-since |
| **Google Partners** | none | name, domain, partner tier (Premier / Partner) |
| **Crunchbase** | yes | founding year, total funding, last round, headcount, CB rank, industries, contact details |

---

## Quick start

```bash
npm install
npm run setup:browser      # Chromium for Playwright, once
npm run cli -- init        # creates data/market-intel.db

npm test                   # 22 tests, no network
npm run typecheck          # backend + frontend
npm run build && npm run serve   # dashboard on http://127.0.0.1:4317
```

Requires **Node 24+** (`node:sqlite` needs ≥ 22.5). No build step for the
backend — TypeScript runs through `tsx`. No native dependencies, no database
server.

---

## Scraping

Build your search **on the site**, with whatever filters you want, then hand the
URL to the CLI. The filters are in the URL, so they are what gets collected.

```bash
# Clutch - public, no login
npm run cli -- clutch --url "https://clutch.co/agencies/digital-marketing" --pages 5

# Shopify partner directory - public
npm run cli -- shopify --url "https://www.shopify.com/partners/directory/locations/united-states" --pages 10

# Google Partners - public JSON API, country code only
npx tsx scripts/google-partners-to-csv.ts US

# Crunchbase - opt-in, see the note below
export ALLOW_CRUNCHBASE_SCRAPE=true
npm run cli -- crunchbase --url "<discover url>" --attach --pages 5
```

### Straight to CSV

Standalone scripts that skip the database entirely — useful for one-off pulls:

```bash
npx tsx scripts/clutch-to-csv.ts "<clutch url>" 30 0 out.csv
npx tsx scripts/clutch-leads-to-csv.ts "<clutch url>" 100 out.csv yes   # + reviews + contact email
npx tsx scripts/shopify-to-csv.ts "<shopify url>" 85 1400 out.csv
npx tsx scripts/google-partners-to-csv.ts US out.csv
```

---

## How it works

```
Clutch     ─ Playwright ──┐
Shopify    ─ Playwright ──┤
Google     ─ JSON API  ───┼─ resolve ─ ingest ─ SQLite ─ API ─ React dashboard
Crunchbase ─ CSV / API ───┘
```

Every source produces the same `CompanyObservation` record, which is the seam:
scrapers know nothing about SQL, and the ingest layer knows nothing about HTML.
Adding a directory means writing one parser file.

- **Entity resolution** (`src/core/resolve.ts`) — matches a company across
  sources on domain, then exact name, then fuzzy name with a matching country.
  It leans toward splitting: a false split is fixable by a later `dedupe`, a
  false merge is not.
- **Field-level merge** (`src/core/ingest.ts`) — each source is authoritative
  for the fields it knows best (Crunchbase for funding, Clutch for ratings and
  rate cards). A weaker source never overwrites a stronger one, and every column
  records where its value came from.
- **Parsers prefer structure** — schema.org microdata on Clutch, the site's own
  JSON API on Google Partners and Crunchbase, label-anchored text extraction on
  Shopify. CSS class names are a last resort, because they do not survive a
  redesign.

---

## Being a good citizen

- **Single-threaded per site**, ~4–7 seconds between page loads, exponential
  backoff on 403/429. The one exception is fetching unrelated company websites
  for a public contact address, which runs a small pool.
- **Every fetched page is cached** to `data/cache/`, so a parser fix can be
  re-run against pages already downloaded instead of re-crawling.
- **Results are written incrementally**, so a long run that gets interrupted
  keeps what it has finished.
- **No credentials in code.** You sign in yourself via `cli login <source>`,
  which opens a real browser; only the resulting session cookie is stored, under
  the gitignored `data/`. Nothing reads a password from config or env.

---

## Known constraints

Worth stating plainly, because they shape what the tool can do:

- **Crunchbase blocks automated browsers.** Live scraping only works by
  attaching to a Chrome you started yourself (`--attach`), and it is off by
  default behind `ALLOW_CRUNCHBASE_SCRAPE=true` because their terms forbid
  automated collection and the risk lands on your account. **CSV import
  (`import:crunchbase`) is the supported path.**
- **Clutch rate-limits profile pages.** Listings are fine; profile pages — where
  the website link and review text live — are gated and must be fetched slowly
  (~4s apart) through an attached browser. Budget roughly 4.5 seconds per
  company for full enrichment.
- **Contact emails are only what a company publishes** on its own site
  (homepage, `/contact`, `/about`), preferring role mailboxes like `info@`.
  Nothing is guessed or permuted. Expect 60–70% coverage.
- **Amounts are never currency-converted.** The Crunchbase importer prefers the
  `(in USD)` columns so mixed currencies cannot corrupt an aggregate.

---

## Layout

```
src/config.ts            env config and paths
src/core/normalize.ts    parsing money, ranges, dates, locations, names
src/core/resolve.ts      matching a company across sources
src/core/ingest.ts       field-level merge, provenance, dedupe
src/db/repo.ts           every query the dashboard uses
src/scrape/browser.ts    Playwright session, attach mode, challenge detection
src/scrape/clutch.ts     Clutch directory + profile scraper
src/scrape/shopify.ts    Shopify partner directory scraper
src/scrape/crunchbase.ts Crunchbase scraper (opt-in)
src/server/index.ts      JSON API + static hosting
scripts/                 standalone CSV exporters
web/src/                 React dashboard
tests/                   parsing, merge rules, resolution, query scoping
```

`trail.md` is the step-by-step operator runbook. `CLAUDE.md` is the condensed
version for working on the code.

---

## Legal

Collects only publicly accessible directory data. Check each site's terms before
running it — Crunchbase in particular forbids automated collection, which is why
that path is disabled by default.

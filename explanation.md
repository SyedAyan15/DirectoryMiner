# Explanation — how Market Intel is built

A short walkthrough of how this project works and why it is built this way.
For step-by-step usage, see [trail.md](trail.md). For the full reference, see
[README.md](README.md).

---

## 1. What the project does

It collects company data from two websites, **Clutch** and **Crunchbase**,
stores it in one local database, and shows it on a dashboard in the browser.

```
Clutch website   ──▶ Playwright scraper ──┐
Crunchbase site  ──▶ scraper (opt-in)   ──┼──▶ clean + match ──▶ SQLite ──▶ API ──▶ React dashboard
Crunchbase CSV   ──▶ CSV importer       ──┘
```

**Tech used**

| Part | Tool |
|---|---|
| Language | TypeScript on Node.js, run directly with `tsx` |
| Browser automation | Playwright (Chromium) |
| Database | SQLite through Node's built-in `node:sqlite` (nothing to install) |
| API server | Plain `node:http`, no framework |
| Dashboard | React + Vite, charts drawn by hand in SVG |
| Tests | Node's built-in test runner |

---

## 2. The flow, step by step

### Step 1 — Logging in (`src/scrape/login.ts`)

The program **never asks for or stores a password**. Running
`cli login <site>` opens a real browser window. You sign in yourself, and the
program saves only the session cookies to `data/sessions/<site>.json`. Later
scrapes load those cookies, so they are already logged in.

### Step 2 — Opening the browser (`src/scrape/browser.ts`)

Every scrape opens Chromium with:

- a normal desktop user agent, language and timezone, so it looks like a regular browser
- the most obvious automation signals hidden (for example `navigator.webdriver`)
- images, fonts and video blocked, to save bandwidth
- automatic retry and slow-down when the site answers `403` / `429` or shows a
  "verify you are human" page

It does **not** try to solve captchas. If one appears, you log in again yourself.

### Step 3 — Going slowly (`src/scrape/throttle.ts`)

Pages load one at a time, about **4 seconds apart plus up to 3 seconds of random
extra time**. Each time the site pushes back, the wait gets longer. This is on
purpose: fast scraping gets your IP blocked.

### Step 4 — Collecting the data

**Clutch** (`src/scrape/clutch.ts`)
- You filter a directory on clutch.co, copy the URL, and pass it in.
- The scraper goes through the pages and reads each company card.
- It reads the page's **schema.org microdata** (`itemprop="name"`,
  `ratingValue`, `data-clutch-pid`, …) instead of CSS class names, so it keeps
  working when Clutch changes its design.
- It collects: name, website, location, rating, review count, hourly rate,
  minimum project size, team size, services and verified badge.
- With `--profiles` it also opens each company page to get the review text.

**Crunchbase, live scraper** (`src/scrape/crunchbase.ts`)
- **Off by default.** Crunchbase's terms forbid scraping, so it only runs when
  `ALLOW_CRUNCHBASE_SCRAPE=true` is set.
- It does not read the web page. It lets the logged-in site load normally and
  **catches the JSON responses** the site gets from its own `/v4/data/` API.
  That data is clean and typed, and changes less often than the page layout.

**Crunchbase, CSV import** (`src/scrape/crunchbaseCsv.ts`)
- This is the safe option: export a CSV from Crunchbase and import it.
- Column names are different between plans, so headers are matched using a list
  of possible names. USD columns are used first so different currencies don't
  get mixed.

Every page that gets downloaded is also saved in `data/cache/`. If the parser
breaks, you can fix it and run it again on the saved pages without downloading
them again.

### Step 5 — Cleaning the values (`src/core/normalize.ts`)

Websites show text like `"$100 - $149 / hr"`, `"50 - 249"` or
`"Acme Software, Inc."`. This file turns that text into numbers and standard
values:

- money and ranges become numbers (min / max)
- dates and years are parsed, and country names are standardised
- company names are simplified for matching: lowercase, accents removed, and
  endings like `Inc`, `LLC`, `GmbH`, `S.A.` removed
  → `"Netguru S.A."` and `"Netguru"` both become `netguru`
- the real domain is pulled out of website links, including Clutch's redirect
  links (`?u=https://acme.com`)

Both sources produce the same kind of object, a `CompanyObservation`
(`src/core/types.ts`), so everything after this step works the same for both.

### Step 6 — Finding the same company in both sources (`src/core/resolve.ts`)

Clutch says "Acme Software", Crunchbase says "Acme Software, Inc.". We check
these in order and stop at the first match:

1. **Same website domain** → same company.
2. **Same cleaned name** → same company, unless the two have *different* domains.
3. **Very similar name** → score ≥ 0.88 if the country matches, or ≥ 0.94 if not.

If nothing matches, a **new company** is created. The rules are strict on
purpose: two rows for one company can be merged later, but two different
companies merged into one row can't be split again.

### Step 7 — Merging the fields (`src/core/ingest.ts`)

When a company already exists, the new data is merged **one field at a time**.
Each source is trusted for the data it knows best:

| Crunchbase is trusted for | Clutch is trusted for |
|---|---|
| funding, rounds, investors | rating, review count |
| founding year, CB rank | hourly rate, min project size |
| status, company type, industries | services, verified badge |

Rules:
- A less trusted source can't overwrite a more trusted source's value.
- A source can always update values it wrote itself.
- An empty value never replaces a real one.
- Name and domain are only filled in when empty, so a fuzzy match can't rename a company.
- `provenance_json` records **which source wrote each field**.

The raw data from each source is kept in `source_records`. Reviews and funding
rounds go into their own tables.

### Step 8 — Clean-up merge (`dedupe`)

`cli dedupe` checks the whole database again for duplicates that were missed
earlier, for example when Clutch had no website and Crunchbase added it later.
`--dry` shows what would be merged without changing anything. A real merge
**can't be undone**.

### Step 9 — Storing it (`src/db/`)

One SQLite file, `data/market-intel.db`, with five tables:

| Table | Holds |
|---|---|
| `companies` | one merged row per company |
| `source_records` | the original data from each source |
| `reviews` | Clutch reviews |
| `funding_rounds` | Crunchbase funding rounds |
| `scrape_runs` | a log of every scrape / import with counts and errors |

The schema is plain SQL, so moving to Postgres later mostly means replacing
`src/db/index.ts`. All dashboard queries are in `src/db/repo.ts`.

### Step 10 — API and dashboard (`src/server/index.ts`, `web/src/`)

A small Node HTTP server on **http://127.0.0.1:4317** provides:

| Endpoint | Returns |
|---|---|
| `/api/health` | row counts, login status |
| `/api/stats` | numbers and chart data for the current filters |
| `/api/facets` | filter options (countries, services, industries) |
| `/api/companies` | the paged, sorted company list |
| `/api/companies/:id` | one company with reviews, rounds and provenance |
| `/api/runs` | recent scrape runs |
| `/api/export.csv` | the filtered list as CSV |

It also serves the built React app from `web/dist`.

The React dashboard has one filter bar that controls **everything** on the page:
the numbers at the top, all the charts, the table and the CSV export. Click a
row to see the full company details and which source supplied each field.
Every chart can also be shown as a table. It supports light and dark mode.

### Step 11 — Commands (`src/cli.ts`)

Everything above is run with `npm run cli -- <command>`: `init`, `login`,
`status`, `clutch`, `crunchbase`, `import:crunchbase`, `dedupe`, `export`,
`serve`.

---

## 3. Main design choices, in short

| Choice | Why |
|---|---|
| You log in yourself; only cookies are saved | The password never touches the program |
| Crunchbase scraping is off by default | Their terms forbid it; your account is what gets banned |
| Clutch is read from microdata, not CSS classes | Keeps working when the site design changes |
| Crunchbase data comes from its own JSON API | Clean numbers, and it breaks less often |
| Slow, one-at-a-time requests | Avoids IP blocks |
| Every downloaded page is cached | A broken parser can be fixed without downloading again |
| Strict matching, and merging one field at a time | A wrong merge can't be undone; each source keeps the fields it knows best |
| Built-in SQLite and no frameworks | Nothing extra to install and nothing to break |

---

## 4. Known gaps

- `.env` is **not loaded** by the code yet. Settings have to be set as
  environment variables in the shell (for example `$env:ALLOW_CRUNCHBASE_SCRAPE="true"`).
- Currencies are not converted.
- Clutch review text needs `--profiles`, which loads one extra page per company.
- Site layouts will change at some point. The page cache and the run log make
  those fixes quick.

Tests for parsing, merge rules, matching and filters are in
`tests/pipeline.test.ts` (`npm test`).

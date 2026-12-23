# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`trail.md` is the operator runbook for this project (PowerShell, step-by-step data loading,
troubleshooting). This file is the condensed version for working *on* the code; `trail.md` is
the reference for *running* it.

## Stack

Node 24+ (`node:sqlite` needs ≥22.5), TypeScript executed through `tsx` — **the backend has no
build step**. Playwright/Chromium for scraping, React + Vite for the dashboard, charts are
hand-written SVG (no chart library). No native deps, no database server, no external services.

## Commands

```bash
npm install
npm run setup:browser              # Chromium for Playwright, ~150 MB, once
npm run cli -- init                # creates data/market-intel.db

npm test                           # 22 tests via node:test, no network
npm run typecheck                  # BOTH tsconfigs: backend + tsconfig.web.json
npm run build                      # dashboard -> web/dist
npm run serve                      # API + dashboard on http://127.0.0.1:4317

npm run dev:api                    # tsx watch on 4317
npm run dev:web                    # vite on 5317, /api proxied to 4317
```

There is no per-test filter script; use the runner's own flag:
`npx tsx --test --test-name-pattern "authoritative" tests/pipeline.test.ts`

CLI (`npm run cli -- <cmd>`; the `--` is required or npm eats the flags):
`init`, `login <clutch|crunchbase>`, `status`, `clutch --url <u> [--pages N] [--profiles]
[--max-profiles N] [--show]`, `import:crunchbase <file.csv|dir>`, `crunchbase --url <u> | --orgs a,b`,
`dedupe [--threshold 0.92] [--dry]`, `export [--out f.csv]`, `serve [--port N]`.

## Architecture

```
Clutch directory  ─ Playwright ──┐
                                 ├─ resolve ─ ingest ─ SQLite ─ repo ─ JSON API ─ React
Crunchbase CSV/API ─ importer ───┘
```

Every source produces `CompanyObservation` (`src/core/types.ts`) — every field optional. That
type is the seam: scrapers know nothing about SQL, and `ingest` knows nothing about HTML.

- `src/core/resolve.ts` — matches an observation to an existing company: domain → exact
  normalized name → fuzzy ≥0.88 with matching country / ≥0.94 without. Two *different* known
  domains veto a name match.
- `src/core/ingest.ts` — field-level (not row-level) merge under the `AUTHORITY` table, writes
  `provenance_json` recording which source owns each column, plus the `dedupe` second pass.
- `src/db/repo.ts` — `buildWhere()` is the single place filters become SQL, and it takes an
  `alias` so the same clauses work inside joins. This is why the KPI tiles, every chart, the
  table and the CSV export all describe the identical slice; a new filter goes there, once.
- `src/db/index.ts` — the only file that touches the driver. Schema is plain SQL
  (`src/db/schema.ts`) so a Postgres move means swapping this file and some type names.
- `src/scrape/browser.ts` — session/storageState, anti-detection init scripts, challenge
  detection, `gotoWithRetry` with 403/429 backoff. `throttle.ts` paces; `cache.ts` writes every
  fetched page to `data/cache/<source>/`; `run.ts` records each run into `scrape_runs`.
- `src/server/index.ts` — seven `/api/*` routes (`health`, `stats`, `facets`, `companies`,
  `companies/:id`, `runs`, `export.csv`) plus static hosting of `web/dist`.

## Invariants — these are deliberate, don't "simplify" them

- **No credentials anywhere.** The user signs in themselves via `cli login <source>`, which opens
  a real browser; only the resulting cookies land in `data/sessions/`. Never add password fields,
  never read credentials from env or config, never put them in a prompt.
- **Crunchbase scraping stays behind `ALLOW_CRUNCHBASE_SCRAPE=true`.** Their terms forbid
  automated collection and the ban lands on the user's paid account. `import:crunchbase` (CSV
  export) is the intended default path. Keep the guard in `scrapeCrunchbase()`.
- **Merge precedence is asymmetric on purpose.** Crunchbase owns funding/founding/rank; Clutch
  owns rating/reviews/rate card/services. A weaker source never overwrites a stronger one's
  field; a source always refreshes its own; a present value never loses to an absent one.
  `canonical_name`/`normalized_name`/`domain` are identity — fill-when-empty only, so a fuzzy
  match can never rename a company. Tests cover all of this.
- **Resolution leans toward splitting.** A false split is recoverable by a later `dedupe`; a
  false merge is not. `dedupe` itself is not undoable — `--dry` first.
- **The Clutch scraper reads schema.org microdata** (`meta[itemprop=...]`, `data-clutch-pid`,
  `data-title`), not CSS classes, with a text-mining fallback. An earlier version climbed the DOM
  from profile links and produced rows named "See all 87 projects". Don't go back to that.
- **Scrapers are single-threaded and slow** (~4 s + up to 3 s jitter per page, exponential
  backoff, hard page cap). Don't parallelise; that gets the IP blocked. On a bot challenge, stop
  and re-run `cli login <source>` headed — nothing here defeats an interactive challenge.
- The Crunchbase scraper captures the app's own `/v4/data/` JSON responses rather than parsing
  React DOM, so it gets typed, unformatted values that survive redesigns.

## Gotchas

- **`page.evaluate()` bodies run in the browser.** esbuild's `keepNames` wraps named functions in
  a `__name` helper that doesn't exist there; `browser.ts` installs a no-op shim as a raw string.
  `ReferenceError: __name is not defined` means that shim got removed or reordered.
- **`.env` is never loaded.** `.env.example` documents the knobs, but `src/config.ts` reads
  `process.env` directly and nothing wires up a loader or `--env-file`. Environment variables must
  be set in the shell (`$env:ALLOW_CRUNCHBASE_SCRAPE="true"` in PowerShell). Wiring this up is a
  genuine open improvement — don't assume `.env` works when debugging config.
- Amounts are never currency-converted; the CSV importer prefers `(in USD)` columns so mixed
  currencies can't corrupt an aggregate.
- `data/` is gitignored in full, including the DB, sessions and HTML cache. Treat
  `data/sessions/` as live credentials.
- When a selector breaks, fix the parser and re-run against `data/cache/` instead of re-crawling.

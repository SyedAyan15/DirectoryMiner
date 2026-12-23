# Trail — how to run this thing

A step-by-step guide for loading real data into Market Intel and viewing it.

Written for **Windows PowerShell**. Every command gets typed in a PowerShell
window sitting in the project folder:

```powershell
cd d:\Scrapper
```

---

## Contents

0. [Demo run — the whole thing, start to finish](#0-demo-run--the-whole-thing-start-to-finish) ← **start here**
1. [One-time setup](#1-one-time-setup)
2. [Clearing out old / test data](#2-clearing-out-old--test-data)
3. [Part A — Clutch](#3-part-a--clutch)
4. [Part B — Crunchbase (CLI)](#4-part-b--crunchbase-cli)
5. [Part C — Merge and view](#5-part-c--merge-and-view)
6. [Everyday commands](#6-everyday-commands)
7. [When something goes wrong](#7-when-something-goes-wrong)
8. [How to run this project](#8-how-to-run-this-project) ← hand this to Claude Code

---

## 0. Demo run — the whole thing, start to finish

*This is the script to follow when recording a walkthrough, or the first thing
to read if you just want to see it work. Every command here has been run end to
end; nothing is aspirational.*

### Before you start recording

```powershell
cd d:\Scrapper
npm run cli -- status
```

That prints what is already in the database. Two choices:

- **Keep the existing data** — the demo adds to it, and counts climb from
  wherever they are
- **Start empty** — more legible on camera, since every number starts at zero:

```powershell
Remove-Item data\market-intel.db* -Force
npm run cli -- init
```

Also worth doing first, so nothing interrupts the recording:

```powershell
# a dashboard left running from last time will block port 4317
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*serve*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

> **Use PowerShell, not cmd.** The `$env:VAR="value"` syntax below is
> PowerShell-only. In cmd it fails with *"The filename, directory name, or volume
> label syntax is incorrect"* and the variable is silently never set. The prompt
> tells you which you're in: `PS D:\Scrapper>` is PowerShell, `D:\Scrapper>` is
> cmd.

---

### Act 1 — Clutch (no login, works immediately)

```powershell
npm run cli -- clutch --url "https://clutch.co/agencies/digital-marketing" --pages 5
```

Takes about 35 seconds. Expect roughly:

```
page 1/5 -> https://clutch.co/agencies/digital-marketing
page 2/5 -> https://clutch.co/agencies/digital-marketing?page=2
...
265 providers (173 new, 92 updated), 0 reviews
```

The *"new"* vs *"updated"* split is the entity resolution working — re-running
the same URL matches existing companies instead of duplicating them. Worth
saying out loud on camera; it's the part that looks like magic and isn't.

Add a second category to show the data piling up:

```powershell
npm run cli -- clutch --url "https://clutch.co/agencies/digital" --pages 3
```

---

### Act 2 — Crunchbase (attach mode)

**Step 1.** Start Chrome with debugging enabled, in its own profile:

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9222 `
  --user-data-dir="d:\Scrapper\data\profiles\chrome-attach" `
  --no-first-run --no-default-browser-check `
  "https://www.crunchbase.com"
```

**Step 2.** Log in there if it doesn't remember you — the profile persists
between runs, so usually it will. Build or open your search, and leave the
results on screen.

**Step 3.** Check the endpoint is live (good on camera — proves the connection
is real):

```powershell
Invoke-RestMethod http://127.0.0.1:9222/json/version
```

**Step 4.** Scrape:

```powershell
$env:ALLOW_CRUNCHBASE_SCRAPE="true"
npm run cli -- crunchbase --url "PASTE_YOUR_SEARCH_URL" --attach --pages 3
```

```
attached to running Chrome at http://127.0.0.1:9222
search page 1 -> https://www.crunchbase.com/discover/...
search page 2
search page 3
77 organisations (1 new, 76 updated), 0 rounds
```

**Why this works when nothing else did** — worth explaining on camera:
Crunchbase 403s any browser that automation *launches*, however it's configured.
`--attach` doesn't launch one; it connects to the Chrome you started yourself.
Nothing about the browser is automated, only the driving. See the "What does not
work" table in Part B for the five approaches that failed first.

---

### Act 3 — Merge, export, dashboard

```powershell
npm run cli -- dedupe --dry
```

Prints what it *would* merge and changes nothing. If the two sources cover
different populations — SaaS companies vs marketing agencies — expect
`0 merge candidates`, and that's the right answer: the matcher declining to
invent matches is the feature. Run `npm run cli -- dedupe` without `--dry` only
if the preview looks right; **it cannot be undone.**

```powershell
npm run cli -- export
```

Writes `data\export-<today>.csv` — Crunchbase leads first, then Clutch agencies,
alphabetical within each block.

```powershell
npm run serve
```

Then open **http://127.0.0.1:4317** and leave that window open. Things worth
showing on camera:

- The KPI tiles — company count, average rating, tracked funding
- Change a filter and watch the tiles, every chart and the table all move
  together — they run through the same `buildWhere()`, so they always describe
  the same slice
- Click a row for the full record, including which platform supplied which field
- **Export CSV** exports exactly the slice on screen, not the whole database

### What a finished run looks like

| | Crunchbase (leads) | Clutch (agencies) |
|---|---|---|
| Rows | 77 | 682 |
| Domains | 77/77 | 677/682 |
| Funding | $3.97B tracked | — |
| Ratings | — | 665 rated, avg 4.92 |
| Contact emails | 70/77 | — |
| Login needed | yes, once | no |

### If something goes wrong mid-recording

| Symptom | Fix |
|---|---|
| `Crunchbase scraping is disabled` | `$env:ALLOW_CRUNCHBASE_SCRAPE="true"` — and check you're in PowerShell, not cmd |
| `HTTP 403` on Crunchbase | You forgot `--attach`, or Chrome isn't running with `--remote-debugging-port` |
| `EADDRINUSE ... 4317` | A dashboard is already running. Use it, or `npm run cli -- serve --port 4318` |
| `Executable doesn't exist` | Browsers live on `D:\playwright-browsers`. Open a **new** terminal so it picks up `PLAYWRIGHT_BROWSERS_PATH` |
| Scrape feels slow | It's deliberate, ~5 s/page. Don't speed it up on camera |

---

## 1. One-time setup

Only needed the first time, or on a fresh machine.

```powershell
cd d:\Scrapper
npm install
npm run setup:browser
npm run cli -- init
```

- `npm install` — pulls the dependencies
- `npm run setup:browser` — downloads Chromium for the scraper (~150 MB, once)
- `npm run cli -- init` — creates the database at `data\market-intel.db`

Check it worked:

```powershell
npm run cli -- status
```

You should see a database path and `companies 0`.

> **Note the `--`** in `npm run cli -- ...`. It tells npm that the rest of the
> line is for the app, not for npm. Leave it out and your flags get swallowed.

---

## 2. Clearing out old / test data

Do this if the database holds sample data or a bad scrape you want gone.

```powershell
cd d:\Scrapper
Remove-Item data\imports\sample-*.csv -Force -ErrorAction SilentlyContinue
Remove-Item data\market-intel.db* -Force
npm run cli -- init
```

That wipes **everything** and gives you an empty database.

Clear just the saved logins:

```powershell
Remove-Item data\sessions\*.json -Force
```

---

## 3. Part A — Clutch

**No login required.** Clutch directory pages are public, so this part just works.

### Step A1 — Build your search on the website

1. Open **https://clutch.co** in your normal browser
2. Pick a category — *Mobile App Developers*, *Digital Marketing Agencies*,
   *IT Services*, whatever you're after
3. Apply your filters **on the page**: location, minimum rating, hourly rate,
   company size

### Step A2 — Copy the URL

Copy the whole thing out of the address bar. It will look like:

```
https://clutch.co/directory/mobile-application-developers?geona_id=1234&min_rating=4.5
```

**Your filters are baked into that URL.** That's the whole trick — whatever you
narrowed down to on the site is what the scraper will collect.

### Step A3 — Run the scrape

```powershell
npm run cli -- clutch --url "PASTE_YOUR_URL_HERE" --pages 10
```

Keep the **double quotes** around the URL — without them PowerShell mangles the
`&` characters.

`--pages 10` means go 10 pages deep. Roughly 40–50 companies per page, so ~450
companies. Raise or lower as needed.

**What you'll see:**

```
page 1/10 -> https://clutch.co/directory/...
page 2/10 -> https://clutch.co/directory/...?page=2
...
487 providers (487 new, 0 updated), 0 reviews
```

It runs at about 5 seconds per page **on purpose** — going faster gets your IP
blocked. Let it work.

### Step A4 — Repeat for other categories

Run Step A1–A3 again for each category or filter set you care about. Everything
piles into the same database; duplicates get resolved later.

```powershell
npm run cli -- clutch --url "https://clutch.co/agencies/digital-marketing" --pages 5
npm run cli -- clutch --url "https://clutch.co/it-services" --pages 5
```

### Optional — pull review text

Listing pages give you the star rating and the review *count*, but not the
written reviews. For those:

```powershell
npm run cli -- clutch --url "PASTE_URL" --pages 5 --profiles --max-profiles 50
```

`--profiles` opens each company's own page. It costs one page load per company,
so 50 companies ≈ 5 minutes. Start small.

### What Clutch gives you

Company name · website · city/region/country · star rating · review count ·
hourly rate band · minimum project size · headcount band · service-focus
percentages · verified badge · description

---

## 4. Part B — Crunchbase (CLI)

Crunchbase blocks browsers that automation **launches**. Every launched browser
gets `HTTP 403` on the first navigation, no matter how it is dressed up — patched
Chromium, plain Chromium, real Chrome, and real Chrome with a persistent profile
were all refused, while the same URL loaded fine in an ordinary Chrome window on
the same machine, same account, same network.

So the working method inverts it: **you** start Chrome yourself and log in like a
human, and the scraper **attaches** to that window and drives it. Nothing about
the browser is automated — only the driving is. That is the `--attach` flag, and
it is the only Crunchbase method that works.

> **Read this once.** Crunchbase's terms forbid automated collection and they run
> real bot detection. The worst case is your Crunchbase account gets banned. On a
> free or trial account that's a small loss; on a paid one it isn't. Your call.

### Step B1 — Start Chrome with debugging enabled

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9222 `
  --user-data-dir="d:\Scrapper\data\profiles\chrome-attach" `
  --no-first-run --no-default-browser-check `
  "https://www.crunchbase.com/login"
```

**The separate `--user-data-dir` is required, not optional.** Chrome 136+ refuses
`--remote-debugging-port` on the default profile. A dedicated directory also means
your everyday Chrome can stay open — the two don't interfere.

Check the endpoint is live:

```powershell
Invoke-RestMethod http://127.0.0.1:9222/json/version
```

It should report a `Browser` version and a `webSocketDebuggerUrl`.

### Step B2 — Log in, in that window

Sign in to Crunchbase in the window that just opened. Ordinary human login — 2FA,
captcha, magic link, whatever it asks for. The profile persists, so this is a
first-run-only step.

> `npm run cli -- login crunchbase` is **not** used for attach mode. It saves a
> session for a browser the scraper launches, and launched browsers get 403. The
> command still exists and still works for Clutch.

### Step B3 — Build your search

1. Build your search in that same window (or open a saved one from **Lists**)
2. Copy the URL from the address bar, and leave the results on screen

**You do not need to touch the columns.** Crunchbase's app asks its own API for
whichever fields your view happens to display — scrape a view showing
description and location and that is all the API returns, however good the
parser is. The scraper rewrites that request:

```
POST /v4/data/searches/organization.companies
{"field_ids":["identifier","categories","location_identifiers", ...], ...}
                            ^ the app sends your view's columns
```

`SEARCH_FIELD_IDS` in `src/scrape/crunchbase.ts` replaces that array in flight
with the full set the parser can read — website, funding_total, founded_on,
num_employees_enum, last_funding_type, contact_email and the rest — so a scrape
never depends on which columns anyone ticked in the UI.

Before the rewrite: 0 of 76 rows had a domain, 0 had funding.
After: 77/77 domains, 77/77 websites, 75/77 founding years, 56/77 funding
amounts, 70/77 contact emails.

### Step B4 — Enable the scraper and run it

```powershell
$env:ALLOW_CRUNCHBASE_SCRAPE="true"
npm run cli -- crunchbase --url "PASTE_YOUR_URL_HERE" --attach --pages 5
```

`--attach` defaults to `http://127.0.0.1:9222`. Pass an endpoint explicitly if you
used a different port: `--attach http://127.0.0.1:9333`.

`--show` is irrelevant here — the browser is already visible; it's yours.

**What you'll see:**

```
attached to running Chrome at http://127.0.0.1:9222
search page 1 -> https://www.crunchbase.com/discover/...
search page 2
76 organisations (76 new, 0 updated), 0 rounds
```

The scraper captures Crunchbase's own `/v4/data/` JSON responses as the page
loads them, so you get typed, unformatted values rather than parsed HTML.

Re-running the same search updates those rows in place — matched on permalink —
so it is safe to add columns and scrape again to fill in fields you missed.

### What Crunchbase gives you

Founding year · total funding · funding rounds and investors · last round type
and date · employee count · CB rank · industries · operating status · LinkedIn ·
contact details — **as long as the column is in your view** (Step B3).

### What does not work — don't waste time on these

| Approach | Result |
|---|---|
| `crunchbase --url ...` without `--attach` | `HTTP 403` — the browser was launched by automation |
| `login crunchbase`, then scrape | Login succeeds (real cookies), scrape still 403s |
| `--orgs slug1,slug2` | Pages load, but `0 organisations` — profile pages render server-side and never fire the `/v4/data/` XHR the parser captures |
| Stealth flags, spoofed user agents | Made it worse; a UA contradicting the real build is itself a signal |

### If `--attach` still returns 0 or 403

Work through these in order:

1. **Is Chrome actually running with debugging?**
   `Invoke-RestMethod http://127.0.0.1:9222/json/version`
2. **Are you logged in** in that window, and do the results render for you as a human?
3. **Is the results page on screen** — not a blank tab or a saved-search stub?
4. **Did you set `ALLOW_CRUNCHBASE_SCRAPE`** in the same window you're running from?
5. **Wait an hour and retry.** Blocks are often temporary.

If none of that works, the fallback needs no browser at all: export the CSV from
Crunchbase in your normal Chrome, drop it in `data\imports\`, and run

```powershell
npm run cli -- import:crunchbase data\imports
```

Or run without Crunchbase — the Clutch half stands on its own; you just won't
have funding data.

---

## 5. Part C — Merge and view

### Step C1 — Join records describing the same company

Clutch calls it "Acme Software"; Crunchbase calls it "Acme Software, Inc.".
This merges them.

**Always preview first:**

```powershell
npm run cli -- dedupe --dry
```

`--dry` changes nothing. It prints the pairs it would merge. Read them.

Happy? Run it for real:

```powershell
npm run cli -- dedupe
```

⚠️ **This cannot be undone.** Preview first, every time.

### Step C2 — Open the dashboard

```powershell
npm run serve
```

Then open **http://127.0.0.1:4317** in your browser.

**Leave that PowerShell window open** — closing it stops the site. `Ctrl+C` shuts
it down.

### Using the dashboard

- The **filter row** at the top scopes everything below it — the number tiles,
  all the charts, and the table all describe the same slice
- **Export CSV** exports exactly the slice you're looking at
- **Click any table row** for the full record, including which platform supplied
  which field
- **Chart / Table** toggle on each chart shows the raw numbers behind it
- Theme dropdown top-right: System / Light / Dark

---

## 6. Everyday commands

| What you want | Command |
|---|---|
| See what's in the database | `npm run cli -- status` |
| Add a Clutch category | `npm run cli -- clutch --url "..." --pages 10` |
| Scrape Crunchbase | `npm run cli -- crunchbase --url "..." --attach --pages 5` (needs Step B1) |
| Import a Crunchbase CSV | `npm run cli -- import:crunchbase data\imports` |
| Preview duplicate merges | `npm run cli -- dedupe --dry` |
| Merge duplicates | `npm run cli -- dedupe` |
| Dump everything to CSV | `npm run cli -- export --out my-data.csv` |
| Open the dashboard | `npm run serve` |
| Re-save a login | `npm run cli -- login clutch` / `login crunchbase` |
| Full command list | `npm run cli -- help` |

Useful flags:

| Flag | Effect |
|---|---|
| `--pages N` | How many pages deep to go |
| `--show` | Visible browser instead of hidden |
| `--profiles` | Also open each Clutch company page (for reviews) |
| `--max-profiles N` | Cap how many profiles to open |
| `--dry` | Preview only, write nothing |
| `--attach [endpoint]` | Crunchbase: drive the Chrome you started yourself — the only mode that works |
| `--orgs a,b,c` | Crunchbase: fetch company slugs (returns nothing; profile pages are server-rendered) |

---

## 7. When something goes wrong

**`Crunchbase scraping is disabled`**
You skipped Step B2. Run `$env:ALLOW_CRUNCHBASE_SCRAPE="true"` in that same
window.

**`HTTP 403` / `0 organisations` on Crunchbase**
Almost always: you ran without `--attach`. Crunchbase 403s any browser that
automation launched. Start Chrome yourself (Step B1) and add `--attach`. If you
already are attaching, work through the checklist at the end of Part B.

**Crunchbase rows have empty funding / founded year / website**
The columns aren't in your search view. The discover API only returns fields the
view displays — see the column table in Step B3, then re-run the same scrape.
Re-running updates the rows in place.

**`JavaScript heap out of memory` on Crunchbase**
The launched-browser path. Use `--attach` (Step B1).

**`no saved Crunchbase session`**
Run `npm run cli -- login crunchbase` first.

**`page 1 yielded no provider cards` on Clutch**
Clutch changed their page markup. Every page is saved to `data\cache\clutch\`,
so the parser can be fixed and re-run against pages already fetched — no need to
re-crawl. This needs a code change.

**The dashboard is empty**
Nothing loaded yet, or you're filtering too hard. Check with
`npm run cli -- status`.

**Scraping feels slow**
It's deliberate — about 5 seconds per page so you don't get blocked. To go
faster (at your own risk):
`$env:SCRAPE_DELAY_MS="2000"`

**Port 4317 already in use**
An old dashboard is still running. Either `Ctrl+C` in that window, or:
`npm run cli -- serve --port 4318`

**Amber session dot in the dashboard header**
That login is over 30 days old and probably expired. Re-run
`npm run cli -- login <source>`.

---

## 8. How to run this project

*Everything below is written to be handed to **Claude Code** — paste it as your
prompt when you open the project on a new machine, and it will set the whole
thing up.*

---

### Prompt to give Claude Code

> I have a Node.js + TypeScript project at `d:\Scrapper` called
> **market-intel**. It scrapes company data from Clutch and Crunchbase into a
> SQLite warehouse and serves a React dashboard. Please get it running.
>
> **What it is**
>
> - Runtime: **Node 24+**, TypeScript run through `tsx` (no build step for the
>   backend). Do **not** try to use Python — the Python install on this machine
>   is broken (missing its stdlib).
> - Database: **SQLite via the built-in `node:sqlite` module**. No native
>   dependencies, no database server to install.
> - Scraping: **Playwright** (Chromium).
> - Frontend: **React + Vite**, charts are hand-written SVG (no chart library).
>
> **Set it up**
>
> 1. `npm install`
> 2. `npm run setup:browser` — downloads Chromium for Playwright
> 3. `npm run cli -- init` — creates `data/market-intel.db`
> 4. `npm test` — 22 tests, no network needed. All must pass.
> 5. `npm run typecheck` — checks both `tsconfig.json` (backend) and
>    `tsconfig.web.json` (frontend). Must be clean.
> 6. `npm run build` — builds the dashboard into `web/dist`
> 7. `npm run serve` — serves the API and dashboard on
>    http://127.0.0.1:4317
>
> **How the code is laid out**
>
> ```
> src/config.ts            env config and paths
> src/core/normalize.ts    parsing money, ranges, dates, locations, company names
> src/core/resolve.ts      matching the same company across the two sources
> src/core/ingest.ts       field-level merge, provenance tracking, dedupe
> src/db/repo.ts           every query the dashboard uses
> src/scrape/browser.ts    Playwright session, saved logins, challenge detection
> src/scrape/clutch.ts     Clutch directory scraper
> src/scrape/crunchbase.ts Crunchbase scraper (opt-in)
> src/scrape/crunchbaseCsv.ts  Crunchbase CSV export importer
> src/server/index.ts      JSON API + static file serving
> src/cli.ts               all commands
> web/src/                 React dashboard
> tests/pipeline.test.ts   parsing, merge rules, entity resolution, query scoping
> ```
>
> **Things to know before you change anything**
>
> - **Credentials are never stored in code or config.** The user signs in
>   themselves via `npm run cli -- login <source>`, which opens a real browser
>   and saves only the session cookie to `data/sessions/`. Never add password
>   fields, never read credentials from `.env`, never put them in a prompt.
> - **Crunchbase scraping is off by default** behind
>   `ALLOW_CRUNCHBASE_SCRAPE=true`, because their terms forbid it and the risk
>   is the user's account. Keep that guard.
> - **Crunchbase only works via `--attach`** (`src/scrape/browser.ts`,
>   `cdpEndpoint`). It connects to a Chrome the user started with
>   `--remote-debugging-port`. Every browser the scraper launches itself gets
>   403, including real Chrome with a persistent profile. Do not "simplify" this
>   back into a normal launch.
> - **Merge precedence is deliberate** (`src/core/ingest.ts`): Crunchbase is
>   authoritative for funding, founding year and rank; Clutch for ratings,
>   reviews, rate cards and services. A weaker source must never overwrite a
>   stronger one's field. Tests cover this — don't "simplify" it away.
> - **Entity matching leans toward splitting, not merging** (`resolve.ts`). A
>   false split is fixable by a later `dedupe`; a false merge is not.
> - **The Clutch scraper reads schema.org microdata**, not CSS class names —
>   `meta[itemprop=...]`, `data-clutch-pid`, `data-title`. This is why it
>   survives redesigns. An earlier version climbed the DOM from profile links
>   and produced garbage rows named "See all 87 projects". Don't go back to that.
> - **Scrapers are intentionally slow** (~5 s/page with jitter and backoff).
>   Don't parallelise them; that gets the IP blocked.
> - Every fetched page is cached under `data/cache/`, so a broken parser can be
>   fixed and re-run against already-fetched HTML instead of re-crawling.
> - `page.evaluate()` bodies run in the browser. esbuild's `keepNames` wraps
>   named functions in a `__name` helper that doesn't exist there — there's a
>   shim installed in `browser.ts`. If you see
>   `ReferenceError: __name is not defined`, that's why.
>
> **Known gaps, if you want something to fix**
>
> - `.env` / `.env.example` exist, but **nothing in the code loads them**. Config
>   is read straight from `process.env`, so environment variables have to be set
>   in the shell. Wiring up `--env-file` or a loader would be a genuine
>   improvement.
> - Clutch reviews need `--profiles`; there's no bulk review fetch.
> - Amounts are not currency-converted. The Crunchbase CSV importer prefers the
>   `(in USD)` columns so that mixed currencies can't corrupt an aggregate.
>
> **Please confirm when done:** tests passing, both typechecks clean, and the
> dashboard reachable at http://127.0.0.1:4317.

---

### Minimal version (if you just want it running)

```powershell
cd d:\Scrapper
npm install
npm run setup:browser
npm run cli -- init
npm run build
npm run serve
```

Then open **http://127.0.0.1:4317** and start at [Part A](#3-part-a--clutch) to
load data.

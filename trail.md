# Trail — how to run this thing

A step-by-step guide for loading real data into Market Intel and viewing it.

Written for **Windows PowerShell**. Every command gets typed in a PowerShell
window sitting in the project folder:

```powershell
cd C:\dev\Scrapper
```

---

## Contents

1. [One-time setup](#1-one-time-setup)
2. [Clearing out old / test data](#2-clearing-out-old--test-data)
3. [Part A — Clutch](#3-part-a--clutch)
4. [Part B — Crunchbase (CLI)](#4-part-b--crunchbase-cli)
5. [Part C — Merge and view](#5-part-c--merge-and-view)
6. [Everyday commands](#6-everyday-commands)
7. [When something goes wrong](#7-when-something-goes-wrong)
8. [How to run this project](#8-how-to-run-this-project) ← hand this to Claude Code

---

## 1. One-time setup

Only needed the first time, or on a fresh machine.

```powershell
cd C:\dev\Scrapper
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
cd C:\dev\Scrapper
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

Same idea as Clutch — search on the site, copy the URL, feed it to the CLI. Two
differences: it needs a **login**, and it has to be **explicitly enabled**.

> **Read this once.** Crunchbase's terms forbid automated collection and they run
> real bot detection. The worst case is your Crunchbase account gets banned. On a
> free account that's a small loss; on a paid one it isn't. Your call.

### Step B1 — Save your login

```powershell
npm run cli -- login crunchbase
```

A **browser window opens** on the Crunchbase login page.

1. Type your email and password **in that window**
2. Click the **Log In** text in the middle of the form — that plain text *is* the
   button
3. Complete 2FA if you have it
4. **Wait until you actually see your Crunchbase homepage / feed**
5. *Only then* switch back to PowerShell and press **Enter**

**Important:** press Enter too early and it saves an anonymous session with no
login cookie. Everything afterwards fails with `403`.

> The login page will look plain and unstyled — wrong fonts, no images. That's
> expected: the scraper browser blocks fonts and images to save bandwidth.
> It's not broken.

**If clicking Log In does nothing**, Crunchbase has flagged the browser. Use the
magic link instead:

1. Click **"Send Me a Login Link"**
2. Open your email and find the login link
3. **Copy the link and paste it into the address bar of that same scraper browser
   window** — not your normal Chrome
4. It logs you in there; then press Enter in PowerShell

**Verify the login actually took:**

```powershell
(Get-Item data\sessions\crunchbase.json).Length
```

A real logged-in session is **several KB**. If it comes back under ~1500 bytes,
the login didn't complete — delete it and try again:

```powershell
Remove-Item data\sessions\crunchbase.json -Force
```

### Step B2 — Turn the scraper on

It is disabled by default as a safety catch.

```powershell
$env:ALLOW_CRUNCHBASE_SCRAPE="true"
```

**This only lasts for the current PowerShell window.** Open a new window and you
must set it again.

> There is a `.env.example` file that mentions this flag, but **`.env` is not
> actually read by the code** — the `$env:` line above is the only thing that
> works today. (Fixable; just not done yet.)

### Step B3 — Build your search on the website

1. Open **https://crunchbase.com**, logged in as normal
2. Build your search, or open a saved one from **Lists** / **Saved Searches** in
   the left sidebar
3. Copy the URL from the address bar

### Step B4 — Run it

```powershell
npm run cli -- crunchbase --url "PASTE_YOUR_URL_HERE" --pages 5 --show
```

`--show` runs with a **visible** browser window, which gets past their bot
detection more often than a hidden one. Leave it on.

You can also fetch specific companies by their Crunchbase slug instead of a
search:

```powershell
npm run cli -- crunchbase --orgs netguru,toptal,andela
```

The slug is the last part of a Crunchbase profile URL —
`crunchbase.com/organization/netguru` → `netguru`.

### The three commands together

```powershell
npm run cli -- login crunchbase
$env:ALLOW_CRUNCHBASE_SCRAPE="true"
npm run cli -- crunchbase --url "https://www.crunchbase.com/discover/..." --pages 5 --show
```

### What Crunchbase gives you

Founding year · total funding · funding rounds and investors · last round type
and date · employee count · CB rank · industries · operating status · LinkedIn ·
contact details

### If it returns `0 organisations` or `HTTP 403`

That is Crunchbase blocking you, not a bug. Work through these in order:

1. **Check the session file size** (Step B1). Under 1500 bytes = login failed.
   This is the cause most of the time.
2. **Make sure `--show` is on.**
3. **Try a plain search URL** instead of a `/discover/saved/...` one — saved-search
   pages sometimes load differently.
4. **Try `--orgs`** with a couple of slugs. If individual company pages work but
   search doesn't, it's the search endpoint being protected.
5. **Wait an hour and retry.** Blocks are often temporary.

If none of that works, scraping Crunchbase isn't viable from this setup. The
fallback is their paid CSV export ($99/mo, 2,000 rows/month): export the CSV,
drop it in `data\imports\`, and run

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
| Scrape Crunchbase | `npm run cli -- crunchbase --url "..." --pages 5 --show` |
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
| `--orgs a,b,c` | Crunchbase: fetch specific company slugs |

---

## 7. When something goes wrong

**`Crunchbase scraping is disabled`**
You skipped Step B2. Run `$env:ALLOW_CRUNCHBASE_SCRAPE="true"` in that same
window.

**`HTTP 403` / `0 organisations` on Crunchbase**
Login didn't complete, or you're being blocked. Work through the checklist at
the end of Part B.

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

> I have a Node.js + TypeScript project at `C:\dev\Scrapper` called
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
cd C:\dev\Scrapper
npm install
npm run setup:browser
npm run cli -- init
npm run build
npm run serve
```

Then open **http://127.0.0.1:4317** and start at [Part A](#3-part-a--clutch) to
load data.

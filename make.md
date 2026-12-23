# Make — how I built this project

This file tells the story of how the project was built: where we started, what
we learned about each website, and **how and why** we scraped Clutch and
Crunchbase the way we did. It also explains **Playwright**, the browser tool
behind both scrapers.

For a short overview of the finished system, see [explanation.md](explanation.md).
For commands, see [trail.md](trail.md).

---

## Contents

1. [Starting point — the requirements document](#1-starting-point--the-requirements-document)
2. [Exploring the two websites](#2-exploring-the-two-websites)
3. [Why a simple HTTP request was not enough](#3-why-a-simple-http-request-was-not-enough)
4. [Playwright — explained in detail](#4-playwright--explained-in-detail)
5. [Scraping Clutch (done first)](#5-scraping-clutch-done-first)
6. [Scraping Crunchbase](#6-scraping-crunchbase)
7. [Scraping politely and safely](#7-scraping-politely-and-safely)
8. [After scraping — turning data into one database](#8-after-scraping--turning-data-into-one-database)
9. [Clutch vs Crunchbase — side by side](#9-clutch-vs-crunchbase--side-by-side)

---

## 1. Starting point — the requirements document

The project started with a requirements document. We read it carefully and
pulled out the main points:

- We need **company data** from two platforms: **Clutch** and **Crunchbase**.
- The data from both platforms has to end up **in one place**, so a company
  that appears on both sites is stored once.
- The data has to be **viewable and filterable**, so we built a dashboard.

Before writing any code, we visited both websites by hand to see what data they
show, how their pages are built, and what protections they use.

---

## 2. Exploring the two websites

### Clutch — easy, because the data is public

- Clutch directory pages (for example *Mobile App Developers*) can be viewed
  **without logging in**.
- Every company card shows name, location, star rating, review count, hourly
  rate, minimum project size, team size and service percentages.
- When we opened the page source, we found that Clutch marks its cards with
  **schema.org microdata** and stable data attributes:

  ```html
  <div class="provider" data-clutch-pid="623990" data-title="Goji Labs">
    <meta itemprop="name" content="Goji Labs">
    <meta itemprop="ratingValue" content="5">
    <meta itemprop="reviewCount" content="87">
    <meta itemprop="addressCountry" content="US">
  ```

  These tags exist for search engines, so they rarely change. That made them a
  much more reliable source than visible text or CSS class names.
- Any filters you apply on the site (location, rating, rate) are **saved in the
  URL**, so we can pass that URL straight to the scraper.
- Clutch sits behind **Cloudflare**, and cards load while you scroll, so we
  still needed a real browser.

### Crunchbase — hard, because it does not allow scraping

- Most useful data (funding, investors, rank) is shown **only after login**.
- The site is a **JavaScript app**. The first HTML response is almost empty; the
  browser builds the page by calling Crunchbase's own API afterwards.
- It has **strong bot detection**. Requests that don't come from a real browser
  get blocked with `403` or a "verify you are human" page.
- Its **terms of service forbid automated collection**, and the penalty is a
  ban on your account.
- While exploring in the browser's DevTools (Network tab), we saw the page
  loading its data as clean **JSON** from URLs containing `/v4/data/`. That
  became the key to our Crunchbase approach.

---

## 3. Why a simple HTTP request was not enough

The simplest kind of scraper downloads a page with an HTTP request and reads the
HTML. For these two sites that fails:

| Problem | Clutch | Crunchbase |
|---|---|---|
| Needs JavaScript to show data | partly (cards load while scrolling) | **yes, completely** |
| Needs a logged-in session | no | **yes** |
| Bot protection | Cloudflare | **strong detection** |
| A plain request returns | sometimes a challenge page | an empty shell or `403` |

So both scrapers drive a **real Chromium browser** using **Playwright**. The
site sees a normal browser, runs its JavaScript, keeps its cookies, and we read
the result.

---

## 4. Playwright — explained in detail

### What is Playwright?

**Playwright** is a library from Microsoft that **controls a real web browser
from code**. Anything a person does in a browser, Playwright can do from a
script: open pages, click, scroll, type, wait for content, read the page, and
watch network traffic.

We use it with **Chromium** (the open-source browser Chrome is built on). It is
installed once with:

```powershell
npm run setup:browser     # runs: playwright install chromium
```

### The three main building blocks

```
Browser            → the Chromium program itself
 └─ BrowserContext → one separate "profile": its own cookies, language, screen size
     └─ Page       → one tab
```

| Concept | What it is | How we use it |
|---|---|---|
| **Browser** | The running Chromium | `chromium.launch({ headless, args })` |
| **BrowserContext** | Like a fresh incognito profile | Holds our saved login cookies, user agent, language, timezone, screen size |
| **Page** | One tab | We open pages, scroll and read data with it |

All of this is set up in `openSession()` in
[src/scrape/browser.ts](src/scrape/browser.ts).

### Headless vs headed

- **Headless** = the browser runs with **no visible window**. Faster; used by default.
- **Headed** = a **visible window** opens. Used for `login`, and when you pass
  `--show`. Crunchbase blocks headed browsers less often, which is why we
  recommend `--show` there.

### The Playwright features we use, one by one

**1. Launching Chromium without the obvious "robot" signs**

```ts
const browser = await chromium.launch({
  headless,
  args: ['--disable-blink-features=AutomationControlled', ...],
});
```

By default Chromium tells websites that it is being automated. This flag turns
that off.

**2. Creating a context that looks like a normal user**

```ts
const context = await browser.newContext({
  storageState: savedCookiesFile,        // logged-in session, if we have one
  userAgent: 'Mozilla/5.0 ... Chrome/131.0.0.0 Safari/537.36',
  locale: 'en-US',
  timezoneId: 'America/New_York',
  viewport: { width: 1440, height: 900 },
});
```

Playwright's default user agent contains the word `HeadlessChrome`, which gives
it away, so we set a normal desktop Chrome one.

**3. `storageState` — saving and reusing a login**

`storageState` is Playwright's way to **save all cookies and local storage to a
JSON file** and load them again later.

- `cli login crunchbase` opens a visible browser, **you log in yourself**, and
  we call `context.storageState({ path })` → `data/sessions/crunchbase.json`.
- Every later scrape opens a context with that file and **starts already logged in**.
- The password never goes through our code. Only the cookies are saved.

**4. `addInitScript` — running code before the website's own code**

This injects a script that runs on every page **before the site's JavaScript
starts**. We use it to hide the signs that bot detectors check:

```ts
await context.addInitScript(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
  Object.defineProperty(navigator, 'plugins',   { get: () => [1, 2, 3, 4, 5] });
  window.chrome ??= { runtime: {} };
});
```

`navigator.webdriver` is `true` in an automated browser. It is the most
commonly checked sign, so we hide it.

**5. `context.route` — blocking what we don't need**

Every request passes through a handler. We cancel images, fonts and video to
save bandwidth and load pages faster. (That's why the login page looks unstyled.
It isn't broken.)

```ts
await context.route('**/*', (route) => {
  const type = route.request().resourceType();
  if (type === 'image' || type === 'font' || type === 'media') return route.abort();
  return route.continue();
});
```

**6. `page.goto` — opening a page and checking the result**

```ts
const res = await page.goto(url, { waitUntil: 'domcontentloaded' });
const status = res?.status();
```

We wrapped this in `gotoWithRetry()`: on `403`/`429` it waits longer and tries
again, on a "verify you are human" page it waits and retries, and after 3 failed
tries it gives up so we never parse a broken page.

**7. `page.evaluate` — running code inside the page**

`page.evaluate(fn)` sends a function **into the browser tab** and returns its
result to Node. This is how we read the Clutch cards using normal DOM code
(`document.querySelectorAll`, `getAttribute`, …). Only plain data (strings,
numbers, arrays, objects) can come back.

One problem we hit: our TypeScript runner (`tsx`/esbuild) wraps named functions
in a helper called `__name`. That helper doesn't exist inside the browser, so
code sent with `page.evaluate` crashed with `ReferenceError: __name is not
defined`. We fixed it by adding an empty `__name` helper to every page through
`addInitScript`.

**8. `page.on('response')` — listening to network traffic**

Playwright can show us **every response the page receives**. This is the
core of the Crunchbase scraper: we don't read the page itself, we read the JSON
the page downloads (see section 6).

```ts
page.on('response', async (res) => {
  if (!/\/v4\/data\//.test(res.url()) || !res.ok()) return;
  captured.push({ url: res.url(), json: await res.json() });
});
```

**9. `locator` + `click` — using the page like a person**

Crunchbase search results have a "Next page" button, not a link. We find it
with Playwright locators and click it:

```ts
const el = page.locator('button[aria-label*="next" i]:not([disabled])').first();
if (await el.count() && await el.isVisible()) await el.click();
```

**10. Waiting and scrolling**

- `page.waitForLoadState('networkidle')` waits until network activity stops,
  so the page has finished loading its data.
- `autoScroll()` scrolls down in steps, so cards that only load while scrolling
  get loaded.

**11. `page.content()` — saving the page HTML**

After each page loads, we save its full HTML to `data/cache/`. If a parser
breaks later, we fix it and re-run it on the saved pages without downloading
them again.

---

## 5. Scraping Clutch (done first)

We started with Clutch because its data is public and well structured. It let
us build and test the whole pipeline (browser → parsing → database →
dashboard) before starting on the harder site.

Code: [src/scrape/clutch.ts](src/scrape/clutch.ts)

### The approach, step by step

**Step 1 — Filter on the website, copy the URL**
You filter the directory on clutch.co and copy the URL. The filters are part of
the URL, so the scraper collects exactly what you selected.

```powershell
npm run cli -- clutch --url "https://clutch.co/directory/mobile-application-developers" --pages 10
```

**Step 2 — Open the browser**
A Playwright session opens. Login is optional; if a saved Clutch session exists
it is used, otherwise it runs without one.

**Step 3 — Loop through the pages**
For each page:

1. **Wait** (the throttle, about 4–7 seconds)
2. **Open** the page with `gotoWithRetry`
3. **Scroll** down so all cards load
4. **Save** the HTML to `data/cache/clutch/`
5. **Read** the cards with `page.evaluate`
6. **Skip** cards already seen, using Clutch's own company id (`data-clutch-pid`)
7. **Go to the next page** using the page's own `<link rel="next">`, not by
   guessing `?page=2`

It stops when there is no next link, when a page has no new companies, or when
it reaches `--pages` (never more than 40 per run).

**Step 4 — Read each card: microdata first, text as a backup**
For every field we try the most reliable place first:

| Field | 1st choice | Backup |
|---|---|---|
| Name | `data-title` attribute | `meta[itemprop=name]` → title text |
| Rating | `meta[itemprop=ratingValue]` | visible rating number |
| Review count | `meta[itemprop=reviewCount]` | "87 reviews" in the text |
| Hourly rate | `meta[itemprop=priceRange]` | chip matching `/ hr` |
| Location | `addressLocality/Region/Country` microdata | "City, Country" text |
| Website | "Visit Website" link | any `r.clutch.co/redirect` link |
| Services | service list items | chart tooltips |

Each field is **optional on its own**. If Clutch changes one part of its layout,
we lose that field, but the rest of the record is still correct.

**Step 5 — Convert text into real values**
`cardToObservation()` turns strings into clean data:

- `"$100 - $149 / hr"` → `hourlyRateMin: 100, hourlyRateMax: 149`
- `"50 - 249"` → `employeesMin: 50, employeesMax: 249`
- `"$25,000+"` → `minProjectSizeUsd: 25000`
- `"50% Mobile App Development"` → `{ name: "Mobile App Development", pct: 50 }`
- The website link `https://r.clutch.co/redirect?...&u=https%3A%2F%2Facme.com`
  → the real site `acme.com`

**Step 6 (optional) — Open profile pages for reviews**
With `--profiles`, the scraper also opens each company's own page. There it
reads the **JSON-LD** data (another structured-data format for search engines)
for the rating, plus review blocks (`#review-…`), social links, phone, email
and founding year. This loads one extra page per company, so it's slow.

**Step 7 — Save**
All companies from the run go into the database together in one transaction
(see section 8).

### Problems we hit on Clutch and how we fixed them

| Problem | Cause | Fix |
|---|---|---|
| Fake companies named *"See all 87 projects"* | An early version found profile links and climbed up the page to guess the card | Read the real card elements and microdata; skip any card without a real name and id |
| One company saved twice | Some cards were keyed by URL slug, others by id | Always use Clutch's numeric id `pid-…` first |
| City `"$10"`, country `"000+"` | The location pattern matched the `$10,000+` chip | Location text must have letters on both sides of the comma and no `$` |
| Countries called `"NY"` and `"SC"` | `"Los Angeles, CA"` has a state, not a country | Treat a 2-letter ending as a state/province and work out the country |
| Service `"UX/UI Design +1 service"` | The card's slider adds overflow text to the label | Remove the `+N services` ending; ignore entries without a percentage |
| Cards counted twice | Nested card elements matched twice | Keep only the outer element |

---

## 6. Scraping Crunchbase

Code: [src/scrape/crunchbase.ts](src/scrape/crunchbase.ts)

### Why it was different

Crunchbase didn't let us scrape it directly. Plain requests were blocked or got
an empty page, the data needs a login, and the page layout is built by
JavaScript and changes often. So we built the approach around three ideas:

1. **Log in once, as a real person**, and reuse the cookies.
2. **Use a real browser** (Playwright), in visible mode if needed.
3. **Don't read the page. Read the JSON that feeds it.**

### Safety switch first

Because Crunchbase's terms forbid scraping, the scraper is **off by default**.
It refuses to run unless you turn it on:

```powershell
$env:ALLOW_CRUNCHBASE_SCRAPE="true"
```

It also refuses to run without a saved login.

### Step 1 — Log in yourself (`cli login crunchbase`)

Code: [src/scrape/login.ts](src/scrape/login.ts)

1. Playwright opens a **visible** Chromium with a fresh, empty profile.
2. It goes to `https://www.crunchbase.com/login`.
3. **You** type your email and password, and handle 2FA or a captcha if one appears.
4. The program checks every 2 seconds whether you're logged in. It looks for a
   logged-in page such as `/home` or `/discover`, or for a login cookie with no
   password field left on the page. You can also press **Enter** when you're done.
5. It waits 2.5 seconds for the last cookies, then saves them with
   `storageState` to `data/sessions/crunchbase.json`.

### Step 2 — Start the scrape with a "listener" attached

```powershell
npm run cli -- crunchbase --url "https://www.crunchbase.com/discover/..." --pages 5 --show
```

Before opening any page, we attach a `response` listener to the tab. From then
on, **every JSON response from a `/v4/data/` URL is captured** and also saved to
`data/cache/crunchbase/`.

### Step 3 — Let the site load its own data

- **Page 1:** open the search URL.
- **Next pages:** click the site's "Next" button (we try several possible
  button selectors).
- After each page: wait for `networkidle`, scroll, and wait a moment so all
  data requests finish.

We never call Crunchbase's API ourselves. The logged-in browser makes the
requests, and we **only listen**. To the site, it looks like a person scrolling
through results.

### Step 4 — Find the companies in the captured JSON

Different Crunchbase endpoints put companies in different places
(`entities[]` in search results, `properties` on a company page, `cards.*` on
detail views). Instead of writing code for each shape, `collectEntities()`
**searches the whole JSON** (up to 12 levels deep) for any object that has:

- an `identifier` with a `permalink` (for example `netguru`), and
- an `entity_def_id` of `"organization"`.

Funding rounds are found the same way (`entity_def_id: "funding_round"`) and
attached to their company using `funded_organization_identifier.permalink`.

### Step 5 — Convert Crunchbase's JSON into our format

`mapEntity()` turns each company into a `CompanyObservation`:

| Crunchbase JSON | Becomes |
|---|---|
| `identifier.permalink` | the unique key (`sourceKey`) |
| `funding_total.value_usd` | `totalFundingUsd` (USD value preferred) |
| `num_employees_enum: "c_00051_c_00100"` | `employeesMin: 51, employeesMax: 100` |
| `last_funding_type: "series_a"` | `"Series A"` |
| `location_identifiers[]` (city / region / country) | `hqCity`, `hqRegion`, `hqCountry` |
| `categories[]` | `industries` |
| `rank_org_company` | `cbRank` |
| funding round entities | `fundingRounds[]` with date, type, amount, investors |

The whole original JSON is also kept in `raw`, so new fields can be mapped later.

### Step 6 — Specific companies instead of a search

```powershell
npm run cli -- crunchbase --orgs netguru,toptal,andela
```

This opens `crunchbase.com/organization/<slug>` for each one and captures the
JSON the same way.

### Why reading the JSON works better than reading the page

| Reading the page (HTML) | Reading the JSON |
|---|---|
| Numbers shown as text like `"$12.5M"` | Real numbers like `12500000` |
| Layout changes all the time | JSON shape changes much less |
| Need a selector for every field | All fields in one object |
| Some data hidden behind tabs or "show more" | Arrives with the request |

### When Crunchbase still blocks us

If no companies are captured, the scraper says the session has probably
expired. The fixes, in order: log in again, use `--show`, try a simple search
URL, try `--orgs`, or wait an hour.

### The safe backup: CSV import

Code: [src/scrape/crunchbaseCsv.ts](src/scrape/crunchbaseCsv.ts)

With a paid Crunchbase plan you can export a search to CSV. That gives the
same data with **no risk to your account**:

```powershell
npm run cli -- import:crunchbase data\imports
```

Column names change between plans and export types, so each field has a
**list of possible column names**, and the first one found is used. USD columns
come first, so different currencies never get mixed.

---

## 7. Scraping politely and safely

These rules apply to both sites:

| Rule | How | Where |
|---|---|---|
| **One page at a time** | No parallel requests | both scrapers |
| **Wait between pages** | 4 s + random 0–3 s | [throttle.ts](src/scrape/throttle.ts) |
| **Slow down when blocked** | +5 s extra for every problem (up to 6), goes back to normal after clean pages | `Throttle.backoff()` / `ok()` |
| **Retry carefully** | `403`/`429` → wait 15 s × attempt; challenge → 10 s × attempt; max 3 tries | `gotoWithRetry()` |
| **Detect bot checks** | Page title or text like "Just a moment", "verify you are human" | `isChallenged()` |
| **Page limit** | Max 40 pages per run | `SCRAPE_MAX_PAGES` |
| **Save everything** | Every page / JSON saved to `data/cache/` | [cache.ts](src/scrape/cache.ts) |
| **Log every run** | Pages, items, new/updated counts and errors go into `scrape_runs` | [run.ts](src/scrape/run.ts) |
| **No captcha solving** | If challenged, you log in again yourself | by design |

A slow run that keeps working is better than a fast run that gets the IP blocked.

---

## 8. After scraping — turning data into one database

Both scrapers (and the CSV importer) produce the **same object**, a
`CompanyObservation` ([src/core/types.ts](src/core/types.ts)). Everything after
that is shared:

1. **Clean** ([normalize.ts](src/core/normalize.ts)) — standardise money,
   ranges, dates and countries; simplify names (`"Netguru S.A."` → `netguru`);
   get the real domain out of website links.
2. **Match** ([resolve.ts](src/core/resolve.ts)) — is this company already
   stored? Check the same domain first, then the same cleaned name, then a very
   similar name. If unsure, create a new company, because a wrong merge can't
   be undone.
3. **Merge fields** ([ingest.ts](src/core/ingest.ts)) — Crunchbase is trusted
   for funding and company facts; Clutch for ratings, rates and services. We
   record which source wrote every field.
4. **Clean-up merge** (`cli dedupe`) — a second pass that finds duplicates missed
   earlier. Preview with `--dry` first.
5. **Store** — one SQLite file, `data/market-intel.db`.
6. **Show** — a small Node API plus a React dashboard at http://127.0.0.1:4317.

More detail in [explanation.md](explanation.md).

---

## 9. Clutch vs Crunchbase — side by side

| | **Clutch** | **Crunchbase** |
|---|---|---|
| Data is | public | behind a login |
| Difficulty | easy | hard |
| Allowed by terms | public pages | **scraping forbidden** (off by default) |
| Login | optional | required, done by you in a real browser |
| Browser | Playwright, headless | Playwright, `--show` recommended |
| What we read | page HTML (schema.org microdata) | JSON responses from `/v4/data/` |
| How we read it | `page.evaluate` + DOM selectors | `page.on('response')` + searching the JSON |
| Next page | `<link rel="next">` | clicking the "Next" button |
| Main data | rating, reviews, hourly rate, project size, services | funding, rounds, investors, founded year, rank, industries |
| Backup plan | re-run the parser on cached HTML | CSV export import |

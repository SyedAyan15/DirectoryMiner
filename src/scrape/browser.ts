import fs from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { config, sessionFile, type Source } from '../config.js';
import { logger } from '../core/logger.js';

const log = logger('browser');

/**
 * Chromium launch args that remove the obvious automation tells. This is about
 * not being *gratuitously* flagged as a bot while browsing at human pace - it
 * is not a captcha bypass, and nothing here defeats a determined challenge.
 * If a site presents an interactive challenge, the answer is
 * `cli login <source>` in headed mode and solving it yourself.
 */
const LAUNCH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-features=IsolateOrigins,site-per-process',
  '--no-sandbox',
  '--disable-dev-shm-usage',
];

export interface SessionOptions {
  source: Source;
  headless?: boolean;
  /** Skip loading a saved session (used by the login command itself). */
  fresh?: boolean;
  /**
   * Attach to a Chrome the user already started with --remote-debugging-port,
   * instead of launching one.
   *
   * Some pages are served to an ordinary browser but answer 403 to anything
   * automation launched, however it is configured - Crunchbase everywhere,
   * Clutch on /profile/ pages. Attaching inherits a genuinely human browser:
   * real profile, real history, real cookies, real TLS fingerprint. Nothing
   * about the browser is automated; only the driving is.
   *
   * close() disconnects and deliberately leaves the browser running - it is
   * the user's window, not ours to close.
   */
  cdpEndpoint?: string;
}

export interface Session {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  save: () => Promise<void>;
  close: () => Promise<void>;
}

export function hasSession(source: Source): boolean {
  const file = sessionFile(source);
  if (!fs.existsSync(file)) return false;
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(state.cookies) && state.cookies.length > 0;
  } catch {
    return false;
  }
}

/** Age of the saved session in days, or null if there isn't one. */
export function sessionAgeDays(source: Source): number | null {
  const file = sessionFile(source);
  if (!fs.existsSync(file)) return null;
  const ms = Date.now() - fs.statSync(file).mtimeMs;
  return ms / 86_400_000;
}

export async function openSession(opts: SessionOptions): Promise<Session> {
  const headless = opts.headless ?? config.browser.headless;
  const file = sessionFile(opts.source);
  const useSaved = !opts.fresh && hasSession(opts.source);

  if (opts.cdpEndpoint) {
    const attached = await chromium.connectOverCDP(opts.cdpEndpoint);
    const attachedCtx = attached.contexts()[0] ?? (await attached.newContext());
    await attachedCtx.addInitScript({
      content: 'globalThis.__name = globalThis.__name || function (fn) { return fn; };',
    });
    await attachedCtx.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'font' || type === 'media') return route.abort();
      return route.continue();
    });
    attachedCtx.setDefaultNavigationTimeout(config.throttle.navTimeoutMs);
    attachedCtx.setDefaultTimeout(config.throttle.navTimeoutMs);
    const attachedPage = attachedCtx.pages()[0] ?? (await attachedCtx.newPage());
    log.info(`attached to running Chrome at ${opts.cdpEndpoint}`);

    return {
      browser: attached,
      context: attachedCtx,
      page: attachedPage,
      save: async () => {
        await attachedCtx.storageState({ path: file });
        log.success(`session saved -> ${file}`);
      },
      // Disconnect only. Closing would shut the user's own browser.
      close: async () => {
        await attached.close().catch(() => {});
      },
    };
  }

  const browser = await chromium.launch({ headless, args: LAUNCH_ARGS });

  const context = await browser.newContext({
    storageState: useSaved ? file : undefined,
    userAgent: config.browser.userAgent,
    locale: config.browser.locale,
    timezoneId: config.browser.timezone,
    viewport: config.browser.viewport,
    deviceScaleFactor: 1,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: {
      'Accept-Language': `${config.browser.locale},en;q=0.9`,
      'Sec-Fetch-Site': 'none',
      'Upgrade-Insecure-Requests': '1',
    },
  });

  /*
   * esbuild (which tsx uses) compiles with `keepNames`, wrapping every named
   * function in a `__name(fn, "name")` helper. That helper is defined in the
   * Node bundle, not in the page - so any function we hand to page.evaluate
   * throws `ReferenceError: __name is not defined` the moment it references a
   * named inner function. Defining a no-op shim in the page fixes the whole
   * class of failure. It is added as a raw string so it cannot itself be
   * rewritten by the compiler, and first so later init scripts can rely on it.
   */
  await context.addInitScript({
    content: 'globalThis.__name = globalThis.__name || function (fn) { return fn; };',
  });

  // navigator.webdriver is the single most-checked automation signal.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    // Headless Chrome reports no chrome runtime object.
    (window as unknown as Record<string, unknown>).chrome ??= { runtime: {} };
  });

  context.setDefaultNavigationTimeout(config.throttle.navTimeoutMs);
  context.setDefaultTimeout(config.throttle.navTimeoutMs);

  // Images/fonts/media are pure bandwidth for a scraper. Stylesheets stay:
  // some layouts collapse without them and break text extraction.
  await context.route('**/*', (route) => {
    const type = route.request().resourceType();
    if (type === 'image' || type === 'font' || type === 'media') return route.abort();
    return route.continue();
  });

  const page = await context.newPage();
  log.debug(`session open (${opts.source}, headless=${headless}, saved=${useSaved})`);

  return {
    browser,
    context,
    page,
    save: async () => {
      await context.storageState({ path: file });
      log.success(`session saved -> ${file}`);
    },
    close: async () => {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
}

/** True when the page is showing a Cloudflare / DataDome style interstitial. */
export async function isChallenged(page: Page): Promise<boolean> {
  try {
    const title = (await page.title()).toLowerCase();
    if (/just a moment|attention required|access denied|verifying you are human|checking your browser/.test(title)) {
      return true;
    }
    const body = await page.evaluate(() => document.body?.innerText?.slice(0, 2000) || '');
    return /verify you are (a )?human|enable javascript and cookies|cf-challenge|unusual traffic|are you a robot/i.test(body);
  } catch {
    return false;
  }
}

/**
 * Navigate with retry. Returns false when the page could not be loaded cleanly
 * (challenge, timeout, or 4xx/5xx) so callers can stop rather than parse junk.
 */
export async function gotoWithRetry(
  page: Page,
  url: string,
  log2 = log,
): Promise<boolean> {
  for (let attempt = 1; attempt <= config.throttle.maxRetries; attempt++) {
    try {
      const res = await page.goto(url, { waitUntil: 'domcontentloaded' });
      const status = res?.status() ?? 0;

      if (status === 403 || status === 429) {
        const backoff = 15_000 * attempt;
        log2.warn(`HTTP ${status} on ${url} - backing off ${backoff / 1000}s`);
        await sleep(backoff);
        continue;
      }
      if (status >= 400) {
        log2.warn(`HTTP ${status} on ${url}`);
        return false;
      }
      if (await isChallenged(page)) {
        log2.warn(`bot challenge on ${url} (attempt ${attempt})`);
        await sleep(10_000 * attempt);
        continue;
      }
      return true;
    } catch (err) {
      log2.warn(`navigation failed (${attempt}/${config.throttle.maxRetries}): ${(err as Error).message}`);
      await sleep(5_000 * attempt);
    }
  }
  return false;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Scroll to the bottom in steps so lazy-loaded cards render. */
export async function autoScroll(page: Page, steps = 8, pause = 350) {
  for (let i = 0; i < steps; i++) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.9));
    await sleep(pause);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

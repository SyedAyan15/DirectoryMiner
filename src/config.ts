import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

export const paths = {
  root: ROOT,
  data: path.join(ROOT, 'data'),
  db: process.env.DB_PATH || path.join(ROOT, 'data', 'market-intel.db'),
  sessions: path.join(ROOT, 'data', 'sessions'),
  cache: path.join(ROOT, 'data', 'cache'),
  imports: path.join(ROOT, 'data', 'imports'),
  webDist: path.join(ROOT, 'web', 'dist'),
};

for (const dir of [paths.data, paths.sessions, paths.cache, paths.imports]) {
  fs.mkdirSync(dir, { recursive: true });
}

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (v: string | undefined, fallback = false) =>
  v == null ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

export const config = {
  port: num(process.env.PORT, 4317),
  host: process.env.HOST || '127.0.0.1',

  /** Politeness: milliseconds between requests, plus random jitter on top. */
  throttle: {
    minDelayMs: num(process.env.SCRAPE_DELAY_MS, 4000),
    jitterMs: num(process.env.SCRAPE_JITTER_MS, 3000),
    maxRetries: num(process.env.SCRAPE_RETRIES, 3),
    /** Hard ceiling on pages per run so a bad selector can't hammer a site. */
    maxPagesPerRun: num(process.env.SCRAPE_MAX_PAGES, 40),
    navTimeoutMs: num(process.env.SCRAPE_NAV_TIMEOUT_MS, 45000),
  },

  browser: {
    headless: bool(process.env.HEADLESS, true),
    /** A real, current UA. Playwright's default advertises HeadlessChrome. */
    userAgent:
      process.env.USER_AGENT ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: process.env.LOCALE || 'en-US',
    timezone: process.env.TIMEZONE || 'America/New_York',
    viewport: { width: 1440, height: 900 },
  },

  /**
   * Crunchbase's terms forbid automated collection, and the ban lands on the
   * account you pay for. The CSV-export path (`cli import:crunchbase`) is the
   * default and carries no account risk. Live scraping is opt-in, on purpose.
   */
  crunchbase: {
    allowScrape: bool(process.env.ALLOW_CRUNCHBASE_SCRAPE, false),
  },

  cacheRawHtml: bool(process.env.CACHE_RAW_HTML, true),
} as const;

export type Source = 'crunchbase' | 'clutch' | 'shopify';

export const sessionFile = (source: Source) =>
  path.join(paths.sessions, `${source}.json`);

import readline from 'node:readline';
import type { Source } from '../config.js';
import { sessionFile } from '../config.js';
import { logger } from '../core/logger.js';
import { openSession, sleep } from './browser.js';

const log = logger('login');

/**
 * Interactive, one-time session capture.
 *
 * You log in yourself, in a real visible browser - including 2FA, SSO and any
 * captcha - and we persist only the resulting cookies (Playwright
 * `storageState`) to data/sessions/<source>.json. Your password is never typed
 * by this program, never stored, and never passes through the pipeline.
 *
 * Re-run whenever a run reports an expired session (roughly monthly).
 */

const LOGIN_URLS: Record<Source, string> = {
  crunchbase: 'https://www.crunchbase.com/login',
  clutch: 'https://clutch.co/user/login',
  shopify: 'https://accounts.shopify.com/store-login',
};

/** Page markers that mean "we are authenticated". */
const SUCCESS_HINTS: Record<Source, RegExp[]> = {
  crunchbase: [/crunchbase\.com\/(home|discover|lists|search)/i],
  clutch: [/clutch\.co\/(user\/(?!login)|dashboard|my-)/i],
  shopify: [/shopify\.com\/(admin|partners)(?!\/directory)/i],
};

export async function login(source: Source, timeoutMinutes = 10) {
  const session = await openSession({ source, headless: false, fresh: true });

  log.info('');
  log.info(`A browser window is open at the ${source} login page.`);
  log.info('Sign in there as you normally would (2FA and captcha included).');
  log.info('Nothing you type is read by this program - only the resulting');
  log.info(`session cookie is saved, to ${sessionFile(source)}`);
  log.info('');
  log.info('Press Enter here once you are logged in (or wait - it auto-detects).');
  log.info('');

  try {
    await session.page.goto(LOGIN_URLS[source], { waitUntil: 'domcontentloaded' })
      .catch((err) => log.warn(`could not open login page: ${(err as Error).message}`));

    const detected = await Promise.race([
      waitForLoggedIn(session, source, timeoutMinutes * 60_000),
      waitForEnter().then(() => 'manual' as const),
    ]);

    if (detected === 'timeout') {
      log.error('timed out waiting for login - nothing saved');
      return false;
    }

    // Give any post-login redirect a moment to set its final cookies.
    await sleep(2_500);
    await session.save();

    const cookies = await session.context.cookies();
    log.success(`${cookies.length} cookies captured for ${source} (${detected} detection)`);
    log.info('You can now run scrapes without logging in again.');
    return true;
  } finally {
    await session.close();
  }
}

async function waitForLoggedIn(
  session: Awaited<ReturnType<typeof openSession>>,
  source: Source,
  timeoutMs: number,
): Promise<'auto' | 'timeout'> {
  const deadline = Date.now() + timeoutMs;
  const hints = SUCCESS_HINTS[source];

  while (Date.now() < deadline) {
    await sleep(2_000);
    try {
      const url = session.page.url();
      if (hints.some((re) => re.test(url))) return 'auto';

      // A session cookie that is not the pre-login anonymous one.
      const cookies = await session.context.cookies();
      const authish = cookies.some((c) =>
        /session|auth|token|logged|sid/i.test(c.name) && (c.value?.length ?? 0) > 24,
      );
      const loggedOutMarker = await session.page
        .locator('input[type="password"]')
        .count()
        .catch(() => 0);

      if (authish && loggedOutMarker === 0 && !/login|signin/i.test(url)) return 'auto';
    } catch {
      // Page may be mid-navigation; try again.
    }
  }
  return 'timeout';
}

function waitForEnter(): Promise<void> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('', () => {
      rl.close();
      resolve();
    });
  });
}

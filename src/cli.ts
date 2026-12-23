import path from 'node:path';
import fs from 'node:fs';
import { config, paths, type Source } from './config.js';
import { logger } from './core/logger.js';
import { db, close } from './db/index.js';
import { dedupe } from './core/ingest.js';
import { login } from './scrape/login.js';
import { scrapeClutch } from './scrape/clutch.js';
import { scrapeShopify } from './scrape/shopify.js';
import { scrapeCrunchbase } from './scrape/crunchbase.js';
import { importCrunchbaseCsv, importDirectory } from './scrape/crunchbaseCsv.js';
import { hasSession, sessionAgeDays } from './scrape/browser.js';
import * as repo from './db/repo.js';

const log = logger('cli');

/** Minimal flag parser: `--key value`, `--flag`, and positional args. */
function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

const asNum = (v: string | boolean | undefined) =>
  typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
const asStr = (v: string | boolean | undefined) => (typeof v === 'string' ? v : undefined);

const HELP = `
market-intel - Crunchbase + Clutch company intelligence

USAGE
  npm run cli -- <command> [options]

SETUP
  init                             Create the database and folders
  login <clutch|crunchbase>        Open a browser, sign in yourself, save the session
  status                           Show row counts, sessions and recent runs

CLUTCH  (public directory data; scraping works with or without a login)
  clutch --url <directory-url> [--pages 5] [--profiles] [--max-profiles 25] [--show]
      npm run cli -- clutch --url "https://clutch.co/developers/mobile-app" --pages 3
      --profiles   also open each provider page for reviews (much slower)
      --show       run with a visible browser window

SHOPIFY  (public partner directory; no login)
  shopify --url <directory-url> [--pages 5] [--show]
      npm run cli -- shopify --url "https://www.shopify.com/partners/directory/locations/united-states" --pages 3

CRUNCHBASE  (CSV import is the default and safe path)
  import:crunchbase <file.csv|dir>   Ingest a Crunchbase export (companies or funding rounds)
      npm run cli -- import:crunchbase data/imports
  crunchbase --url <discover-url> [--pages 3] [--show]
  crunchbase --orgs acme,globex     Fetch specific organisation permalinks
      Requires ALLOW_CRUNCHBASE_SCRAPE=true. Read the README first: their terms
      forbid automated collection and the ban lands on your paid account.

WAREHOUSE
  dedupe [--threshold 0.92] [--dry]  Second-pass merge of duplicate companies
  export [--out file.csv]            Write the whole warehouse to CSV
  serve [--port 4317]                Start the dashboard

`;

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);

  if (!command || command === 'help' || flags.help) {
    process.stdout.write(HELP);
    return;
  }

  switch (command) {
    case 'init': {
      db();
      log.success(`database ready at ${paths.db}`);
      log.info(`put Crunchbase CSV exports in ${paths.imports}`);
      break;
    }

    case 'login': {
      const source = positional[0] as Source | undefined;
      if (source !== 'clutch' && source !== 'crunchbase') {
        log.error('usage: login <clutch|crunchbase>');
        process.exitCode = 1;
        return;
      }
      const ok = await login(source, asNum(flags.timeout) ?? 10);
      if (!ok) process.exitCode = 1;
      break;
    }

    case 'status': {
      db();
      const counts = repo.stats({}).kpis;
      const recent = repo.runs(8);

      log.info(`database          ${paths.db}`);
      log.info(`companies         ${counts.companies}`);
      log.info(`countries         ${counts.countries}`);
      log.info(`rated companies   ${counts.ratedCompanies}`);
      log.info(`funded companies  ${counts.fundedCompanies}`);
      log.info(`tracked funding   $${Math.round(counts.totalFunding).toLocaleString('en-US')}`);
      log.info('');
      for (const source of ['clutch', 'crunchbase', 'shopify'] as Source[]) {
        const age = sessionAgeDays(source);
        log.info(
          `session ${source.padEnd(11)} ${hasSession(source) ? `saved (${age?.toFixed(1)}d old)` : 'none - run `cli login ' + source + '`'}`,
        );
      }
      log.info(`crunchbase scrape ${config.crunchbase.allowScrape ? 'ENABLED' : 'disabled (CSV import is the safe path)'}`);
      log.info('');
      if (recent.length) {
        log.info('recent runs');
        for (const r of recent) {
          const row = r as Record<string, unknown>;
          log.info(
            `  #${String(row.id).padEnd(4)} ${String(row.source).padEnd(11)} ${String(row.mode).padEnd(7)} ` +
            `${String(row.status).padEnd(8)} ${String(row.items).padStart(5)} items  ${String(row.started_at).slice(0, 19)}`,
          );
        }
      } else {
        log.info('no runs yet');
      }
      break;
    }

    case 'clutch': {
      const url = asStr(flags.url) ?? positional[0];
      if (!url) {
        log.error('usage: clutch --url "https://clutch.co/developers/mobile-app" [--pages 3]');
        process.exitCode = 1;
        return;
      }
      await scrapeClutch({
        url,
        maxPages: asNum(flags.pages) ?? 5,
        withProfiles: Boolean(flags.profiles),
        maxProfiles: asNum(flags['max-profiles']) ?? 25,
        headless: flags.show ? false : undefined,
      });
      break;
    }

    case 'shopify': {
      const url = asStr(flags.url) ?? positional[0];
      if (!url) {
        log.error('usage: shopify --url "https://www.shopify.com/partners/directory/..." [--pages 5]');
        process.exitCode = 1;
        return;
      }
      await scrapeShopify({
        url,
        maxPages: asNum(flags.pages) ?? 5,
        headless: flags.show ? false : undefined,
      });
      break;
    }

    case 'crunchbase': {
      const url = asStr(flags.url);
      const orgs = asStr(flags.orgs)?.split(',').map((s) => s.trim()).filter(Boolean);
      if (!url && !orgs?.length) {
        log.error('usage: crunchbase --url <discover-url> | --orgs slug1,slug2');
        process.exitCode = 1;
        return;
      }
      await scrapeCrunchbase({
        url,
        orgs,
        maxPages: asNum(flags.pages) ?? 3,
        headless: flags.show ? false : undefined,
      });
      break;
    }

    case 'import:crunchbase': {
      const target = positional[0] ?? asStr(flags.file) ?? paths.imports;
      const resolved = path.resolve(target);
      if (!fs.existsSync(resolved)) {
        log.error(`not found: ${resolved}`);
        process.exitCode = 1;
        return;
      }
      const results = fs.statSync(resolved).isDirectory()
        ? importDirectory(resolved)
        : [importCrunchbaseCsv(resolved)];

      if (results.length === 0) {
        log.warn(`nothing imported - drop your Crunchbase CSV exports in ${paths.imports}`);
      } else {
        const items = results.reduce((s, r) => s + r.items, 0);
        const fresh = results.reduce((s, r) => s + r.newCompanies, 0);
        log.success(`${results.length} file(s): ${items} records, ${fresh} new companies`);
      }
      break;
    }

    case 'dedupe': {
      db();
      const threshold = asNum(flags.threshold) ?? 0.92;
      const dry = Boolean(flags.dry);
      const pairs = dedupe(threshold, dry);
      if (dry) {
        log.info(`${pairs.length} merge candidate(s) at threshold ${threshold}:`);
        for (const p of pairs.slice(0, 50)) {
          log.info(`  keep #${p.keep}  drop #${p.drop}  score ${p.score.toFixed(3)}`);
        }
        if (pairs.length > 50) log.info(`  ... and ${pairs.length - 50} more`);
      } else {
        log.success(`merged ${pairs.length} duplicate pair(s)`);
      }
      break;
    }

    case 'export': {
      db();
      const out = asStr(flags.out) ?? path.join(paths.data, `export-${new Date().toISOString().slice(0, 10)}.csv`);
      const rows = repo.exportRows({});
      const columns = [
        'id', 'name', 'domain', 'website', 'hq_city', 'hq_country', 'founded_year',
        'employees_min', 'employees_max', 'rating', 'review_count',
        'hourly_rate_min', 'hourly_rate_max', 'min_project_size_usd',
        'total_funding_usd', 'last_funding_type', 'last_funding_date', 'cb_rank',
        'contact_email', 'phone', 'last_seen',
      ];
      const cell = (v: unknown) => {
        if (v == null) return '';
        const s = String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const csv = [
        [...columns, 'industries', 'services', 'sources'].join(','),
        ...rows.map((r) => {
          const row = r as Record<string, unknown>;
          return [
            ...columns.map((c) => cell(row[c])),
            cell((row.industries as string[])?.join('; ')),
            cell((row.services as Array<{ name: string; pct?: number }>)
              ?.map((s) => (s.pct != null ? `${s.name} ${s.pct}%` : s.name)).join('; ')),
            cell((row.sources as string[])?.join('; ')),
          ].join(',');
        }),
      ].join('\r\n');
      fs.writeFileSync(out, '﻿' + csv, 'utf8');
      log.success(`${rows.length} rows -> ${out}`);
      break;
    }

    case 'serve': {
      const { createServer } = await import('./server/index.js');
      const port = asNum(flags.port) ?? config.port;
      createServer().listen(port, config.host, () => {
        log.success(`dashboard  http://${config.host}:${port}`);
      });
      return; // keep the process alive
    }

    default:
      log.error(`unknown command: ${command}`);
      process.stdout.write(HELP);
      process.exitCode = 1;
  }

  close();
}

main().catch((err) => {
  log.error((err as Error).message);
  if (process.env.LOG_LEVEL === 'debug') console.error(err);
  process.exitCode = 1;
});

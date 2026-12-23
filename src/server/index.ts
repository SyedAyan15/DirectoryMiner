import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { config, paths } from '../config.js';
import { logger } from '../core/logger.js';
import * as repo from '../db/repo.js';
import { db } from '../db/index.js';
import { hasSession, sessionAgeDays } from '../scrape/browser.js';

const log = logger('server');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

type Ctx = { url: URL; req: http.IncomingMessage; res: http.ServerResponse };

function json(res: http.ServerResponse, body: unknown, status = 200) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

const numParam = (u: URL, key: string) => {
  const raw = u.searchParams.get(key);
  if (raw == null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
};

const strParam = (u: URL, key: string) => {
  const raw = u.searchParams.get(key);
  return raw && raw.trim() ? raw.trim() : undefined;
};

const boolParam = (u: URL, key: string) => {
  const raw = u.searchParams.get(key);
  return raw === '1' || raw === 'true';
};

function filtersFrom(u: URL): repo.ListOptions {
  return {
    q: strParam(u, 'q'),
    source: strParam(u, 'source'),
    country: strParam(u, 'country'),
    service: strParam(u, 'service'),
    industry: strParam(u, 'industry'),
    minRating: numParam(u, 'minRating'),
    minReviews: numParam(u, 'minReviews'),
    maxHourly: numParam(u, 'maxHourly'),
    minEmployees: numParam(u, 'minEmployees'),
    minFunding: numParam(u, 'minFunding'),
    hasFunding: boolParam(u, 'hasFunding'),
    verifiedOnly: boolParam(u, 'verifiedOnly'),
    sort: strParam(u, 'sort'),
    dir: strParam(u, 'dir') === 'asc' ? 'asc' : 'desc',
    limit: numParam(u, 'limit'),
    offset: numParam(u, 'offset'),
  };
}

/* ------------------------------ routes ------------------------------ */

const routes: Array<{ method: string; pattern: RegExp; handle: (ctx: Ctx, m: RegExpMatchArray) => void }> = [
  {
    method: 'GET',
    pattern: /^\/api\/health$/,
    handle: ({ res }) => {
      const counts = db().prepare(
        `SELECT (SELECT COUNT(*) FROM companies)      AS companies,
                (SELECT COUNT(*) FROM reviews)        AS reviews,
                (SELECT COUNT(*) FROM funding_rounds) AS rounds,
                (SELECT COUNT(*) FROM scrape_runs)    AS runs`,
      ).get() as Record<string, number>;

      json(res, {
        ok: true,
        db: paths.db,
        counts,
        sessions: {
          crunchbase: { saved: hasSession('crunchbase'), ageDays: round1(sessionAgeDays('crunchbase')) },
          clutch: { saved: hasSession('clutch'), ageDays: round1(sessionAgeDays('clutch')) },
          shopify: { saved: hasSession('shopify'), ageDays: round1(sessionAgeDays('shopify')) },
        },
        crunchbaseScrapeEnabled: config.crunchbase.allowScrape,
      });
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/stats$/,
    handle: ({ url, res }) => json(res, repo.stats(filtersFrom(url))),
  },
  {
    method: 'GET',
    pattern: /^\/api\/facets$/,
    handle: ({ res }) => json(res, repo.facets()),
  },
  {
    method: 'GET',
    pattern: /^\/api\/companies$/,
    handle: ({ url, res }) => json(res, repo.listCompanies(filtersFrom(url))),
  },
  {
    method: 'GET',
    pattern: /^\/api\/companies\/(\d+)$/,
    handle: ({ res }, m) => {
      const company = repo.getCompany(Number(m[1]));
      if (!company) return json(res, { error: 'not found' }, 404);
      json(res, company);
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/runs$/,
    handle: ({ url, res }) => json(res, repo.runs(numParam(url, 'limit') ?? 30)),
  },
  {
    method: 'GET',
    pattern: /^\/api\/export\.csv$/,
    handle: ({ url, res }) => {
      const rows = repo.exportRows(filtersFrom(url));
      const columns = [
        'id', 'name', 'domain', 'website', 'hq_city', 'hq_region', 'hq_country',
        'founded_year', 'employees_min', 'employees_max', 'rating', 'review_count',
        'hourly_rate_min', 'hourly_rate_max', 'min_project_size_usd',
        'total_funding_usd', 'last_funding_type', 'last_funding_date',
        'funding_rounds_count', 'cb_rank', 'operating_status', 'company_type',
        'linkedin', 'contact_email', 'phone', 'last_seen',
      ];
      const cell = (v: unknown) => {
        if (v == null) return '';
        const s = String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        [...columns, 'industries', 'services', 'sources'].join(','),
        ...rows.map((r) => {
          const row = r as Record<string, unknown>;
          return [
            ...columns.map((c) => cell(row[c])),
            cell((row.industries as string[] | undefined)?.join('; ')),
            cell((row.services as Array<{ name: string; pct?: number }> | undefined)
              ?.map((s) => (s.pct != null ? `${s.name} ${s.pct}%` : s.name)).join('; ')),
            cell((row.sources as string[] | undefined)?.join('; ')),
          ].join(',');
        }),
      ];
      const body = '﻿' + lines.join('\r\n'); // BOM so Excel reads UTF-8
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="companies-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
    },
  },
];

/* --------------------------- static assets -------------------------- */

function serveStatic({ url, res }: Ctx): boolean {
  if (!fs.existsSync(paths.webDist)) return false;

  const requested = url.pathname === '/' ? '/index.html' : url.pathname;
  const resolved = path.join(paths.webDist, path.normalize(requested).replace(/^([/\\])+/, ''));

  // Never serve outside the dist directory.
  if (!resolved.startsWith(paths.webDist)) {
    json(res, { error: 'forbidden' }, 403);
    return true;
  }

  const file = fs.existsSync(resolved) && fs.statSync(resolved).isFile()
    ? resolved
    // SPA fallback: unknown non-asset paths render the app shell.
    : path.join(paths.webDist, 'index.html');

  if (!fs.existsSync(file)) return false;

  const ext = path.extname(file).toLowerCase();
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
  });
  res.end(body);
  return true;
}

/* ------------------------------- server ------------------------------ */

export function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const ctx: Ctx = { url, req, res };

    // The dashboard is a local tool; allow the Vite dev server origin to call it.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    try {
      for (const route of routes) {
        if (req.method !== route.method) continue;
        const m = url.pathname.match(route.pattern);
        if (m) return route.handle(ctx, m);
      }

      if (url.pathname.startsWith('/api/')) {
        return json(res, { error: 'no such endpoint', path: url.pathname }, 404);
      }
      if (serveStatic(ctx)) return;

      json(res, {
        error: 'dashboard not built',
        hint: 'run `npm run build` for the bundled UI, or `npm run dev:web` for the dev server',
      }, 404);
    } catch (err) {
      log.error(`${req.method} ${url.pathname}: ${(err as Error).message}`);
      json(res, { error: (err as Error).message }, 500);
    }
  });
}

const round1 = (n: number | null) => (n == null ? null : Math.round(n * 10) / 10);

const isMain = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isMain) {
  const server = createServer();
  server.listen(config.port, config.host, () => {
    log.success(`dashboard  http://${config.host}:${config.port}`);
    log.info(`database   ${paths.db}`);
    if (!fs.existsSync(paths.webDist)) {
      log.warn('web/dist missing - run `npm run build` (or `npm run dev:web` for hot reload)');
    }
  });
}

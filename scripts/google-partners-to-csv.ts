/**
 * Scrape the Google Partners Directory to a CSV.
 *
 *   npx tsx scripts/google-partners-to-csv.ts [countryCode] [out.csv]
 *
 * The directory's front end is a React app, but it reads a public JSON API and
 * so do we - no browser, no parsing, and the values come back typed:
 *
 *   /api/v1/partners/filter/total/?country_codes=US   -> { data: 3976 }
 *   /api/v1/partners/filter/?country_codes=US&limit=100&offset=0
 *       -> { data: [ { company_name, company_website_url, premier_enabled, ... } ] }
 *
 * `limit` is capped at 100 server-side; anything larger returns an HTML error
 * page rather than JSON.
 */
import fs from 'node:fs';
import path from 'node:path';

const API = 'https://partnersdirectory.withgoogle.com/api/v1/partners/filter/';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
const PAGE_SIZE = 100;
const DELAY_MS = 250;

interface Partner {
  id?: string;
  company_name?: string;
  company_website_url?: string;
  premier_enabled?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<{ data: unknown }> {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${url}`);
  return res.json() as Promise<{ data: unknown }>;
}

/** Bare host, lower-cased and without the www. */
function domainOf(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

/**
 * The API returns company names HTML-escaped ("AB&amp;A Advertising"), which
 * is right for the web page and wrong for a CSV. 117 of 3,976 US names are
 * affected, almost all of them an ampersand.
 */
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    // Ampersand last, so "&amp;lt;" cannot decode twice into a tag.
    .replace(/&amp;/g, '&');
}

const cell = (v: unknown) => {
  if (v == null) return '';
  const s = decodeEntities(String(v));
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function main() {
  const country = (process.argv[2] || 'US').toUpperCase();
  const out = path.resolve(
    process.argv[3] || `data/google-partners-${country}-${new Date().toISOString().slice(0, 10)}.csv`,
  );

  const total = Number((await getJson(`${API}total/?country_codes=${country}`)).data) || 0;
  const premierTotal = Number((await getJson(`${API}total/?country_codes=${country}&premier=true`)).data) || 0;
  console.log(`${country}: ${total} partners (${premierTotal} premier)`);

  // Keyed by id so a shifting result window cannot duplicate a company.
  const seen = new Map<string, Partner>();

  for (let offset = 0; offset < total; offset += PAGE_SIZE) {
    const url = `${API}?country_codes=${country}&limit=${PAGE_SIZE}&offset=${offset}`;
    const rows = (await getJson(url)).data as Partner[];
    if (!Array.isArray(rows) || rows.length === 0) {
      console.log(`offset ${offset}: empty page, stopping early`);
      break;
    }
    for (const r of rows) {
      const key = r.id || `${r.company_name}|${r.company_website_url}`;
      if (!seen.has(key)) seen.set(key, r);
    }
    console.log(`offset ${String(offset).padStart(4)} -> ${rows.length} rows (${seen.size} unique)`);
    await sleep(DELAY_MS);
  }

  const partners = [...seen.values()].sort((a, b) =>
    String(a.company_name).localeCompare(String(b.company_name)),
  );

  const csv = [
    'company_name,company_domain,partner_type',
    ...partners.map((p) =>
      [
        cell(p.company_name),
        cell(domainOf(p.company_website_url)),
        // premier_enabled is the same flag that drives the directory's
        // "Premier Partner" badge; everyone else is a plain Google Partner.
        cell(p.premier_enabled ? 'Premier Partner 2026' : 'Google Partner'),
      ].join(','),
    ),
  ].join('\r\n');

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // BOM so Excel reads the UTF-8 company names correctly.
  fs.writeFileSync(out, '﻿' + csv, 'utf8');

  const premier = partners.filter((p) => p.premier_enabled).length;
  const withDomain = partners.filter((p) => domainOf(p.company_website_url)).length;
  console.log(
    `\n${partners.length} partners -> ${out}\n` +
      `  premier : ${premier}\n` +
      `  domains : ${withDomain}/${partners.length}`,
  );
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});

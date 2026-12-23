import { all, get } from '../db/index.js';
import { normalizeName, nameTokens, similarity, extractDomain } from './normalize.js';
import type { CompanyObservation } from './types.js';

/**
 * Entity resolution across sources. Clutch calls a company "Acme Software
 * Solutions" while Crunchbase has "Acme Software Solutions, Inc." - the same
 * business, two rows, unless we match them.
 *
 * Match order, strongest signal first:
 *   1. same registrable domain            -> certain
 *   2. same normalized name               -> near-certain
 *   3. fuzzy name >= 0.88 + same country  -> probable
 *   4. fuzzy name >= 0.94                 -> probable (country unknown)
 *
 * Below that we create a new company rather than risk a bad merge: a false
 * split is recoverable by a later `cli resolve` pass, a false merge is not.
 */

const FUZZY_WITH_COUNTRY = 0.88;
const FUZZY_WITHOUT_COUNTRY = 0.94;

interface MatchCandidate {
  id: number;
  canonical_name: string;
  normalized_name: string;
  domain: string | null;
  hq_country: string | null;
}

export interface MatchResult {
  companyId: number;
  confidence: 'domain' | 'exact-name' | 'fuzzy-name';
  score: number;
}

export function findMatch(obs: CompanyObservation): MatchResult | null {
  const domain = extractDomain(obs.website);
  const normalized = normalizeName(obs.name);
  if (!normalized) return null;

  // 1. Domain is the only signal strong enough to trust unconditionally.
  if (domain) {
    const hit = get<{ id: number }>(
      'SELECT id FROM companies WHERE domain = ? LIMIT 1',
      [domain],
    );
    if (hit) return { companyId: hit.id, confidence: 'domain', score: 1 };
  }

  // 2. Exact normalized-name equality - but never across a domain conflict.
  // "Apex Digital" at apexdigital.com and "Apex Digital" at apex-digital.co.uk
  // are two different agencies that happen to share a name.
  const exact = get<{ id: number }>(
    `SELECT id FROM companies
      WHERE normalized_name = ?
        AND (domain IS NULL OR ? IS NULL OR domain = ?)
      LIMIT 1`,
    [normalized, domain ?? null, domain ?? null],
  );
  if (exact) return { companyId: exact.id, confidence: 'exact-name', score: 1 };

  // 3/4. Fuzzy, restricted to rows sharing at least one name token so we never
  // scan the whole table.
  const tokens = nameTokens(normalized);
  if (tokens.length === 0) return null;

  const clauses = tokens.map(() => 'normalized_name LIKE ?').join(' OR ');
  const params = tokens.map((t) => `%${t}%`);
  const candidates = all<MatchCandidate>(
    `SELECT id, canonical_name, normalized_name, domain, hq_country
       FROM companies
      WHERE ${clauses}
      LIMIT 400`,
    params,
  );

  let best: MatchResult | null = null;
  for (const c of candidates) {
    // Two *different* known domains is positive evidence of two different
    // companies, whatever the names look like.
    if (domain && c.domain && domain !== c.domain) continue;

    const score = similarity(normalized, c.normalized_name);
    const sameCountry = Boolean(
      obs.hqCountry && c.hq_country &&
      obs.hqCountry.toLowerCase() === c.hq_country.toLowerCase(),
    );
    const threshold = sameCountry ? FUZZY_WITH_COUNTRY : FUZZY_WITHOUT_COUNTRY;

    if (score >= threshold && (!best || score > best.score)) {
      best = { companyId: c.id, confidence: 'fuzzy-name', score };
    }
  }
  return best;
}

/**
 * Second-pass de-duplication over rows already in the warehouse, for pairs the
 * streaming matcher missed (e.g. Clutch arrived with no website, Crunchbase
 * later supplied the domain). Returns the merge pairs it would apply.
 */
export function findDuplicatePairs(threshold = 0.92): Array<{ keep: number; drop: number; score: number }> {
  const rows = all<MatchCandidate>(
    `SELECT id, canonical_name, normalized_name, domain, hq_country FROM companies`,
  );

  // Bucket by first name token to keep the comparison count sane.
  const buckets = new Map<string, MatchCandidate[]>();
  for (const r of rows) {
    for (const token of nameTokens(r.normalized_name).slice(0, 2)) {
      const list = buckets.get(token) || [];
      list.push(r);
      buckets.set(token, list);
    }
  }

  const seen = new Set<string>();
  const pairs: Array<{ keep: number; drop: number; score: number }> = [];

  for (const list of buckets.values()) {
    if (list.length < 2 || list.length > 500) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.id === b.id) continue;
        if (a.domain && b.domain && a.domain !== b.domain) continue;

        const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const score = similarity(a.normalized_name, b.normalized_name);
        const sameDomain = Boolean(a.domain && b.domain && a.domain === b.domain);
        if (sameDomain || score >= threshold) {
          // Keep the lower id (first seen) as canonical.
          const [keep, drop] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
          pairs.push({ keep, drop, score: sameDomain ? 1 : score });
        }
      }
    }
  }
  return pairs;
}

import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Point the whole stack at a throwaway database before anything imports config.
const tmpDb = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mi-test-')), 'test.db');
process.env.DB_PATH = tmpDb;
process.env.LOG_LEVEL = 'silent';

type Norm = typeof import('../src/core/normalize.js');
type Ingest = typeof import('../src/core/ingest.js');
type Repo = typeof import('../src/db/repo.js');
type Db = typeof import('../src/db/index.js');
type Types = typeof import('../src/core/types.js');

let N: Norm;
let I: Ingest;
let R: Repo;
let D: Db;

before(async () => {
  N = await import('../src/core/normalize.js');
  I = await import('../src/core/ingest.js');
  R = await import('../src/db/repo.js');
  D = await import('../src/db/index.js');
  D.db(); // apply schema
});

describe('value parsing', () => {
  test('normalizeName strips legal suffixes and punctuation', () => {
    assert.equal(N.normalizeName('Acme Software Solutions, Inc.'), 'acme software solutions');
    assert.equal(N.normalizeName('Foo Bar Ltd Co'), 'foo bar');
    assert.equal(N.normalizeName('Café  Développement GmbH'), 'cafe developpement');
    assert.equal(N.normalizeName('R&D Labs'), 'r and d labs');
  });

  test('normalizeName collapses the same company written two ways', () => {
    assert.equal(
      N.normalizeName('Netguru S.A.'),
      N.normalizeName('Netguru'),
    );
  });

  test('extractDomain unwraps Clutch click-throughs and drops aggregators', () => {
    assert.equal(
      N.extractDomain('https://clutch.co/go-to-website/?u=https%3A%2F%2Fwww.acme.com%2Fhome'),
      'acme.com',
    );
    assert.equal(N.extractDomain('http://WWW.Acme.co.uk/path?x=1'), 'acme.co.uk');
    assert.equal(N.extractDomain('acme.io'), 'acme.io');
    // A LinkedIn URL is not the company's own domain.
    assert.equal(N.extractDomain('https://linkedin.com/company/acme'), undefined);
    assert.equal(N.extractDomain('not a url'), undefined);
  });

  test('parseMoney handles the shapes both sites emit', () => {
    assert.equal(N.parseMoney('$5,000+'), 5000);
    assert.equal(N.parseMoney('$1.2M'), 1_200_000);
    assert.equal(N.parseMoney('US$ 4.3 billion'), 4_300_000_000);
    assert.equal(N.parseMoney('381,000,000'), 381_000_000);
    assert.equal(N.parseMoney('250K'), 250_000);
    assert.equal(N.parseMoney('undisclosed'), undefined);
    assert.equal(N.parseMoney(''), undefined);
  });

  test('parseRange reads rate cards and headcount bands', () => {
    assert.deepEqual(N.parseRange('$25 - $49 / hr'), { min: 25, max: 49 });
    assert.deepEqual(N.parseRange('50 - 249'), { min: 50, max: 249 });
    assert.deepEqual(N.parseRange('10,000+'), { min: 10_000 });
    assert.deepEqual(N.parseRange('< $25 / hr'), { max: 25 });
    assert.deepEqual(N.parseRange(''), {});
  });

  test('parseLocation splits city/region/country', () => {
    assert.deepEqual(N.parseLocation('Lahore, Punjab, Pakistan'),
      { city: 'Lahore', region: 'Punjab', country: 'Pakistan' });
    assert.deepEqual(N.parseLocation('Berlin, Germany'),
      { city: 'Berlin', country: 'Germany' });
    assert.deepEqual(N.parseLocation('San Francisco, California, United States'),
      { city: 'San Francisco', region: 'California', country: 'United States' });
  });

  test('canonCountry folds aliases so grouping does not split a country', () => {
    assert.equal(N.canonCountry('USA'), 'United States');
    assert.equal(N.canonCountry('uk'), 'United Kingdom');
    assert.equal(N.canonCountry('Poland'), 'Poland');
  });

  test('parseDate normalises to ISO', () => {
    assert.equal(N.parseDate('2021-09-20'), '2021-09-20');
    assert.equal(N.parseDate('2019'), '2019-01-01');
    assert.equal(N.parseDate('Jun 2019'), '2019-06-01');
    assert.equal(N.parseDate('n/a'), undefined);
  });

  test('similarity separates near-matches from unrelated names', () => {
    const near = N.similarity('acme software', 'acme softwares');
    const unrelated = N.similarity('acme software', 'globex industries');
    // 0.897 for a trailing "s" on a short name. Worth knowing: that sits below
    // the 0.94 no-country ingest threshold, so such a pair stays split until a
    // `cli dedupe` pass - deliberate, since a bad merge is unrecoverable.
    assert.ok(near > 0.88 && near < 0.95, `near-match was ${near}`);
    assert.ok(unrelated < 0.3, `unrelated was ${unrelated}`);
    assert.ok(near > unrelated * 3);
  });
});

describe('cross-source ingest', () => {
  test('the same company from both sources becomes one row, matched on domain', () => {
    I.ingestOne({
      source: 'crunchbase',
      sourceKey: 'acme-labs',
      name: 'Acme Labs, Inc.',
      website: 'https://www.acmelabs.com',
      hqCity: 'Austin', hqCountry: 'United States',
      totalFundingUsd: 12_000_000,
      lastFundingType: 'Series A',
      foundedYear: 2015,
      employeesMin: 51, employeesMax: 100,
      industries: ['Software', 'SaaS'],
    });

    // Clutch spells the name differently and links through its redirector.
    const second = I.ingestOne({
      source: 'clutch',
      sourceKey: 'acme-labs-clutch',
      name: 'Acme Labs',
      website: 'https://clutch.co/go-to-website/?u=https%3A%2F%2Facmelabs.com',
      rating: 4.8,
      reviewCount: 27,
      hourlyRateMin: 50, hourlyRateMax: 99,
      minProjectSizeUsd: 25_000,
      services: [{ name: 'Mobile App Development', pct: 60 }, { name: 'UX/UI Design', pct: 40 }],
      verified: true,
    });

    assert.equal(second.created, false, 'should have matched the existing company');
    assert.equal(second.matchedBy, 'domain');

    const row = R.getCompany(second.companyId)!;
    assert.equal(row.name, 'Acme Labs, Inc.');
    // Crunchbase fields survive...
    assert.equal(row.total_funding_usd, 12_000_000);
    assert.equal(row.founded_year, 2015);
    // ...and Clutch fields are added alongside them.
    assert.equal(row.rating, 4.8);
    assert.equal(row.review_count, 27);
    assert.equal(row.hourly_rate_min, 50);
    assert.equal(row.verified, true);
    assert.deepEqual(row.sources, ['clutch', 'crunchbase']);
    assert.equal(row.services.length, 2);
  });

  test('a weaker source cannot overwrite an authoritative field', () => {
    const first = I.ingestOne({
      source: 'crunchbase',
      sourceKey: 'globex-cb',
      name: 'Globex Corporation',
      website: 'https://globex.io',
      totalFundingUsd: 50_000_000,
      foundedYear: 2010,
      employeesMin: 251, employeesMax: 500,
    });

    // Clutch is not authoritative for funding or founding year.
    I.ingestOne({
      source: 'clutch',
      sourceKey: 'globex-clutch',
      name: 'Globex',
      website: 'https://globex.io',
      totalFundingUsd: 1,
      foundedYear: 1999,
      employeesMin: 2, employeesMax: 9,
      rating: 4.2,
    });

    const row = R.getCompany(first.companyId)!;
    assert.equal(row.total_funding_usd, 50_000_000, 'funding must stay Crunchbase-owned');
    assert.equal(row.founded_year, 2010, 'founded year must stay Crunchbase-owned');
    assert.equal(row.employees_min, 251, 'headcount must stay Crunchbase-owned');
    assert.equal(row.rating, 4.2, 'but Clutch still contributes its own fields');
  });

  test('a source refreshing its own field does update it', () => {
    const first = I.ingestOne({
      source: 'clutch', sourceKey: 'initech', name: 'Initech',
      website: 'https://initech.dev', rating: 4.0, reviewCount: 5,
    });
    I.ingestOne({
      source: 'clutch', sourceKey: 'initech', name: 'Initech',
      website: 'https://initech.dev', rating: 4.9, reviewCount: 31,
    });
    const row = R.getCompany(first.companyId)!;
    assert.equal(row.rating, 4.9);
    assert.equal(row.review_count, 31);
  });

  test('different domains stay separate companies despite similar names', () => {
    const a = I.ingestOne({
      source: 'clutch', sourceKey: 'apex-one',
      name: 'Apex Digital', website: 'https://apexdigital.com', rating: 4.5,
    });
    const b = I.ingestOne({
      source: 'clutch', sourceKey: 'apex-two',
      name: 'Apex Digital', website: 'https://apex-digital.co.uk', rating: 4.1,
    });
    assert.notEqual(a.companyId, b.companyId, 'distinct domains must not be merged');
  });

  test('name-only match works when neither side has a website', () => {
    const a = I.ingestOne({
      source: 'crunchbase', sourceKey: 'nodomain-cb',
      name: 'Umbrella Analytics LLC', hqCountry: 'Canada', foundedYear: 2018,
    });
    const b = I.ingestOne({
      source: 'clutch', sourceKey: 'nodomain-clutch',
      name: 'Umbrella Analytics', hqCountry: 'Canada', rating: 4.6,
    });
    assert.equal(a.companyId, b.companyId);
    assert.equal(b.matchedBy, 'exact-name');
  });

  test('re-ingesting the same source key updates in place, never duplicates', () => {
    const before = R.stats({}).kpis.companies;
    I.ingestOne({
      source: 'crunchbase', sourceKey: 'acme-labs',
      name: 'Acme Labs, Inc.', website: 'https://www.acmelabs.com',
      totalFundingUsd: 18_000_000,
    });
    const after = R.stats({}).kpis;
    assert.equal(after.companies, before, 'company count must not grow');
    const row = D.get<{ total_funding_usd: number }>(
      'SELECT total_funding_usd FROM companies WHERE id = (SELECT company_id FROM source_records WHERE source_key = ?)',
      ['acme-labs'],
    );
    assert.equal(row?.total_funding_usd, 18_000_000, 'same source refreshes its own value');
  });

  test('reviews and funding rounds attach to the resolved company', () => {
    const res = I.ingestOne({
      source: 'clutch', sourceKey: 'reviewed-co', name: 'Reviewed Co',
      website: 'https://reviewed.co', rating: 4.7,
      reviews: [
        { externalId: 'r1', reviewer: 'CTO, FinTech Startup', rating: 5, body: 'Excellent delivery.', reviewDate: '2024-03-11' },
        { externalId: 'r2', reviewer: 'Head of Product', rating: 4.5, body: 'Strong team, minor delays.', reviewDate: '2024-06-02' },
      ],
      fundingRounds: [
        { externalId: 'seed', announcedDate: '2021-04-01', roundType: 'Seed', amountUsd: 2_000_000, investors: ['Foo Ventures'] },
      ],
    });
    const full = R.getCompany(res.companyId)!;
    assert.equal(full.reviews.length, 2);
    assert.equal(full.rounds.length, 1);
    assert.deepEqual((full.rounds[0] as { investors: string[] }).investors, ['Foo Ventures']);

    // Idempotent: same payload again must not duplicate children.
    I.ingestOne({
      source: 'clutch', sourceKey: 'reviewed-co', name: 'Reviewed Co',
      website: 'https://reviewed.co',
      reviews: [{ externalId: 'r1', reviewer: 'CTO, FinTech Startup', rating: 5, body: 'Excellent delivery.', reviewDate: '2024-03-11' }],
    });
    assert.equal(R.getCompany(res.companyId)!.reviews.length, 2);
  });
});

describe('dashboard queries', () => {
  test('filters scope the KPIs and the table identically', () => {
    const all = R.stats({});
    assert.ok(all.kpis.companies > 0);

    const rated = R.stats({ minRating: 4.5 });
    const listed = R.listCompanies({ minRating: 4.5, limit: 500 });
    assert.equal(rated.kpis.companies, listed.total,
      'stats and list must describe the same slice');
    assert.ok(listed.rows.every((r) => (r as { rating: number }).rating >= 4.5));
  });

  test('source filter matches the sources array, not a substring of a name', () => {
    const clutch = R.listCompanies({ source: 'clutch', limit: 500 });
    assert.ok(clutch.rows.every((r) => (r as { sources: string[] }).sources.includes('clutch')));
  });

  test('sorting puts unknown values last in both directions', () => {
    for (const dir of ['asc', 'desc'] as const) {
      const rows = R.listCompanies({ sort: 'rating', dir, limit: 500 }).rows as Array<{ rating: number | null }>;
      const firstNull = rows.findIndex((r) => r.rating == null);
      if (firstNull === -1) continue;
      assert.ok(
        rows.slice(firstNull).every((r) => r.rating == null),
        `nulls must be contiguous at the end (dir=${dir})`,
      );
    }
  });

  test('facets only offer values that exist', () => {
    const f = R.facets();
    assert.ok(f.countries.every((c) => c.n > 0));
    assert.ok(f.sources.every((s) => s.n > 0));
  });

  test('the streaming matcher links a near-name pair when both share a country', () => {
    // similarity('wayne enterprises','wayne enterprise') = 0.914, which clears
    // the 0.88 same-country threshold, so this pair never reaches dedupe.
    const a = I.ingestOne({ source: 'crunchbase', sourceKey: 'wayne-cb', name: 'Wayne Enterprises', hqCountry: 'United States' });
    const b = I.ingestOne({ source: 'clutch', sourceKey: 'wayne-clutch', name: 'Wayne Enterprise', hqCountry: 'United States', rating: 4.3 });
    assert.equal(a.companyId, b.companyId);
    assert.equal(b.matchedBy, 'fuzzy-name');
  });

  test('dedupe merges a split pair and keeps the children', () => {
    // The realistic split: neither side parsed a location, so ingest applied
    // the stricter no-country threshold (0.94) and 0.914 fell short. A later
    // dedupe pass at 0.90 is what catches it.
    I.ingestOne({ source: 'crunchbase', sourceKey: 'split-a', name: 'Soylent Green Labs', totalFundingUsd: 9_000_000 });
    I.ingestOne({
      source: 'clutch', sourceKey: 'split-b', name: 'Soylent Green Lab', rating: 4.3,
      reviews: [{ externalId: 'sg1', body: 'Good work.', rating: 4.3 }],
    });

    assert.equal(R.listCompanies({ q: 'Soylent', limit: 10 }).total, 2,
      'ingest should have left these split');

    const before = R.stats({}).kpis.companies;
    const pairs = I.dedupe(0.9);
    const after = R.stats({}).kpis.companies;

    assert.ok(pairs.length >= 1, 'should find at least the Soylent pair');
    assert.equal(after, before - pairs.length, 'one row removed per merged pair');

    // The surviving row carries both sides' data and the dropped row's reviews.
    const survivors = R.listCompanies({ q: 'Soylent', limit: 10 });
    assert.equal(survivors.total, 1);
    const merged = survivors.rows[0] as {
      id: number; total_funding_usd: number; rating: number; sources: string[];
    };
    assert.equal(merged.total_funding_usd, 9_000_000);
    assert.equal(merged.rating, 4.3);
    assert.deepEqual(merged.sources, ['clutch', 'crunchbase']);
    assert.equal(R.getCompany(merged.id)!.reviews.length, 1,
      'the dropped row\'s reviews must survive the merge');
  });
});

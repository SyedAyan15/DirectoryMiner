import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  useApi, toQuery,
  type Company, type Facets, type Filters, type Health, type Run, type Stats,
} from './lib/api';
import { compact, count, money, relative } from './lib/format';
import { FilterBar } from './components/FilterBar';
import { KpiRow } from './components/KpiRow';
import { ChartCard } from './components/ChartCard';
import { CompanyTable } from './components/CompanyTable';
import { CompanyDrawer } from './components/CompanyDrawer';
import { BarChart, ColumnChart } from './charts/BarChart';
import { LineChart } from './charts/LineChart';
import { ScatterChart, StackedBar, CoverageMeter } from './charts/ScatterChart';

type Theme = 'light' | 'dark' | 'system';

function useTheme() {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem('mi-theme') as Theme) || 'system',
  );
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', theme);
    localStorage.setItem('mi-theme', theme);
  }, [theme]);
  return { theme, setTheme };
}

const PAGE_SIZE = 50;

export default function App() {
  const { theme, setTheme } = useTheme();

  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState('rating');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const filterQuery = useMemo(() => toQuery(filters), [filters]);

  const health = useApi<Health>('/health');
  const facets = useApi<Facets>('/facets');
  const stats = useApi<Stats>(`/stats${filterQuery}`);
  const list = useApi<{ total: number; rows: Company[]; limit: number; offset: number }>(
    `/companies${toQuery({ ...filters, sort, dir, limit: PAGE_SIZE, offset })}`,
  );
  const runs = useApi<Run[]>('/runs?limit=12');

  // Any filter change resets pagination - page 7 of a different slice is noise.
  const onFilterChange = useCallback((next: Filters) => {
    setFilters(next);
    setOffset(0);
  }, []);

  const onSort = useCallback((key: string) => {
    if (key === sort) setDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else { setSort(key); setDir('desc'); }
    setOffset(0);
  }, [sort]);

  const onExport = useCallback(() => {
    window.location.href = `/api/export.csv${filterQuery}`;
  }, [filterQuery]);

  const s = stats.data;
  const isEmpty = health.data != null && health.data.counts.companies === 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">Market Intel</span>
          <span className="brand-sub">Crunchbase + Clutch</span>
        </div>

        <span className="topbar-spacer" />

        {health.data && (
          <>
            <span className="chip" title={`Database: ${health.data.db}`}>
              <span className="chip-dot ok" />
              {count(health.data.counts.companies)} companies
            </span>
            {(['clutch', 'crunchbase', 'shopify'] as const).map((src) => {
              const sess = health.data!.sessions[src];
              const stale = sess?.ageDays != null && sess.ageDays > 30;
              return (
                <span
                  className="chip"
                  key={src}
                  title={
                    sess?.saved
                      ? `Session saved ${sess.ageDays?.toFixed(1)} days ago${stale ? ' - may be expired, re-run `cli login`' : ''}`
                      : `No saved session. Run: npm run cli -- login ${src}`
                  }
                >
                  <span className={`chip-dot ${sess?.saved ? (stale ? 'warn' : 'ok') : 'off'}`} />
                  {src}
                </span>
              );
            })}
          </>
        )}

        <select
          className="select"
          value={theme}
          onChange={(e) => setTheme(e.target.value as Theme)}
          aria-label="Theme"
          style={{ minWidth: 96 }}
        >
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </header>

      <FilterBar
        filters={filters}
        facets={facets.data}
        matched={s?.kpis.companies ?? null}
        onChange={onFilterChange}
        onExport={onExport}
      />

      <main className="main">
        {(stats.error || list.error) && (
          <div className="card" style={{ borderColor: 'var(--critical)' }}>
            <strong>API error.</strong>{' '}
            <span style={{ color: 'var(--ink-2)' }}>{stats.error || list.error}</span>
          </div>
        )}

        {isEmpty ? <EmptyState /> : (
          <>
            {s && (
              <div className={stats.loading ? 'stale' : undefined}>
                <KpiRow stats={s} />
              </div>
            )}

            {s && (
              <div className={`grid grid-2 ${stats.loading ? 'stale' : ''}`}>
                <ChartCard
                  title="Service focus"
                  subtitle="Companies offering each service, from Clutch profiles"
                  rows={s.byService.map((d) => [d.label, count(d.value)])}
                  columns={['Service', 'Companies']}
                >
                  <BarChart
                    data={s.byService}
                    unit="Companies"
                    onSelect={(label) => onFilterChange({ ...filters, service: label })}
                  />
                </ChartCard>

                <ChartCard
                  title="Where they are"
                  subtitle="Companies by headquarters country"
                  rows={s.byCountry.map((d) => [d.label, count(d.value)])}
                  columns={['Country', 'Companies']}
                >
                  <BarChart
                    data={s.byCountry}
                    unit="Companies"
                    onSelect={(label) => onFilterChange({ ...filters, country: label })}
                  />
                </ChartCard>

                <ChartCard
                  title="Entry hourly rate"
                  subtitle="Distribution of the low end of each rate card"
                  rows={s.hourlyBands.map((d) => [d.label, count(d.value)])}
                  columns={['Rate band', 'Companies']}
                >
                  <ColumnChart data={s.hourlyBands} unit="Companies" />
                </ChartCard>

                <ChartCard
                  title="Headcount"
                  subtitle="Distribution by upper bound of the reported band"
                  rows={s.headcountBands.map((d) => [d.label, count(d.value)])}
                  columns={['Headcount', 'Companies']}
                >
                  <ColumnChart data={s.headcountBands} unit="Companies" />
                </ChartCard>

                <ChartCard
                  title="Rating vs review volume"
                  subtitle="A 5.0 from two reviews is not a 4.7 from ninety"
                  rows={s.ratingVsReviews.slice(0, 60).map((d) => [
                    d.name, `${d.rating.toFixed(1)} · ${count(d.reviews)} reviews`,
                  ])}
                  columns={['Company', 'Rating · reviews']}
                >
                  <ScatterChart data={s.ratingVsReviews} onSelect={setSelectedId} />
                </ChartCard>

                <ChartCard
                  title="Funding raised per quarter"
                  subtitle="From Crunchbase funding-round records in this slice"
                  rows={s.fundingByQuarter.map((d) => [
                    d.label, `${money(d.value)} · ${count(d.deals)} deals`,
                  ])}
                  columns={['Quarter', 'Raised · deals']}
                >
                  <LineChart
                    data={s.fundingByQuarter.map((d) => ({
                      label: d.label, value: d.value, extra: d.deals,
                    }))}
                    extraLabel="Deals"
                  />
                </ChartCard>

                {s.byIndustry.length > 0 && (
                  <ChartCard
                    title="Industries"
                    subtitle="Crunchbase category tags"
                    rows={s.byIndustry.map((d) => [d.label, count(d.value)])}
                    columns={['Industry', 'Companies']}
                  >
                    <BarChart
                      data={s.byIndustry}
                      unit="Companies"
                      onSelect={(label) => onFilterChange({ ...filters, industry: label })}
                    />
                  </ChartCard>
                )}

                {s.foundedByYear.length > 1 && (
                  <ChartCard
                    title="Founding year"
                    subtitle="Companies founded per year, 1990 onwards"
                    rows={s.foundedByYear.map((d) => [d.label, count(d.value)])}
                    columns={['Year', 'Companies']}
                  >
                    <ColumnChart
                      data={s.foundedByYear}
                      unit="Companies"
                      labelEvery={Math.max(1, Math.ceil(s.foundedByYear.length / 10))}
                    />
                  </ChartCard>
                )}

                <ChartCard
                  title="Source coverage"
                  subtitle="How many companies each platform contributed, and the overlap"
                  rows={s.bySource.map((d) => [d.label, count(d.value)])}
                  columns={['Source', 'Companies']}
                >
                  <StackedBar data={s.bySource} />
                </ChartCard>

                {s.coverage && (
                  <section className="card">
                    <header className="chart-head">
                      <div className="chart-titles">
                        <h3 className="chart-title">Field completeness</h3>
                        <div className="chart-sub">
                          Share of the {count(s.kpis.companies)} companies in this slice with each field resolved
                        </div>
                      </div>
                    </header>
                    <CoverageMeter label="Website"   filled={s.coverage.with_website}   total={s.kpis.companies} />
                    <CoverageMeter label="Country"   filled={s.coverage.with_country}   total={s.kpis.companies} />
                    <CoverageMeter label="Headcount" filled={s.coverage.with_employees} total={s.kpis.companies} />
                    <CoverageMeter label="Funding"   filled={s.coverage.with_funding}   total={s.kpis.companies} />
                    <CoverageMeter label="Rating"    filled={s.coverage.with_rating}    total={s.kpis.companies} />
                    <CoverageMeter label="Services"  filled={s.coverage.with_services}  total={s.kpis.companies} />
                  </section>
                )}
              </div>
            )}

            {s && s.topFunded.length > 0 && (
              <ChartCard
                title="Best funded in this slice"
                subtitle="Total raised, all rounds"
                rows={s.topFunded.map((c) => [c.name, money(c.total_funding_usd)])}
                columns={['Company', 'Raised']}
              >
                <BarChart
                  data={s.topFunded.map((c) => ({
                    label: c.name, value: c.total_funding_usd ?? 0,
                  }))}
                  valueFormat={money}
                  unit="Raised"
                  onSelect={(label) => {
                    const hit = s.topFunded.find((c) => c.name === label);
                    if (hit) setSelectedId(hit.id);
                  }}
                />
              </ChartCard>
            )}

            <section className="card">
              <header className="chart-head">
                <div className="chart-titles">
                  <h3 className="chart-title">Companies</h3>
                  <div className="chart-sub">
                    {list.data ? `${count(list.data.total)} matching` : 'Loading…'} · click a row for the full record
                  </div>
                </div>
              </header>
              <div className={list.loading ? 'stale' : undefined}>
                {list.data && (
                  <CompanyTable
                    rows={list.data.rows}
                    total={list.data.total}
                    offset={list.data.offset}
                    limit={list.data.limit}
                    sort={sort}
                    dir={dir}
                    selectedId={selectedId}
                    onSort={onSort}
                    onPage={setOffset}
                    onSelect={setSelectedId}
                  />
                )}
              </div>
            </section>

            {runs.data && runs.data.length > 0 && (
              <section className="card">
                <header className="chart-head">
                  <div className="chart-titles">
                    <h3 className="chart-title">Collection runs</h3>
                    <div className="chart-sub">Every scrape and import, newest first</div>
                  </div>
                  <button className="btn btn-ghost" onClick={() => { runs.reload(); health.reload(); }}>
                    Refresh
                  </button>
                </header>
                {runs.data.map((r) => (
                  <div className="run-row" key={r.id}>
                    <span className="mono">#{r.id}</span>
                    <span>{r.source}</span>
                    <span className="mono">{r.mode}</span>
                    <span className="run-target" title={r.target ?? ''}>
                      {r.target ?? '—'}
                      {r.errors.length > 0 && (
                        <span style={{ color: 'var(--warning)' }}> · {r.errors.length} warning(s)</span>
                      )}
                    </span>
                    <span className="run-status">
                      <span className={`chip-dot ${
                        r.status === 'ok' ? 'ok' : r.status === 'running' ? 'warn' : 'off'
                      }`} />
                      {r.status}
                    </span>
                    <span className="run-when" style={{ color: 'var(--muted)' }}>
                      {compact(r.items)} items · {relative(r.started_at)}
                    </span>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </main>

      {selectedId != null && (
        <CompanyDrawer id={selectedId} onClose={() => setSelectedId(null)} />
      )}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="card empty-state">
      <div className="empty-title">No data yet</div>
      <p className="empty-text">
        The warehouse is empty. Load Clutch and Crunchbase data with the CLI, then this
        dashboard fills in. Clutch directory pages are largely public; for Crunchbase the
        CSV-export path carries no account risk.
      </p>
      <pre className="empty-code">{`# Clutch: scrape a directory you have already filtered
npm run cli -- clutch --url "https://clutch.co/developers/mobile-app" --pages 3

# Crunchbase: drop saved-search CSV exports in data/imports, then
npm run cli -- import:crunchbase data/imports

# merge records that describe the same company
npm run cli -- dedupe`}</pre>
    </div>
  );
}

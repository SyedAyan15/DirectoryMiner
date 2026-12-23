import type { Facets, Filters } from '../lib/api';
import { count } from '../lib/format';

/**
 * One filter row above everything it scopes. Changing anything here re-scopes
 * the KPIs, every chart and the table together - never a per-chart filter.
 */
export function FilterBar({
  filters,
  facets,
  matched,
  onChange,
  onExport,
}: {
  filters: Filters;
  facets: Facets | null;
  matched: number | null;
  onChange: (next: Filters) => void;
  onExport: () => void;
}) {
  const set = <K extends keyof Filters>(key: K, value: Filters[K]) =>
    onChange({ ...filters, [key]: value });

  const active = Object.entries(filters).filter(
    ([, v]) => v != null && v !== '' && v !== false,
  ).length;

  return (
    <div className="filters">
      <div className="field">
        <input
          className="input input-search"
          type="search"
          placeholder="Search name, domain, city, service…"
          value={filters.q ?? ''}
          onChange={(e) => set('q', e.target.value || undefined)}
          aria-label="Search companies"
        />
      </div>

      <select
        className="select"
        value={filters.source ?? ''}
        onChange={(e) => set('source', e.target.value || undefined)}
        aria-label="Source"
      >
        <option value="">All sources</option>
        {(facets?.sources ?? []).map((s) => (
          <option key={s.value} value={s.value}>
            {s.value === 'crunchbase' ? 'Crunchbase' : 'Clutch'} ({count(s.n)})
          </option>
        ))}
      </select>

      <select
        className="select"
        value={filters.country ?? ''}
        onChange={(e) => set('country', e.target.value || undefined)}
        aria-label="Country"
      >
        <option value="">All countries</option>
        {(facets?.countries ?? []).map((c) => (
          <option key={c.value} value={c.value}>{c.value} ({count(c.n)})</option>
        ))}
      </select>

      {(facets?.services.length ?? 0) > 0 && (
        <select
          className="select"
          value={filters.service ?? ''}
          onChange={(e) => set('service', e.target.value || undefined)}
          aria-label="Service focus"
        >
          <option value="">All services</option>
          {facets!.services.map((s) => (
            <option key={s.value} value={s.value}>{s.value} ({count(s.n)})</option>
          ))}
        </select>
      )}

      {(facets?.industries.length ?? 0) > 0 && (
        <select
          className="select"
          value={filters.industry ?? ''}
          onChange={(e) => set('industry', e.target.value || undefined)}
          aria-label="Industry"
        >
          <option value="">All industries</option>
          {facets!.industries.map((s) => (
            <option key={s.value} value={s.value}>{s.value} ({count(s.n)})</option>
          ))}
        </select>
      )}

      <select
        className="select"
        value={filters.minRating ?? ''}
        onChange={(e) => set('minRating', e.target.value ? Number(e.target.value) : undefined)}
        aria-label="Minimum rating"
      >
        <option value="">Any rating</option>
        <option value="4.8">4.8+</option>
        <option value="4.5">4.5+</option>
        <option value="4">4.0+</option>
        <option value="3.5">3.5+</option>
      </select>

      <select
        className="select"
        value={filters.minReviews ?? ''}
        onChange={(e) => set('minReviews', e.target.value ? Number(e.target.value) : undefined)}
        aria-label="Minimum reviews"
      >
        <option value="">Any reviews</option>
        <option value="5">5+ reviews</option>
        <option value="10">10+ reviews</option>
        <option value="25">25+ reviews</option>
      </select>

      <select
        className="select"
        value={filters.maxHourly ?? ''}
        onChange={(e) => set('maxHourly', e.target.value ? Number(e.target.value) : undefined)}
        aria-label="Maximum hourly rate"
      >
        <option value="">Any rate</option>
        <option value="25">≤ $25/hr</option>
        <option value="50">≤ $50/hr</option>
        <option value="100">≤ $100/hr</option>
        <option value="150">≤ $150/hr</option>
      </select>

      <label className={`toggle ${filters.hasFunding ? 'on' : ''}`}>
        <input
          type="checkbox"
          checked={Boolean(filters.hasFunding)}
          onChange={(e) => set('hasFunding', e.target.checked || undefined)}
        />
        Funded
      </label>

      <label className={`toggle ${filters.verifiedOnly ? 'on' : ''}`}>
        <input
          type="checkbox"
          checked={Boolean(filters.verifiedOnly)}
          onChange={(e) => set('verifiedOnly', e.target.checked || undefined)}
        />
        Verified
      </label>

      {active > 0 && (
        <button className="btn btn-ghost" onClick={() => onChange({})}>
          Clear{active > 1 ? ` (${active})` : ''}
        </button>
      )}

      <span className="filter-count">
        {matched == null ? '' : `${count(matched)} companies`}
      </span>
      <button className="btn" onClick={onExport} title="Download the current slice as CSV">
        Export CSV
      </button>
    </div>
  );
}

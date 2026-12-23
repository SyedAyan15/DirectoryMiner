import type { Company } from '../lib/api';
import { compact, count, money, range, rating as fmtRating, relative } from '../lib/format';

const COLUMNS: Array<{ key: string; label: string; sort?: string; num?: boolean }> = [
  { key: 'name', label: 'Company', sort: 'name' },
  { key: 'location', label: 'Location', sort: 'country' },
  { key: 'rating', label: 'Rating', sort: 'rating', num: true },
  { key: 'reviews', label: 'Reviews', sort: 'reviews', num: true },
  { key: 'hourly', label: 'Rate', sort: 'hourly', num: true },
  { key: 'employees', label: 'Headcount', sort: 'employees', num: true },
  { key: 'funding', label: 'Funding', sort: 'funding', num: true },
  { key: 'founded', label: 'Founded', sort: 'founded', num: true },
  { key: 'sources', label: 'Sources' },
  { key: 'seen', label: 'Updated', sort: 'updated', num: true },
];

export function CompanyTable({
  rows,
  total,
  offset,
  limit,
  sort,
  dir,
  selectedId,
  onSort,
  onPage,
  onSelect,
}: {
  rows: Company[];
  total: number;
  offset: number;
  limit: number;
  sort: string;
  dir: 'asc' | 'desc';
  selectedId: number | null;
  onSort: (key: string) => void;
  onPage: (offset: number) => void;
  onSelect: (id: number) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="chart-empty" style={{ minHeight: 120 }}>
        No companies match these filters.
      </div>
    );
  }

  return (
    <>
      <div className="table-scroll">
        <table className="data">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th
                  key={c.key}
                  className={c.sort ? 'sortable' : ''}
                  style={c.num ? { textAlign: 'right' } : undefined}
                  onClick={c.sort ? () => onSort(c.sort!) : undefined}
                  aria-sort={
                    c.sort && sort === c.sort
                      ? dir === 'asc' ? 'ascending' : 'descending'
                      : undefined
                  }
                >
                  {c.label}
                  {c.sort === sort && (
                    <span className="arrow">{dir === 'asc' ? '▲' : '▼'}</span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                className={selectedId === r.id ? 'selected' : ''}
                onClick={() => onSelect(r.id)}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(r.id);
                  }
                }}
              >
                <td className="name">
                  {r.name}
                  {r.verified && <span className="badge badge-verified" title="Verified on Clutch">✓</span>}
                  {r.domain && <div className="sub">{r.domain}</div>}
                </td>
                <td>
                  {r.hq_city ? `${r.hq_city}, ` : ''}{r.hq_country ?? '—'}
                </td>
                <td className="num">
                  {r.rating != null ? (
                    <span className="rating">
                      {fmtRating(r.rating)}
                      <span className="rating-bar">
                        <span style={{ width: `${(r.rating / 5) * 100}%` }} />
                      </span>
                    </span>
                  ) : '—'}
                </td>
                <td className="num">{r.review_count != null ? count(r.review_count) : '—'}</td>
                <td className="num">
                  {r.hourly_rate_min != null
                    ? range(r.hourly_rate_min, r.hourly_rate_max, '$', '/hr')
                    : '—'}
                </td>
                <td className="num">{range(r.employees_min, r.employees_max)}</td>
                <td className="num">{money(r.total_funding_usd)}</td>
                <td className="num">{r.founded_year ?? '—'}</td>
                <td>
                  {r.sources.map((s) => (
                    <span key={s} className={`badge badge-src-${s}`}>
                      {s === 'crunchbase' ? 'CB' : 'Clutch'}
                    </span>
                  ))}
                </td>
                <td className="num">{relative(r.last_seen)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="pager">
        <span>
          {count(offset + 1)}–{count(Math.min(offset + rows.length, total))} of {count(total)}
        </span>
        <span className="pager-spacer" />
        <button className="btn" disabled={offset === 0}
                onClick={() => onPage(Math.max(0, offset - limit))}>
          Previous
        </button>
        <button className="btn" disabled={offset + limit >= total}
                onClick={() => onPage(offset + limit)}>
          Next
        </button>
      </div>
    </>
  );
}

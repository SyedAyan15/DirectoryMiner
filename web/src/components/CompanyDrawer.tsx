import { useEffect } from 'react';
import { useApi, type CompanyDetail } from '../lib/api';
import { count, date, money, moneyExact, range, rating as fmtRating } from '../lib/format';

export function CompanyDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const { data, error } = useApi<CompanyDetail>(`/companies/${id}`);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true"
             aria-label={data ? data.name : 'Company detail'}>
        <header className="drawer-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="drawer-title">{data?.name ?? 'Loading…'}</div>
            <div className="drawer-sub">
              {data?.tagline || data?.domain || ''}
            </div>
            <div style={{ marginTop: 7 }}>
              {data?.sources.map((s) => (
                <span key={s} className={`badge badge-src-${s}`}>
                  {s === 'crunchbase' ? 'Crunchbase' : 'Clutch'}
                </span>
              ))}
              {data?.verified && <span className="badge badge-verified">✓ Verified</span>}
            </div>
          </div>
          <button className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">✕</button>
        </header>

        <div className="drawer-body">
          {error && <p style={{ color: 'var(--critical)' }}>{error}</p>}
          {!data && !error && <p style={{ color: 'var(--muted)' }}>Loading…</p>}

          {data && (
            <>
              {data.description && (
                <p style={{ marginTop: 0, color: 'var(--ink-2)', fontSize: 13, lineHeight: 1.55 }}>
                  {data.description}
                </p>
              )}

              <dl className="kv">
                <dt>Website</dt>
                <dd>
                  {data.website
                    ? <a href={data.website} target="_blank" rel="noreferrer noopener">{data.domain ?? data.website}</a>
                    : '—'}
                </dd>

                <dt>Headquarters</dt>
                <dd>
                  {[data.hq_city, data.hq_region, data.hq_country].filter(Boolean).join(', ') || '—'}
                </dd>

                <dt>Founded</dt>
                <dd>{data.founded_year ?? '—'}</dd>

                <dt>Headcount</dt>
                <dd>{range(data.employees_min, data.employees_max)}</dd>

                <dt>Rating</dt>
                <dd>
                  {data.rating != null
                    ? `${fmtRating(data.rating)} from ${count(data.review_count ?? 0)} reviews`
                    : '—'}
                </dd>

                <dt>Hourly rate</dt>
                <dd>{data.hourly_rate_min != null ? range(data.hourly_rate_min, data.hourly_rate_max, '$', '/hr') : '—'}</dd>

                <dt>Min project</dt>
                <dd>{money(data.min_project_size_usd)}</dd>

                <dt>Total funding</dt>
                <dd>
                  {data.total_funding_usd
                    ? `${moneyExact(data.total_funding_usd)}${data.funding_rounds_count ? ` over ${data.funding_rounds_count} rounds` : ''}`
                    : '—'}
                </dd>

                <dt>Last round</dt>
                <dd>
                  {data.last_funding_type
                    ? `${data.last_funding_type}${data.last_funding_date ? ` · ${date(data.last_funding_date)}` : ''}`
                    : '—'}
                </dd>

                <dt>CB rank</dt>
                <dd>{data.cb_rank != null ? `#${count(data.cb_rank)}` : '—'}</dd>

                <dt>Contact</dt>
                <dd>
                  {data.contact_email
                    ? <a href={`mailto:${data.contact_email}`}>{data.contact_email}</a>
                    : '—'}
                  {data.phone ? ` · ${data.phone}` : ''}
                </dd>

                <dt>LinkedIn</dt>
                <dd>
                  {data.linkedin
                    ? <a href={data.linkedin} target="_blank" rel="noreferrer noopener">Profile</a>
                    : '—'}
                </dd>
              </dl>

              {data.services.length > 0 && (
                <>
                  <div className="sub-head">Service focus</div>
                  {data.services.map((s) => (
                    <div className="service-row" key={s.name}>
                      <span className="service-name">{s.name}</span>
                      {s.pct != null && (
                        <>
                          <span className="service-track">
                            <span className="service-fill" style={{ width: `${s.pct}%` }} />
                          </span>
                          <span className="service-pct">{s.pct}%</span>
                        </>
                      )}
                    </div>
                  ))}
                </>
              )}

              {data.industries.length > 0 && (
                <>
                  <div className="sub-head">Industries</div>
                  <div>
                    {data.industries.map((i) => <span className="badge" key={i}>{i}</span>)}
                  </div>
                </>
              )}

              {data.rounds.length > 0 && (
                <>
                  <div className="sub-head">Funding rounds ({data.rounds.length})</div>
                  <table className="mini">
                    <thead>
                      <tr><th>Date</th><th>Round</th><th style={{ textAlign: 'right' }}>Amount</th></tr>
                    </thead>
                    <tbody>
                      {data.rounds.map((r) => (
                        <tr key={r.id}>
                          <td>{date(r.announced_date)}</td>
                          <td>
                            {r.round_type ?? '—'}
                            {r.lead_investors.length > 0 && (
                              <div className="sub">Lead: {r.lead_investors.join(', ')}</div>
                            )}
                          </td>
                          <td className="num">{money(r.amount_usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              {data.reviews.length > 0 && (
                <>
                  <div className="sub-head">Reviews ({data.reviews.length})</div>
                  {data.reviews.map((r) => (
                    <div className="review" key={r.id}>
                      <div className="review-top">
                        <span className="review-who">
                          {r.title || r.reviewer || 'Client review'}
                        </span>
                        <span className="review-meta">
                          {r.rating != null ? `${fmtRating(r.rating)} · ` : ''}
                          {date(r.review_date)}
                        </span>
                      </div>
                      {(r.project_budget || r.project_length) && (
                        <div className="sub" style={{ marginBottom: 4 }}>
                          {[r.project_budget, r.project_length].filter(Boolean).join(' · ')}
                        </div>
                      )}
                      <div className="review-body">{r.body}</div>
                    </div>
                  ))}
                </>
              )}

              <div className="sub-head">Provenance</div>
              <table className="mini">
                <thead>
                  <tr><th>Source</th><th>Key</th><th style={{ textAlign: 'right' }}>Fetched</th></tr>
                </thead>
                <tbody>
                  {data.sourceRecords.map((s) => (
                    <tr key={`${s.source}:${s.source_key}`}>
                      <td>{s.source}</td>
                      <td>
                        {s.url
                          ? <a href={s.url} target="_blank" rel="noreferrer noopener">{s.source_key}</a>
                          : s.source_key}
                      </td>
                      <td className="num">{date(s.fetched_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

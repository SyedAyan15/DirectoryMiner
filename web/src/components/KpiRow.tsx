import type { Stats } from '../lib/api';
import { compact, count, money, rating } from '../lib/format';

/**
 * The dashboard's figure row. Exactly one hero figure (the company count -
 * the number every other panel is a cut of); the rest are stat tiles.
 *
 * These are numbers, not charts: a one-bar bar chart for "companies" would be
 * the classic form mistake.
 */
export function KpiRow({ stats }: { stats: Stats }) {
  const k = stats.kpis;

  const tiles: Array<{ label: string; value: string; sub?: string }> = [
    {
      label: 'Avg rating',
      value: rating(k.avgRating),
      sub: k.ratedCompanies > 0
        ? `across ${count(k.ratedCompanies)} rated`
        : 'no Clutch data yet',
    },
    {
      label: 'Reviews tracked',
      value: compact(k.totalReviews),
      sub: k.totalReviews > 0 ? 'from Clutch profiles' : 'run a Clutch scrape',
    },
    {
      label: 'Funding tracked',
      value: money(k.totalFunding),
      sub: k.fundedCompanies > 0
        ? `${count(k.fundedCompanies)} funded companies`
        : 'no Crunchbase funding yet',
    },
    {
      label: 'Avg entry rate',
      value: k.avgHourly != null ? `$${Math.round(k.avgHourly)}` : '—',
      sub: k.avgHourly != null ? 'per hour, low end' : 'no rate cards yet',
    },
    {
      label: 'Countries',
      value: count(k.countries),
      sub: 'with a resolved HQ',
    },
  ];

  return (
    <div className="grid grid-kpi">
      <div className="card tile tile-hero">
        <div className="tile-label">Companies</div>
        <div className="tile-value">{count(k.companies)}</div>
        <div className="tile-sub">in the current slice</div>
      </div>
      {tiles.map((t) => (
        <div className="card tile" key={t.label}>
          <div className="tile-label">{t.label}</div>
          <div className="tile-value">{t.value}</div>
          {t.sub && <div className="tile-sub">{t.sub}</div>}
        </div>
      ))}
    </div>
  );
}

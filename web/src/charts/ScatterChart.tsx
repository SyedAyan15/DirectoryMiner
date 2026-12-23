import { EmptyChart, GridLines, SERIES, Tooltip, useMeasure, useTooltip } from './primitives';
import { compact, count, money, rating as fmtRating, ticks as niceTicks } from '../lib/format';

export interface ScatterPoint {
  id: number;
  name: string;
  rating: number;
  reviews: number;
  funding: number | null;
}

/**
 * Rating against review volume - the credibility view: a 5.0 from two reviews
 * is not a 4.7 from ninety.
 *
 * One series, so slot 1 throughout and no legend. Review count is log-scaled
 * because it spans orders of magnitude; the axis is labelled with real counts
 * so the compression is legible rather than hidden.
 */
export function ScatterChart({
  data,
  height = 260,
  onSelect,
}: {
  data: ScatterPoint[];
  height?: number;
  onSelect?: (id: number) => void;
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const { tip, show, hide } = useTooltip();

  if (data.length === 0) {
    return <EmptyChart message="No rated companies with reviews in this slice. Clutch data supplies ratings." />;
  }

  const L = 34, R = 14, T = 14, AXIS_H = 26;
  const plotW = Math.max(20, width - L - R);
  const plotH = height - T - AXIS_H;

  const maxReviews = Math.max(...data.map((d) => d.reviews), 10);
  const logMax = Math.log10(maxReviews + 1);
  const xAt = (reviews: number) => L + (Math.log10(reviews + 1) / logMax) * plotW;

  /*
   * Fit the y domain to the data instead of pinning it at 3.0. Directory
   * ratings cluster hard in 4.5-5.0, and a fixed 3-5 axis squeezed every point
   * into the top fifth of the plot - the differences that matter became
   * invisible. Snapped to a half-star below the minimum, and never wider than
   * a 0.5 band so the cloud always has room to spread.
   */
  const lowest = Math.min(...data.map((d) => d.rating));
  const minR = Math.min(4.5, Math.floor(lowest * 2) / 2);
  const step = 5 - minR <= 0.5 ? 0.1 : 5 - minR <= 1.5 ? 0.25 : 0.5;
  const yAt = (r: number) => T + plotH - ((r - minR) / (5 - minR)) * plotH;

  const yTicks: number[] = [];
  for (let v = minR; v <= 5.001; v += step) yTicks.push(Math.round(v * 100) / 100);

  const xTicks = [1, 10, 100, 1000].filter((v) => v <= maxReviews * 1.4);

  return (
    <div ref={ref} className="chart-body">
      {width > 0 && (
        <svg width={width} height={height} role="img"
             aria-label={`Scatter plot of rating against review count for ${data.length} companies`}>
          <GridLines ticks={yTicks} scale={yAt} x0={L} x1={width - R} />

          {yTicks.map((t) => (
            <text key={t} className="axis-text" x={L - 7} y={yAt(t)} textAnchor="end" dominantBaseline="central">
              {t.toFixed(step < 0.25 ? 1 : t % 1 === 0 ? 1 : 2)}
            </text>
          ))}

          <line className="axisline" x1={L} x2={width - R} y1={T + plotH} y2={T + plotH} />
          {xTicks.map((t) => (
            <text key={t} className="axis-text" x={xAt(t)} y={T + plotH + 14} textAnchor="middle">
              {count(t)}
            </text>
          ))}
          <text className="axis-text" x={L + plotW / 2} y={height - 2} textAnchor="middle">
            reviews (log scale)
          </text>

          {data.map((d) => {
            const cx = xAt(d.reviews);
            const cy = yAt(d.rating);
            return (
              <g key={d.id}
                 onMouseMove={(e) => show(e, d.name, [
                   { label: 'Rating', value: fmtRating(d.rating) },
                   { label: 'Reviews', value: count(d.reviews) },
                   ...(d.funding ? [{ label: 'Funding', value: money(d.funding) }] : []),
                 ])}
                 onMouseLeave={hide}
                 onClick={onSelect ? () => onSelect(d.id) : undefined}
                 style={onSelect ? { cursor: 'pointer' } : undefined}
              >
                {/* A generous invisible hit target - an 8px dot you must land
                    on dead-centre is a pinpoint target. */}
                <circle className="mark-hit" cx={cx} cy={cy} r={13} />
                <circle className="dot-ring" cx={cx} cy={cy} r={4.5}
                        fill={SERIES[0]} opacity={0.85} />
              </g>
            );
          })}
        </svg>
      )}
      <Tooltip tip={tip} />
    </div>
  );
}

/**
 * A single 100%-wide stacked bar for source coverage. Three segments, so a
 * legend is present and each segment is direct-labelled where the text fits -
 * which also satisfies the relief rule for the light-mode aqua slot.
 */
export function StackedBar({
  data,
  height = 30,
}: {
  data: Array<{ label: string; value: number }>;
  height?: number;
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const { tip, show, hide } = useTooltip();

  const rows = data.filter((d) => d.value > 0);
  const total = rows.reduce((s, d) => s + d.value, 0);
  if (total === 0) return <EmptyChart message="Nothing ingested yet." />;

  const GAP = 2; // surface gap does the separating, never a border
  let cursor = 0;

  return (
    <div ref={ref} className="chart-body">
      {width > 0 && (
        <>
          <svg width={width} height={height} role="img" aria-label="Source coverage">
            {rows.map((d, i) => {
              const w = Math.max(2, (d.value / total) * (width - GAP * (rows.length - 1)));
              const x = cursor;
              cursor += w + GAP;
              const pct = Math.round((d.value / total) * 100);
              const label = `${pct}%`;
              // Only label inside the segment when the text actually fits.
              const fits = w > 34;
              return (
                <g key={d.label}
                   onMouseMove={(e) => show(e, d.label, [
                     { label: 'Companies', value: compact(d.value) },
                     { label: 'Share', value: `${pct}%` },
                   ])}
                   onMouseLeave={hide}
                >
                  <rect x={x} y={0} width={w} height={height} rx={3}
                        fill={SERIES[i % SERIES.length]} />
                  {fits && (
                    <text x={x + w / 2} y={height / 2} textAnchor="middle"
                          dominantBaseline="central"
                          style={{ fill: '#fff', fontSize: 11, fontWeight: 600 }}>
                      {label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          <div className="legend">
            {rows.map((d, i) => (
              <span className="legend-item" key={d.label}>
                <span className="legend-swatch" style={{ background: SERIES[i % SERIES.length] }} />
                {d.label} <b style={{ fontVariantNumeric: 'tabular-nums' }}>{compact(d.value)}</b>
              </span>
            ))}
          </div>
        </>
      )}
      <Tooltip tip={tip} />
    </div>
  );
}

/** Coverage meter: fill carries completeness, track is a lighter same-hue step. */
export function CoverageMeter({
  label, filled, total,
}: { label: string; filled: number; total: number }) {
  const pct = total > 0 ? Math.round((filled / total) * 100) : 0;
  return (
    <div className="service-row">
      <span className="service-name">{label}</span>
      <span className="service-track">
        <span className="service-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="service-pct">{pct}%</span>
    </div>
  );
}

/** 12-point sparkline for a stat tile. Current period in the accent. */
export function Sparkline({ values, width = 88, height = 26 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const xAt = (i: number) => (i / (values.length - 1)) * (width - 6) + 3;
  const yAt = (v: number) => height - 3 - ((v - min) / span) * (height - 8);
  const path = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i)},${yAt(v)}`).join(' ');
  const lastX = xAt(values.length - 1);
  const lastY = yAt(values[values.length - 1]);
  return (
    <svg className="tile-spark" width={width} height={height} aria-hidden="true">
      <path d={path} fill="none" stroke="var(--axis)" strokeWidth={1.5} strokeLinecap="round" />
      <circle className="dot-ring" cx={lastX} cy={lastY} r={3.5} fill={SERIES[0]} />
    </svg>
  );
}

export { niceTicks };

import { barPath, EmptyChart, MAX_MARK, useMeasure, useTooltip, Tooltip, SERIES } from './primitives';
import { compact, textWidth, truncate } from '../lib/format';

export interface BarDatum { label: string; value: number }

/**
 * Horizontal bars for nominal categories with long labels (services,
 * countries, industries).
 *
 * One series -> one color (slot 1) for every bar. Deliberately NOT a
 * darker-where-bigger ramp: that would double-encode length as hue and burn
 * the only free channel on information the bar length already carries.
 */
export function BarChart({
  data,
  valueFormat = (n: number) => compact(n),
  unit = '',
  maxRows = 12,
  onSelect,
}: {
  data: BarDatum[];
  valueFormat?: (n: number) => string;
  unit?: string;
  maxRows?: number;
  onSelect?: (label: string) => void;
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const { tip, show, hide } = useTooltip();

  const rows = data.slice(0, maxRows);
  if (rows.length === 0) return <EmptyChart message="No data in this slice yet." />;

  const LABEL_W = Math.min(150, Math.max(90, Math.round(width * 0.32)));
  const VALUE_W = 46;
  const ROW_H = 28;
  const PAD_R = 8;
  const plotW = Math.max(40, width - LABEL_W - VALUE_W - PAD_R);
  const height = rows.length * ROW_H;
  const max = Math.max(...rows.map((r) => r.value), 1);
  const scale = (v: number) => (v / max) * plotW;
  const barH = Math.min(MAX_MARK, ROW_H - 10);

  return (
    <div ref={ref} className="chart-body">
      {width > 0 && (
        <svg width={width} height={height} role="img"
             aria-label={`Bar chart of ${rows.length} categories`}>
          {rows.map((row, i) => {
            const y = i * ROW_H;
            const w = Math.max(2, scale(row.value));
            const label = truncate(row.label, Math.floor(LABEL_W / 6.4));
            return (
              <g
                key={row.label}
                className="mark-row"
                onMouseMove={(e) => show(e, row.label, [
                  { label: unit || 'Value', value: valueFormat(row.value) },
                  { label: 'Share', value: `${Math.round((row.value / max) * 100)}% of top` },
                ])}
                onMouseLeave={hide}
                onClick={onSelect ? () => onSelect(row.label) : undefined}
                style={onSelect ? { cursor: 'pointer' } : undefined}
              >
                {/* Full-row hit target - much bigger than the bar itself. */}
                <rect className="mark-hit" x={0} y={y} width={width} height={ROW_H} />
                <rect className="mark-echo" x={0} y={y + 1} width={width} height={ROW_H - 2} rx={4} />

                <text className="axis-label" x={0} y={y + ROW_H / 2} dominantBaseline="central">
                  {label}
                </text>
                <path
                  className="bar"
                  d={barPath(LABEL_W, y + (ROW_H - barH) / 2, w, barH, 'right')}
                  fill={SERIES[0]}
                />
                {/* Value rides the tip - selective labelling, not every mark. */}
                <text
                  className="value-label"
                  x={LABEL_W + w + 7}
                  y={y + ROW_H / 2}
                  dominantBaseline="central"
                >
                  {valueFormat(row.value)}
                </text>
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
 * Vertical columns for an *ordered* distribution (rate bands, headcount bands,
 * founding years) where the x axis has a natural sequence.
 */
export function ColumnChart({
  data,
  valueFormat = (n: number) => compact(n),
  unit = '',
  height = 200,
  labelEvery = 1,
}: {
  data: BarDatum[];
  valueFormat?: (n: number) => string;
  unit?: string;
  height?: number;
  labelEvery?: number;
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const { tip, show, hide } = useTooltip();

  if (data.length === 0) return <EmptyChart message="No data in this slice yet." />;

  // The container includes the x-axis band, so labels are never clipped into
  // a nested scrollbar.
  const AXIS_H = 22;
  const TOP = 14;
  const plotH = height - AXIS_H - TOP;
  const band = width / data.length;
  const barW = Math.min(MAX_MARK, Math.max(3, band - 8));
  const max = Math.max(...data.map((d) => d.value), 1);
  const scale = (v: number) => (v / max) * plotH;

  return (
    <div ref={ref} className="chart-body">
      {width > 0 && (
        <svg width={width} height={height} role="img"
             aria-label={`Column chart of ${data.length} bands`}>
          <line className="axisline" x1={0} x2={width} y1={TOP + plotH} y2={TOP + plotH} />
          {data.map((d, i) => {
            const h = Math.max(1, scale(d.value));
            const cx = i * band + band / 2;
            const x = cx - barW / 2;
            const y = TOP + plotH - h;
            const showLabel = i % labelEvery === 0;
            const fits = textWidth(d.label, 10.5) <= band - 2;
            return (
              <g
                key={d.label + i}
                className="mark-row"
                onMouseMove={(e) => show(e, d.label, [
                  { label: unit || 'Companies', value: valueFormat(d.value) },
                ])}
                onMouseLeave={hide}
              >
                <rect className="mark-hit" x={i * band} y={TOP} width={band} height={plotH + AXIS_H} />
                <rect className="mark-echo" x={i * band + 1} y={TOP} width={band - 2} height={plotH} rx={4} />
                <path className="bar" d={barPath(x, y, barW, h, 'top')} fill={SERIES[0]} />
                {/* Only label the tallest column - a number on every cap is noise. */}
                {d.value === max && (
                  <text className="value-label" x={cx} y={y - 5} textAnchor="middle">
                    {valueFormat(d.value)}
                  </text>
                )}
                {showLabel && fits && (
                  <text className="axis-text" x={cx} y={TOP + plotH + 14} textAnchor="middle">
                    {d.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      <Tooltip tip={tip} />
    </div>
  );
}

import { useState } from 'react';
import { EmptyChart, GridLines, SERIES, Tooltip, useMeasure, useTooltip } from './primitives';
import { compact, money, ticks as niceTicks } from '../lib/format';

export interface Point { label: string; value: number; extra?: number }

/**
 * Single-series time line. One measure, one axis - never a second y-scale for
 * deal count alongside dollars; that pairing invents correlations. Deal count
 * rides the tooltip instead.
 */
export function LineChart({
  data,
  height = 220,
  valueFormat = money,
  extraLabel,
}: {
  data: Point[];
  height?: number;
  valueFormat?: (n: number) => string;
  extraLabel?: string;
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const { tip, show, hide } = useTooltip();
  const [hover, setHover] = useState<number | null>(null);

  if (data.length === 0) {
    return <EmptyChart message="No dated funding rounds in this slice. Import a Crunchbase funding-rounds export to populate it." />;
  }
  if (data.length === 1) {
    // A one-point line is not a line. Show the number instead.
    return (
      <div className="chart-body" style={{ padding: '18px 0' }}>
        <div className="tile-label">{data[0].label}</div>
        <div className="tile-value">{valueFormat(data[0].value)}</div>
      </div>
    );
  }

  const L = 52, R = 12, T = 12, AXIS_H = 22;
  const plotW = Math.max(20, width - L - R);
  const plotH = height - T - AXIS_H;

  const max = Math.max(...data.map((d) => d.value), 1);
  const tickVals = niceTicks(max, 4);
  const top = Math.max(...tickVals, max);

  const xAt = (i: number) => L + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const yAt = (v: number) => T + plotH - (v / top) * plotH;

  const line = data.map((d, i) => `${i === 0 ? 'M' : 'L'}${xAt(i)},${yAt(d.value)}`).join(' ');
  const area = `${line} L${xAt(data.length - 1)},${T + plotH} L${xAt(0)},${T + plotH} Z`;

  // Thin out x labels so they never collide.
  const step = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(plotW / 58))));
  const last = data.length - 1;

  return (
    <div ref={ref} className="chart-body">
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label="Funding raised per quarter"
          onMouseLeave={() => { setHover(null); hide(); }}
          onMouseMove={(e) => {
            const box = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            const rel = e.clientX - box.left - L;
            const i = Math.max(0, Math.min(last, Math.round((rel / plotW) * last)));
            setHover(i);
            const rows = [{ label: 'Raised', value: valueFormat(data[i].value) }];
            if (data[i].extra != null) {
              rows.push({ label: extraLabel ?? 'Deals', value: compact(data[i].extra!) });
            }
            show(e, data[i].label, rows);
          }}
        >
          <GridLines ticks={tickVals} scale={yAt} x0={L} x1={width - R} />

          {tickVals.map((t) => (
            <text key={t} className="axis-text" x={L - 8} y={yAt(t)} textAnchor="end" dominantBaseline="central">
              {valueFormat(t)}
            </text>
          ))}

          <path d={area} fill={SERIES[0]} opacity={0.1} />
          <path d={line} fill="none" stroke={SERIES[0]} strokeWidth={2}
                strokeLinejoin="round" strokeLinecap="round" />

          {/* Crosshair on hover. */}
          {hover != null && (
            <line className="axisline" x1={xAt(hover)} x2={xAt(hover)} y1={T} y2={T + plotH} />
          )}

          {/* End marker plus the hovered point: >=8px, 2px surface ring. */}
          {[last, ...(hover != null && hover !== last ? [hover] : [])].map((i) => (
            <circle key={i} className="dot-ring" cx={xAt(i)} cy={yAt(data[i].value)} r={4.5} fill={SERIES[0]} />
          ))}

          {/* Direct-label the endpoint only. */}
          <text
            className="value-label"
            x={xAt(last)}
            y={yAt(data[last].value) - 12}
            textAnchor="end"
          >
            {valueFormat(data[last].value)}
          </text>

          <line className="axisline" x1={L} x2={width - R} y1={T + plotH} y2={T + plotH} />
          {data.map((d, i) =>
            i % step === 0 || i === last ? (
              <text key={d.label} className="axis-text" x={xAt(i)} y={T + plotH + 14}
                    textAnchor={i === last ? 'end' : i === 0 ? 'start' : 'middle'}>
                {d.label}
              </text>
            ) : null,
          )}
        </svg>
      )}
      <Tooltip tip={tip} />
    </div>
  );
}

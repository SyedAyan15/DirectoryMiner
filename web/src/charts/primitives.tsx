import { useCallback, useEffect, useRef, useState } from 'react';

/** Series colors come from CSS custom properties so the theme swap is free. */
export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)'] as const;

/* ----------------------------- measurement ----------------------------- */

export function useMeasure<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      // Integer widths avoid sub-pixel jitter on every mark.
      setWidth(Math.floor(w));
    });
    ro.observe(el);
    setWidth(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);

  return { ref, width };
}

/* ------------------------------- tooltip ------------------------------- */

export interface TipRow { label: string; value: string }
export interface TipState {
  x: number;
  y: number;
  title: string;
  rows: TipRow[];
}

export function useTooltip() {
  const [tip, setTip] = useState<TipState | null>(null);

  const show = useCallback((e: { clientX: number; clientY: number }, title: string, rows: TipRow[]) => {
    setTip({ x: e.clientX, y: e.clientY, title, rows });
  }, []);
  const hide = useCallback(() => setTip(null), []);

  return { tip, show, hide };
}

export function Tooltip({ tip }: { tip: TipState | null }) {
  if (!tip) return null;
  // Flip before the viewport edge rather than letting the card clip it.
  const flipX = tip.x > window.innerWidth - 280;
  const flipY = tip.y > window.innerHeight - 140;
  return (
    <div
      className="tip"
      style={{
        left: flipX ? undefined : tip.x + 14,
        right: flipX ? window.innerWidth - tip.x + 14 : undefined,
        top: flipY ? undefined : tip.y + 14,
        bottom: flipY ? window.innerHeight - tip.y + 14 : undefined,
      }}
      role="tooltip"
    >
      <div className="tip-title">{tip.title}</div>
      {tip.rows.map((r) => (
        <div className="tip-row" key={r.label}>
          <span>{r.label}</span>
          <b>{r.value}</b>
        </div>
      ))}
    </div>
  );
}

/* -------------------------------- axes -------------------------------- */

export function GridLines({
  ticks, scale, x0, x1, vertical,
}: {
  ticks: number[];
  scale: (v: number) => number;
  x0: number;
  x1: number;
  /** true = gridlines run vertically (value on the x axis) */
  vertical?: boolean;
}) {
  return (
    <g aria-hidden="true">
      {ticks.map((t) => {
        const p = scale(t);
        return vertical
          ? <line key={t} className="gridline" x1={p} x2={p} y1={x0} y2={x1} />
          : <line key={t} className="gridline" x1={x0} x2={x1} y1={p} y2={p} />;
      })}
    </g>
  );
}

/**
 * A bar with a 4px rounded data-end and a square baseline end. Drawn as a path
 * so only the tip is rounded - a uniform rx would round the baseline too.
 */
export function barPath(
  x: number, y: number, w: number, h: number,
  end: 'right' | 'top', r = 4,
): string {
  const radius = Math.max(0, Math.min(r, end === 'right' ? w : h, end === 'right' ? h / 2 : w / 2));
  if (radius <= 0.5) return `M${x},${y}h${w}v${h}h${-w}Z`;

  if (end === 'right') {
    return [
      `M${x},${y}`,
      `H${x + w - radius}`,
      `Q${x + w},${y} ${x + w},${y + radius}`,
      `V${y + h - radius}`,
      `Q${x + w},${y + h} ${x + w - radius},${y + h}`,
      `H${x}`,
      'Z',
    ].join(' ');
  }
  // 'top': rounded at the top, square where it meets the baseline.
  return [
    `M${x},${y + h}`,
    `V${y + radius}`,
    `Q${x},${y} ${x + radius},${y}`,
    `H${x + w - radius}`,
    `Q${x + w},${y} ${x + w},${y + radius}`,
    `V${y + h}`,
    'Z',
  ].join(' ');
}

/** Bars/columns cap at 24px so the band's leftover reads as air. */
export const MAX_MARK = 24;
/** Minimum comfortable hit target, per the interaction spec. */
export const MIN_HIT = 24;

export function EmptyChart({ message }: { message: string }) {
  return <div className="chart-empty">{message}</div>;
}

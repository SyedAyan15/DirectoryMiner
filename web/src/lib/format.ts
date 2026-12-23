/** Display formatting. Compact by default - dashboards read badly with long numbers. */

export function compact(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs < 1_000) return String(Math.round(n));
  const units: Array<[number, string]> = [
    [1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K'],
  ];
  for (const [div, suffix] of units) {
    if (abs >= div) {
      const v = n / div;
      // 12.9K but 129K - one decimal only while it adds information.
      const shown = Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(digits);
      return shown.replace(/\.0$/, '') + suffix;
    }
  }
  return String(n);
}

export function money(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n === 0) return '—';
  return '$' + compact(n);
}

export function moneyExact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return '$' + Math.round(n).toLocaleString('en-US');
}

export function count(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US');
}

export function rating(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? '—' : n.toFixed(1);
}

export function range(
  min: number | null | undefined,
  max: number | null | undefined,
  prefix = '',
  suffix = '',
): string {
  if (min == null && max == null) return '—';
  if (min != null && max != null) {
    if (min === max) return `${prefix}${count(min)}${suffix}`;
    return `${prefix}${count(min)}–${prefix}${count(max)}${suffix}`;
  }
  if (min != null) return `${prefix}${count(min)}+${suffix}`;
  return `< ${prefix}${count(max!)}${suffix}`;
}

export function date(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function relative(iso: string | null | undefined): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const mins = Math.round((Date.now() - then) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date(iso);
}

/** Nice round axis ticks covering [0, max]. */
export function ticks(max: number, target = 4): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0];
  const raw = max / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

export function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…';
}

/** Rough text width for collision checks before placing a label. */
export function textWidth(s: string, fontSize = 10.5): number {
  return s.length * fontSize * 0.58;
}

import { useState, type ReactNode } from 'react';

/**
 * Card shell for one chart. Every chart ships a table-view twin: tooltips
 * enhance, they never gate a value, and colour-only encoding always has a
 * WCAG-clean equivalent one click away.
 */
export function ChartCard({
  title,
  subtitle,
  rows,
  columns = ['Category', 'Value'],
  children,
}: {
  title: string;
  subtitle?: string;
  /** Table-view data. Omit to hide the switch (e.g. a pure meter list). */
  rows?: Array<[string, string]>;
  columns?: [string, string] | string[];
  children: ReactNode;
}) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const hasTable = Boolean(rows && rows.length);

  return (
    <section className="card">
      <header className="chart-head">
        <div className="chart-titles">
          <h3 className="chart-title">{title}</h3>
          {subtitle && <div className="chart-sub">{subtitle}</div>}
        </div>
        {hasTable && (
          <div className="view-switch" role="group" aria-label={`${title} view`}>
            <button className={view === 'chart' ? 'on' : ''}
                    onClick={() => setView('chart')}
                    aria-pressed={view === 'chart'}>Chart</button>
            <button className={view === 'table' ? 'on' : ''}
                    onClick={() => setView('table')}
                    aria-pressed={view === 'table'}>Table</button>
          </div>
        )}
      </header>

      {view === 'chart' || !hasTable ? children : (
        <div className="mini-wrap">
          <table className="mini">
            <thead>
              <tr>
                <th>{columns[0]}</th>
                <th style={{ textAlign: 'right' }}>{columns[1]}</th>
              </tr>
            </thead>
            <tbody>
              {rows!.map(([label, value]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="num">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

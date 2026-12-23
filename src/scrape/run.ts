import { run, get, nowIso } from '../db/index.js';
import type { Source } from '../config.js';

export type RunMode = 'scrape' | 'import' | 'dedupe';

export interface RunHandle {
  id: number;
  pages: number;
  items: number;
  newCompanies: number;
  updatedCompanies: number;
  errors: string[];
  bump(delta: Partial<Pick<RunHandle, 'pages' | 'items' | 'newCompanies' | 'updatedCompanies'>>): void;
  fail(message: string): void;
  finish(status?: 'ok' | 'partial' | 'failed', message?: string): void;
}

export function startRun(source: Source | 'all', mode: RunMode, target?: string): RunHandle {
  const res = run(
    `INSERT INTO scrape_runs (source, mode, target, status, started_at) VALUES (?,?,?,?,?)`,
    [source, mode, target ?? null, 'running', nowIso()],
  );
  const id = Number(res.lastInsertRowid);

  const handle: RunHandle = {
    id,
    pages: 0,
    items: 0,
    newCompanies: 0,
    updatedCompanies: 0,
    errors: [],

    bump(delta) {
      handle.pages += delta.pages ?? 0;
      handle.items += delta.items ?? 0;
      handle.newCompanies += delta.newCompanies ?? 0;
      handle.updatedCompanies += delta.updatedCompanies ?? 0;
      run(
        `UPDATE scrape_runs
            SET pages = ?, items = ?, new_companies = ?, updated_companies = ?
          WHERE id = ?`,
        [handle.pages, handle.items, handle.newCompanies, handle.updatedCompanies, id],
      );
    },

    fail(message) {
      handle.errors.push(message);
      run(`UPDATE scrape_runs SET errors_json = ? WHERE id = ?`,
        [JSON.stringify(handle.errors.slice(0, 50)), id]);
    },

    finish(status, message) {
      const final = status ?? (handle.errors.length ? 'partial' : 'ok');
      run(
        `UPDATE scrape_runs SET status = ?, message = ?, finished_at = ?, errors_json = ? WHERE id = ?`,
        [final, message ?? null, nowIso(), JSON.stringify(handle.errors.slice(0, 50)), id],
      );
    },
  };
  return handle;
}

export function latestRun(source?: Source) {
  return source
    ? get('SELECT * FROM scrape_runs WHERE source = ? ORDER BY id DESC LIMIT 1', [source])
    : get('SELECT * FROM scrape_runs ORDER BY id DESC LIMIT 1');
}

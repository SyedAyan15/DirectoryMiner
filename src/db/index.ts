import { DatabaseSync } from 'node:sqlite';
import { paths } from '../config.js';
import { SCHEMA } from './schema.js';
import { logger } from '../core/logger.js';

const log = logger('db');

let handle: DatabaseSync | null = null;

export function db(): DatabaseSync {
  if (handle) return handle;
  handle = new DatabaseSync(paths.db);
  handle.exec(SCHEMA);
  log.debug(`opened ${paths.db}`);
  return handle;
}

export function close() {
  handle?.close();
  handle = null;
}

type Row = Record<string, unknown>;

export function all<T = Row>(sql: string, params: unknown[] = []): T[] {
  return db().prepare(sql).all(...(params as never[])) as T[];
}

export function get<T = Row>(sql: string, params: unknown[] = []): T | undefined {
  return db().prepare(sql).get(...(params as never[])) as T | undefined;
}

export function run(sql: string, params: unknown[] = []) {
  return db().prepare(sql).run(...(params as never[]));
}

/** Wrap a unit of work in a transaction; rolls back on throw. */
export function tx<T>(fn: () => T): T {
  const d = db();
  d.exec('BEGIN');
  try {
    const out = fn();
    d.exec('COMMIT');
    return out;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

export const nowIso = () => new Date().toISOString();

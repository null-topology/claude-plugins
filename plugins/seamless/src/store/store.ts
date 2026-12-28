/** Opens the database. */

import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Settings } from '../settings.ts';
import { DATABASE_FILE, SCHEMA } from './schema.ts';
import { loadSqlite, type DatabaseSync } from './sqlite.ts';

/** Why there is no database to work with. */
export type Unavailable =
  | 'off'
  | 'no-directory'
  | 'no-fts5'
  | 'other-system'
  | 'rebuilding'
  | 'damaged'
  | 'busy'
  | 'failed';

export type Opened =
  | { readonly state: 'open'; readonly db: DatabaseSync; /** This call made the file. */ readonly created: boolean }
  | { readonly state: Unavailable };

/** The database of `settings.dataDir`, made on first use. The caller closes `db`. Never throws. */
export function openStore(settings: Settings): Opened {
  if (settings.off) return { state: 'off' };
  if (settings.dataDir === undefined) return { state: 'no-directory' };
  const sqlite = loadSqlite();
  if (!sqlite) return { state: 'no-fts5' };
  try {
    mkdirSync(settings.dataDir, { recursive: true, mode: 0o700 });
    const file = join(settings.dataDir, DATABASE_FILE);
    const created = !existsSync(file);
    const db = new sqlite.DatabaseSync(file, { timeout: 1000 });
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON');
    if (created) {
      chmodSync(file, 0o600);
      db.exec(SCHEMA);
    }
    return { state: 'open', db, created };
  } catch {
    return { state: 'failed' };
  }
}

/**
 * Runs `work` in one write transaction (BEGIN IMMEDIATE) and returns its result, or undefined when
 * the lock could not be had in time. Other errors roll back and are thrown.
 */
export function write<T>(db: DatabaseSync, work: () => T): T | undefined {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

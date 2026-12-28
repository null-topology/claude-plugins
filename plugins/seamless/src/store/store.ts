/** Opens the database and writes to it. */

import { join } from 'node:path';
import type { Settings } from '../settings.ts';
import { isBusy, markedState, prepareDirectory, recordFailure, type Unavailable } from './directory.ts';
import { DATABASE_FILE, SCHEMA } from './schema.ts';
import { loadSqlite, type DatabaseSync } from './sqlite.ts';

export type { Unavailable } from './directory.ts';

export type Opened = { readonly state: 'open'; readonly db: DatabaseSync } | { readonly state: Unavailable };

/** Whether this Node has SQLite with full-text search. Touches no file. */
export function hasFullTextSearch(): boolean {
  const sqlite = loadSqlite();
  if (!sqlite) return false;
  const db = new sqlite.DatabaseSync(':memory:');
  try {
    return db.prepare("SELECT 1 FROM pragma_module_list WHERE name = 'fts5'").get() !== undefined;
  } finally {
    db.close();
  }
}

/**
 * Opens the database `file` of the data directory, or says why not. Every check that can refuse,
 * `refusal` last, comes before SQLite sees the file. What it creates is for the owner only.
 */
export function openAt(
  settings: Settings,
  file: string,
  refusal: (dataDir: string) => Unavailable | undefined,
): Opened {
  if (settings.off) return { state: 'off' };
  const { dataDir } = settings;
  if (dataDir === undefined) return { state: 'no-directory' };
  const umask = process.umask(0o077);
  let db: DatabaseSync | undefined;
  try {
    if (!hasFullTextSearch()) return { state: 'no-fts5' };
    const refused = prepareDirectory(dataDir) ?? refusal(dataDir);
    if (refused) return { state: refused };

    db = new (loadSqlite()!.DatabaseSync)(join(dataDir, file));
    db.exec('PRAGMA busy_timeout=1000; PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON');
    if (!isEmpty(db) || createTables(db)) return { state: 'open', db };
    db.close();
    return { state: 'busy' };
  } catch (error) {
    db?.close();
    return { state: recordFailure(settings, error) };
  } finally {
    process.umask(umask);
  }
}

/** Whether the tables are still to be made. */
export const isEmpty = (db: DatabaseSync): boolean => db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get() === undefined;

/** Makes the tables, all or none, unless another process was faster. undefined: no lock. */
function createTables(db: DatabaseSync): true | undefined {
  return write(db, () => {
    if (isEmpty(db)) db.exec(SCHEMA);
    return true;
  });
}

/**
 * The database of `settings.dataDir`, made on first use. The caller closes `db`, within 10 seconds:
 * `rebuild` counts on it. Never throws.
 */
export function openStore(settings: Settings): Opened {
  return openAt(settings, DATABASE_FILE, markedState);
}

/**
 * Runs `work` in one write transaction and returns its result, or undefined when the lock could not
 * be had in time. Other errors roll back and are thrown. IMMEDIATE, because a transaction that
 * reads first and writes later fails at once instead of waiting.
 */
export function write<T>(db: DatabaseSync, work: () => T): T | undefined {
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Nothing to roll back: it never began, or SQLite did it on its own.
    }
    if (isBusy(error)) return undefined;
    throw error;
  }
}

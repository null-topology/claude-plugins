/**
 * The plain files of the data directory: `system`, the marks that keep every process from opening
 * the database, and the log. All of them are read before SQLite touches anything.
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { type } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../settings.ts';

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

/** Set when SQLite reports damage, taken away by `rebuild`. */
export const DAMAGED = 'damaged';
/** Holds the process id of the `rebuild` at work. */
export const REBUILDING = 'rebuilding';

const LOG_LIMIT = 1_000_000;

/** The content of a small file, or undefined when it does not exist. Other errors are thrown. */
export function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const isOurs = (dataDir: string): boolean | undefined => {
  const owner = readIfThere(join(dataDir, 'system'));
  return owner === undefined ? undefined : owner.trim() === type();
};

/**
 * Whether the data directory belongs to this operating system. A new directory is claimed first.
 * Two systems that write one SQLite file through a mount destroy it, and opening it to read is
 * enough to break the other's writers, so on `false` nothing in the directory may be touched.
 */
export function claimDirectory(dataDir: string): boolean {
  const ours = isOurs(dataDir);
  if (ours !== undefined) return ours;
  mkdirSync(dataDir, { recursive: true });
  // A link appears with its content and never replaces a file, so of two systems that start at
  // once one wins and nobody reads a half-written name.
  const file = join(dataDir, 'system');
  const own = `${file}.${randomUUID()}`;
  try {
    writeFileSync(own, `${type()}\n`);
    linkSync(own, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    rmSync(own, { force: true });
  }
  return isOurs(dataDir) === true;
}

export const marked = (dataDir: string, mark: string): boolean => existsSync(join(dataDir, mark));

/** The primary result code of an error from SQLite, else undefined. */
function sqliteCode(error: unknown): number | undefined {
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  return typeof errcode === 'number' ? errcode & 0xff : undefined;
}

/** SQLITE_BUSY and SQLITE_LOCKED. */
export const isBusy = (error: unknown): boolean => [5, 6].includes(sqliteCode(error) ?? -1);
/** SQLITE_CORRUPT and SQLITE_NOTADB. */
const isDamage = (error: unknown): boolean => [11, 26].includes(sqliteCode(error) ?? -1);

/**
 * What an error may say in the log. Messages quote the text they are about, those of JSON.parse and
 * of a word query for example, so only the file system's, which name a path, are taken over; SQLite
 * has a fixed text for each code.
 */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const { errcode, errstr, syscall, message } = error as NodeJS.ErrnoException & { errcode?: number; errstr?: string };
  const what = errcode !== undefined ? `SQLite ${errcode} ${errstr}` : syscall !== undefined ? message : error.name;
  const place = /^\s*at .*$/m.exec((error.stack ?? '').slice(String(error).length))?.[0] ?? '';
  return `${what} ${place}`;
}

/**
 * Logs an error met while working with the database, and marks the database when it is damaged, so
 * that no process writes to it until `rebuild`. Returns the state the memory is in. Never throws.
 */
export function recordFailure(settings: Settings, error: unknown): Unavailable {
  const state = isDamage(error) ? 'damaged' : isBusy(error) ? 'busy' : 'failed';
  const { dataDir } = settings;
  try {
    if (dataDir === undefined || !isOurs(dataDir)) return state;
    if (state === 'damaged') writeFileSync(join(dataDir, DAMAGED), '', { mode: 0o600 });
    const log = join(dataDir, 'seamless.log');
    const line = `${new Date().toISOString()} ${process.pid} ${describe(error).replace(/\s+/g, ' ').slice(0, 1000)}\n`;
    const full = (statSync(log, { throwIfNoEntry: false })?.size ?? 0) + Buffer.byteLength(line) > LOG_LIMIT;
    (full ? writeFileSync : appendFileSync)(log, line, { mode: 0o600 });
  } catch {
    // A disk that is full cannot take the log either.
  }
  return state;
}

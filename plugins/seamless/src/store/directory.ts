/**
 * The plain files of the data directory: `system`, the marks that keep every process from opening
 * the database, and the log. All of them are read before SQLite touches anything.
 */

import { randomUUID } from 'node:crypto';
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { type } from 'node:os';
import { dirname, join } from 'node:path';
import type { Settings } from '../settings.ts';
import { DATABASE_FILE } from './schema.ts';

/** Why there is no database to work with. */
export type Unavailable =
  | 'off'
  | 'no-directory'
  | 'not-writable'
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
function claimDirectory(dataDir: string): boolean {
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

/** Errors that stay until somebody changes the directory. A full disk, for one, passes by itself. */
const LASTING = ['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST', 'ENOENT', 'ELOOP', 'ENAMETOOLONG'];

const mustWrite = (dir: string): void => accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);

/** Makes and claims the data directory. Says what keeps this process from working in it, if anything. */
export function prepareDirectory(dataDir: string): Unavailable | undefined {
  try {
    if (!claimDirectory(dataDir)) return 'other-system';
    mustWrite(dataDir);
    const file = join(dataDir, DATABASE_FILE);
    if (existsSync(file)) accessSync(file, constants.R_OK | constants.W_OK);
    return undefined;
  } catch (error) {
    if (LASTING.includes((error as NodeJS.ErrnoException).code ?? '')) return 'not-writable';
    throw error;
  }
}

/** The mark that keeps every process from opening the database, if there is one. */
export function markedState(dataDir: string): Unavailable | undefined {
  const there = (mark: string): boolean => existsSync(join(dataDir, mark));
  return there(REBUILDING) ? 'rebuilding' : there(DAMAGED) ? 'damaged' : undefined;
}

/** What would keep a process from making the database in `dataDir`. Makes nothing itself. */
export function obstacle(dataDir: string): Unavailable | undefined {
  try {
    if (isOurs(dataDir) === false) return 'other-system';
    let nearest = dataDir;
    while (!lstatSync(nearest, { throwIfNoEntry: false })) nearest = dirname(nearest);
    if (!statSync(nearest).isDirectory()) return 'not-writable';
    mustWrite(nearest);
  } catch {
    return 'not-writable';
  }
  return markedState(dataDir);
}

/** The primary result code of an error from SQLite, else undefined. */
function sqliteCode(error: unknown): number | undefined {
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  return typeof errcode === 'number' ? errcode & 0xff : undefined;
}

/** SQLITE_BUSY and SQLITE_LOCKED. */
export const isBusy = (error: unknown): boolean => [5, 6].includes(sqliteCode(error) ?? -1);
/** SQLITE_CORRUPT and SQLITE_NOTADB. */
export const isDamage = (error: unknown): boolean => [11, 26].includes(sqliteCode(error) ?? -1);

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

/** Adds a line to the log. `text` must hold nothing of a handoff or a query. Never throws. */
export function note(settings: Settings, text: string): void {
  const { dataDir } = settings;
  try {
    if (dataDir === undefined || !isOurs(dataDir)) return;
    const log = join(dataDir, 'seamless.log');
    const line = `${new Date().toISOString()} ${process.pid} ${text.replace(/\s+/g, ' ').slice(0, 1000)}\n`;
    const full = (statSync(log, { throwIfNoEntry: false })?.size ?? 0) + Buffer.byteLength(line) > LOG_LIMIT;
    (full ? writeFileSync : appendFileSync)(log, line, { mode: 0o600 });
  } catch {
    // A disk that is full cannot take the log either.
  }
}

/**
 * Logs an error met while working with the database, and marks the database when it is damaged, so
 * that no process writes to it until `rebuild`. Returns the state the memory is in. Never throws.
 */
export function recordFailure(settings: Settings, error: unknown): Unavailable {
  const state = isDamage(error) ? 'damaged' : isBusy(error) ? 'busy' : 'failed';
  const { dataDir } = settings;
  try {
    if (state === 'damaged' && dataDir !== undefined && isOurs(dataDir)) {
      writeFileSync(join(dataDir, DAMAGED), '', { mode: 0o600 });
    }
  } catch {
    // The next process meets the damage again.
  }
  note(settings, describe(error));
  return state;
}

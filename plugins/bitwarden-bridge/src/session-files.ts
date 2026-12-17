/**
 * The small per-session files the hooks and the broker share: `last-seen`
 * (its mtime is the session's last hook run) and `session.json` (the
 * directory the session started in, and the shared directory its hooks use).
 * The masking markers live in the shared directory of the secret bridges
 * (src/coexist/markers.ts).
 */

import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { lastSeenPath, sessionDir, sessionInfoPath } from './paths.ts';

function errCode(err: unknown): unknown {
  return err !== null && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
}

/** Writes `text` to `path` (mode 0600) through a temporary file and a rename. */
export function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
}

/** Sets the mtime of the session's `last-seen` to `now`, creating the file and its directory if needed. */
export function touchLastSeen(stateDir: string, id: string, now: number): void {
  const path = lastSeenPath(stateDir, id);
  const time = new Date(now);
  try {
    utimesSync(path, time, time);
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err;
    mkdirSync(sessionDir(stateDir, id), { recursive: true, mode: 0o700 });
    writeFileSync(path, '', { mode: 0o600 });
    utimesSync(path, time, time);
  }
}

/** What `session.json` holds. */
export interface SessionInfo {
  /** The directory the session started in (the SessionStart payload's `cwd`). */
  cwd?: string;
  /**
   * The shared directory of the secret bridges the session's hooks compute (`sharedDir(env)`
   * of their environment). One broker serves every session, so it marks there.
   */
  sharedDir?: string;
}

/** Records the session info in `session.json`, replacing it whole. */
export function writeSessionInfo(stateDir: string, id: string, info: SessionInfo): void {
  writeAtomic(sessionInfoPath(stateDir, id), `${JSON.stringify(info)}\n`);
}

/** An absolute path in its normal form: no `.` or `..` part, no doubled or trailing separator. */
function normalizedAbsolute(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value) && resolve(value) === value;
}

/** The recorded session info; empty when the file is missing or broken, without a shared directory that is not a normalized absolute path. */
export function readSessionInfo(stateDir: string, id: string): SessionInfo {
  try {
    const parsed: unknown = JSON.parse(readFileSync(sessionInfoPath(stateDir, id), 'utf8'));
    if (parsed === null || typeof parsed !== 'object') return {};
    const { cwd, sharedDir } = parsed as { cwd?: unknown; sharedDir?: unknown };
    return { ...(typeof cwd === 'string' ? { cwd } : {}), ...(normalizedAbsolute(sharedDir) ? { sharedDir } : {}) };
  } catch {
    return {};
  }
}

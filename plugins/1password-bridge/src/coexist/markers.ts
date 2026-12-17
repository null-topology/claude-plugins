/**
 * The markers: `sessions/<id>/masked/<bridge>` lists, one per line, the ids of the bridge's
 * tickets whose value is masked in the session; never a value. Only the bridge's broker writes
 * its marker, and the file exists only while it lists an id, so the exit trap checks existence.
 * Identical in every bridge.
 */

import { lstatSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { errCode, writeAtomic } from './files.ts';
import { BRIDGE_NAME_PATTERN, isSharedSessionId, markerDir, markerPath, registryDir, sharedSessionDir, sharedSessionsDir } from './paths.ts';
import { removeEntry } from './registry.ts';

/** The ticket ids in the bridge's marker; undefined when there is none. */
export function readMarker(shared: string, session: string, bridge: string): string[] | undefined {
  let text: string;
  try {
    text = readFileSync(markerPath(shared, session, bridge), 'utf8');
  } catch (err) {
    if (errCode(err) === 'ENOENT') return undefined;
    throw err;
  }
  return text.split('\n').filter((line) => line !== '');
}

/** The bridges with a marker in the session, sorted by name. */
export function listMarkers(shared: string, session: string): string[] {
  let names: string[];
  try {
    names = readdirSync(markerDir(shared, session));
  } catch (err) {
    if (errCode(err) === 'ENOENT') return [];
    throw err;
  }
  return names.filter((n) => BRIDGE_NAME_PATTERN.test(n)).sort();
}

export function markTicket(shared: string, session: string, bridge: string, ticket: string): void {
  const ids = readMarker(shared, session, bridge) ?? [];
  if (!ids.includes(ticket)) writeAtomic(markerPath(shared, session, bridge), `${[...ids, ticket].join('\n')}\n`);
}

export function unmarkTickets(shared: string, session: string, bridge: string, tickets: readonly string[]): void {
  const ids = readMarker(shared, session, bridge);
  if (ids === undefined) return;
  const left = ids.filter((t) => !tickets.includes(t));
  if (left.length === ids.length) return;
  if (left.length === 0) rmSync(markerPath(shared, session, bridge), { force: true });
  else writeAtomic(markerPath(shared, session, bridge), `${left.join('\n')}\n`);
}

function removeIfEmpty(dir: string): void {
  try {
    rmdirSync(dir);
  } catch (err) {
    const code = errCode(err);
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') throw err;
  }
}

/** SessionEnd: the bridge's entry and marker go, then each directory that ends empty. */
export function removeBridgeFiles(shared: string, session: string, bridge: string): void {
  removeEntry(shared, session, bridge);
  rmSync(markerPath(shared, session, bridge), { force: true });
  removeIfEmpty(markerDir(shared, session));
  removeIfEmpty(registryDir(shared, session));
  removeIfEmpty(sharedSessionDir(shared, session));
}

function newestMtime(dir: string): number {
  let newest = lstatSync(dir).mtimeMs;
  for (const sub of ['bridges', 'masked']) {
    let names: string[];
    try {
      names = readdirSync(join(dir, sub));
    } catch (err) {
      if (errCode(err) === 'ENOENT') continue;
      throw err;
    }
    for (const n of names) {
      try {
        newest = Math.max(newest, statSync(join(dir, sub, n)).mtimeMs);
      } catch (err) {
        if (errCode(err) !== 'ENOENT') throw err;
      }
    }
  }
  return newest;
}

/** Removes every shared session directory but `keep` whose newest file is older than `maxAgeMs`. */
export function sweepShared(shared: string, keep: string | undefined, now: number, maxAgeMs: number, onError: (err: unknown) => void): void {
  let names: string[];
  try {
    names = readdirSync(sharedSessionsDir(shared));
  } catch (err) {
    if (errCode(err) === 'ENOENT') return;
    onError(err);
    return;
  }
  for (const name of names) {
    if (name === keep || !isSharedSessionId(name)) continue;
    const dir = sharedSessionDir(shared, name);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      if (now - newestMtime(dir) > maxAgeMs) rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      onError(err);
    }
  }
}

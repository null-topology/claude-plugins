/**
 * The registry: one file per active bridge and session, written by the bridge's SessionStart and
 * refreshed by its later hooks, so every bridge's PostToolUse hook knows where each active
 * bridge's broker listens. It names a socket, never a value. Identical in every bridge.
 */

import { readFileSync, rmSync, utimesSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { errCode, writeAtomic } from './files.ts';
import { BRIDGE_NAME_PATTERN, registryPath, TICKET_PREFIX_PATTERN } from './paths.ts';

export interface BridgeEntry {
  readonly bridge: string;
  readonly socket: string;
  readonly v: number;
  readonly ticket_prefix: string;
}

const KEYS = ['bridge', 'socket', 'v', 'ticket_prefix'];

export function validEntry(value: unknown, bridge: string): value is BridgeEntry {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k))) return false;
  return (
    o['bridge'] === bridge &&
    BRIDGE_NAME_PATTERN.test(bridge) &&
    typeof o['socket'] === 'string' &&
    isAbsolute(o['socket']) &&
    Number.isInteger(o['v']) &&
    (o['v'] as number) >= 1 &&
    (o['v'] as number) <= 1000 &&
    typeof o['ticket_prefix'] === 'string' &&
    TICKET_PREFIX_PATTERN.test(o['ticket_prefix'])
  );
}

export function writeEntry(shared: string, session: string, entry: BridgeEntry): void {
  // Validate the object as given (extra keys included) before projecting it, so nothing is
  // written that readEntry would reject. The name is read before the guard: in the guard's
  // false branch TypeScript narrows `entry` to never.
  const name: string = entry.bridge;
  const given: unknown = entry;
  if (!validEntry(given, name)) throw new TypeError(`Invalid registry entry for ${JSON.stringify(name)}`);
  const plain = { bridge: entry.bridge, socket: entry.socket, v: entry.v, ticket_prefix: entry.ticket_prefix };
  writeAtomic(registryPath(shared, session, entry.bridge), `${JSON.stringify(plain)}\n`);
}

/** The bridge's entry; undefined when it is missing or does not validate. */
export function readEntry(shared: string, session: string, bridge: string): BridgeEntry | undefined {
  let text: string;
  try {
    text = readFileSync(registryPath(shared, session, bridge), 'utf8');
  } catch (err) {
    if (errCode(err) === 'ENOENT') return undefined;
    throw err;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return validEntry(parsed, bridge) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Sets the entry's mtime to `now`, so the shared sweep sees the session as live. A missing entry is left alone. */
export function touchEntry(shared: string, session: string, bridge: string, now: number): void {
  const time = new Date(now);
  try {
    utimesSync(registryPath(shared, session, bridge), time, time);
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err;
  }
}

export function removeEntry(shared: string, session: string, bridge: string): void {
  rmSync(registryPath(shared, session, bridge), { force: true });
}

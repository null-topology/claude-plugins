/**
 * The directory the Claude Code secret bridges share (1password-bridge, bitwarden-bridge): which
 * bridges are active in a session, and which of them hold masked values. Every file in
 * src/coexist/ is identical in every bridge (test/coexist-drift.test.ts); values that differ per
 * bridge are always parameters.
 */

import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export type SharedEnvironment = Readonly<Record<string, string | undefined>>;

export const SHARED_DIR_NAME = 'claude-secret-bridges';
export const BRIDGE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const TICKET_PREFIX_PATTERN = /^[a-z]{2,3}_$/;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** `$XDG_STATE_HOME/claude-secret-bridges` when that is absolute, else `~/.local/state/claude-secret-bridges`. */
export function sharedDir(env: SharedEnvironment = process.env): string {
  const xdg = env['XDG_STATE_HOME'];
  if (xdg !== undefined && isAbsolute(xdg)) return join(xdg, SHARED_DIR_NAME);
  const home = env['HOME'] !== undefined && env['HOME'] !== '' ? env['HOME'] : homedir();
  return join(home, '.local', 'state', SHARED_DIR_NAME);
}

function checked(value: string, pattern: RegExp, what: string): string {
  if (!pattern.test(value)) throw new TypeError(`Invalid ${what} ${JSON.stringify(value)}`);
  return value;
}

export function sharedSessionsDir(shared: string): string {
  return join(shared, 'sessions');
}

export function sharedSessionDir(shared: string, session: string): string {
  return join(sharedSessionsDir(shared), checked(session, SESSION_ID_PATTERN, 'session id'));
}

export function isSharedSessionId(value: string): boolean {
  return SESSION_ID_PATTERN.test(value);
}

export function registryDir(shared: string, session: string): string {
  return join(sharedSessionDir(shared, session), 'bridges');
}

export function registryPath(shared: string, session: string, bridge: string): string {
  return join(registryDir(shared, session), `${checked(bridge, BRIDGE_NAME_PATTERN, 'bridge name')}.json`);
}

export function markerDir(shared: string, session: string): string {
  return join(sharedSessionDir(shared, session), 'masked');
}

export function markerPath(shared: string, session: string, bridge: string): string {
  return join(markerDir(shared, session), checked(bridge, BRIDGE_NAME_PATTERN, 'bridge name'));
}

/** The ticket ids of a bridge with this prefix: the prefix and 16 base32 characters. */
export function ticketPattern(prefix: string): RegExp {
  return new RegExp(`^${checked(prefix, TICKET_PREFIX_PATTERN, 'ticket prefix')}[a-z2-7]{16}$`);
}

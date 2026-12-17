/**
 * One `bw` child: environment built from scratch (the session key only in BW_SESSION, never in
 * argv, a file or a log), stdin closed, a deadline after which the child is killed and reaped,
 * and capped output. bw's own messages are mapped to fixed texts and never relayed.
 */

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import type { Environment } from '../paths.ts';
import type { FailureCode } from '../protocol.ts';
import { BackendError } from './backend.ts';
import type { BwLaunch } from './bw-binary.ts';

/**
 * The broker's variables a `bw` child keeps; every other one, BW_* (BW_SESSION among them),
 * every other BITWARDENCLI_* and NODE_OPTIONS, is dropped. BITWARDENCLI_APPDATA_DIR is the
 * user's own choice of bw data directory, and on Linux bw keeps its data under XDG_CONFIG_HOME
 * when it is set: both are passed on when the broker's environment has them, so bw uses the same
 * directory, and the same login, as in the user's terminal.
 */
export const KEPT_ENV = [
  'PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS',
  'BITWARDENCLI_APPDATA_DIR', 'XDG_CONFIG_HOME',
] as const;
export const KILL_GRACE_MS = 2000;
export const MAX_STDOUT_BYTES = 64 * 1024 * 1024;
export const MAX_STDERR_BYTES = 64 * 1024;
/**
 * How long stdout and stderr may stay open once the child exited. A process the child left
 * behind can hold them; after this the streams are destroyed and what arrived is kept.
 */
export const EXIT_DRAIN_MS = 200;

export interface BwCall {
  readonly args: readonly string[];
  readonly key?: string | undefined;
  /** Only `bw unlock`: BW_NOINTERACTION stays unset so bw asks Bitwarden Desktop. */
  readonly interactive?: boolean;
  /**
   * Absolute time (ms since the epoch, the clock's `now()`) at which the child is sent SIGTERM.
   * The call settles at the latest `killGraceMs` plus `EXIT_DRAIN_MS` later, once the child is
   * reaped, so callers that hold a budget pass `budgetEnd - killGraceMs`.
   */
  readonly deadline: number;
  /** Aborting it stops the child the same way as the deadline does. */
  readonly signal?: AbortSignal | undefined;
}

export type BwOutcome =
  | { kind: 'exit'; code: number | null; stdout: string; stderr: string }
  | { kind: 'timeout' }
  | { kind: 'aborted' }
  | { kind: 'failed'; reason: 'spawn' | 'too_large' };

export interface RunnerOptions {
  spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  killGraceMs?: number;
  maxStdoutBytes?: number;
  now?: () => number;
}

export function childEnv(base: Environment, call: Pick<BwCall, 'key' | 'interactive'>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of KEPT_ENV) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  if (call.interactive !== true) env['BW_NOINTERACTION'] = 'true';
  if (call.key !== undefined) env['BW_SESSION'] = call.key;
  return env;
}

export function runBw(launch: BwLaunch, base: Environment, call: BwCall, o: RunnerOptions = {}): Promise<BwOutcome> {
  const spawnFn = o.spawn ?? spawn;
  const grace = o.killGraceMs ?? KILL_GRACE_MS;
  const maxOut = o.maxStdoutBytes ?? MAX_STDOUT_BYTES;
  const now = o.now ?? Date.now;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: BwOutcome): void => {
      if (settled) return;
      settled = true;
      call.signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = (): void => stop({ kind: 'aborted' });
    if (call.signal?.aborted === true) {
      finish({ kind: 'aborted' });
      return;
    }
    const remaining = call.deadline - now();
    if (remaining <= 0) {
      finish({ kind: 'timeout' });
      return;
    }
    let child: ChildProcess;
    try {
      child = spawnFn(launch.runtime, [...launch.prefix, ...call.args], {
        cwd: '/',
        env: childEnv(base, call),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      finish({ kind: 'failed', reason: 'spawn' });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let verdict: BwOutcome | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    // `stop` is hoisted for onAbort above; it only runs once `child` exists (the listener is
    // added below, after spawn).
    function stop(v: BwOutcome): void {
      if (verdict !== undefined) return;
      verdict = v;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), grace);
    }
    const deadline = setTimeout(() => stop({ kind: 'timeout' }), remaining);
    call.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (b: Buffer) => {
      if (verdict !== undefined) return;
      outBytes += b.length;
      if (outBytes > maxOut) stop({ kind: 'failed', reason: 'too_large' });
      else out.push(b);
    });
    child.stderr?.on('data', (b: Buffer) => {
      const room = MAX_STDERR_BYTES - errBytes;
      if (room <= 0) return;
      const kept = b.length > room ? b.subarray(0, room) : b;
      err.push(kept);
      errBytes += kept.length;
    });
    let exited = false;
    let drainTimer: NodeJS.Timeout | undefined;
    const spawnFailed = (): void => {
      clearTimeout(deadline);
      if (killTimer !== undefined) clearTimeout(killTimer);
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      finish({ kind: 'failed', reason: 'spawn' });
    };
    const settle = (code: number | null): void => {
      clearTimeout(deadline);
      if (killTimer !== undefined) clearTimeout(killTimer);
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      finish(verdict ?? { kind: 'exit', code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    };
    child.on('error', () => {
      if (child.pid === undefined) spawnFailed();
    });
    // The run settles when the child exits, not when its pipes close: a process it left
    // behind may hold them open. The streams get a short drain, then are destroyed.
    child.on('exit', (code) => {
      if (exited) return;
      exited = true;
      clearTimeout(deadline);
      if (killTimer !== undefined) clearTimeout(killTimer);
      drainTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(code);
      }, EXIT_DRAIN_MS);
    });
    child.on('close', (code) => {
      if (child.pid === undefined) {
        spawnFailed();
        return;
      }
      settle(code);
    });
  });
}

export type Envelope = { success: true; data: unknown } | { success: false; message: string };

/** The `--response` envelope bw prints on stdout; undefined for anything else. */
export function parseEnvelope(stdout: string): Envelope | undefined {
  try {
    const m: unknown = JSON.parse(stdout);
    if (m === null || typeof m !== 'object' || Array.isArray(m)) return undefined;
    const o = m as Record<string, unknown>;
    if (o['success'] === true) return { success: true, data: o['data'] };
    if (o['success'] === false && typeof o['message'] === 'string') return { success: false, message: o['message'] };
    return undefined;
  } catch {
    return undefined;
  }
}

/** Texts that need the bw found: filled by session-key.ts. */
export interface Hints {
  login: string;
}

type Row = readonly [match: string | RegExp, code: FailureCode, text: (h: Hints) => string];

/** bw's messages (bw.js 2026.11.2) and what each becomes. Anything else is `internal`. */
export const BW_MESSAGES: readonly Row[] = [
  ['Not found.', 'not_found', () => 'No such item in the vault.'],
  [/^More than one result was found/, 'ambiguous', () => 'More than one item matches; use the item id.'],
  ['You are not logged in.', 'not_logged_in', (h) => h.login],
  ['Vault is locked.', 'locked', () => 'The vault is locked.'],
  ['Premium status is required to use this feature.', 'no_permission', () => 'This account may not generate TOTP codes for this item: it needs Bitwarden Premium, or an organization item of an organization that uses TOTP.'],
  ['No TOTP available for this login.', 'not_found', () => 'This login has no TOTP key.'],
  ["Couldn't generate TOTP code.", 'internal', () => "bw could not generate a TOTP code from this login's key."],
  ['Access to this item type is restricted by organizational policy.', 'no_permission', () => 'An organization policy blocks this item type for this account.'],
];

export function failureFor(message: string, hints: Hints): BackendError {
  const trimmed = message.trim();
  for (const [match, code, text] of BW_MESSAGES) {
    if (typeof match === 'string' ? trimmed === match : match.test(trimmed)) return new BackendError(code, text(hints));
  }
  return new BackendError('internal', 'The bw command failed.');
}

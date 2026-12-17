/**
 * One typed function per bw command the bridge runs. Each passes `--response` (except
 * `--version` and `unlock --raw`), checks the envelope `object` kind and shape it expects, and
 * maps failures through BW_MESSAGES. Decoded values are returned; raw output is never kept,
 * logged or put into an error message.
 */

import type { Environment } from '../paths.ts';
import { BackendError } from './backend.ts';
import type { BwLaunch } from './bw-binary.ts';
import { failureFor, parseEnvelope, runBw, type BwCall, type BwOutcome, type Hints, type RunnerOptions } from './bw-runner.ts';

/** The shape of a `bw unlock --raw` session key; anything else is not taken as a key. */
export const KEY_PATTERN = /^[A-Za-z0-9+/]{40,200}={0,2}$/;

/** A TOTP code: Steam codes are 5 letters and digits, so no digits-only rule. */
const TOTP_PATTERN = /^[A-Za-z0-9]{1,32}$/;

const STATUSES = ['unauthenticated', 'locked', 'unlocked'] as const;

/** Every answer the bridge does not understand gets this text; it never quotes the answer. */
const UNEXPECTED = 'bw printed an answer the bridge does not understand.';

/** `bw unlock` ended without a key. */
export const LOCKED_HINT =
  'The vault is locked and unlocking through Bitwarden Desktop did not succeed: Bitwarden Desktop must be running, with biometric unlock enabled for this account, and the prompt must be confirmed.';

export interface BwStatus {
  status: 'unauthenticated' | 'locked' | 'unlocked';
  userEmail?: string;
  serverUrl?: string;
}

export interface CallContext {
  /**
   * Optional absolute cap (clock ms) for a caller with an overall budget (search, shutdown).
   * Each child's own deadline is computed when it is spawned: now + the per-command timeout
   * (`unlockTimeoutMs` for unlock, `operationTimeoutMs` otherwise), lowered to the cap.
   */
  readonly cap?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** The error an aborted call rejects with (the queue's). */
  readonly abortError?: () => BackendError;
}

export interface BwCommands {
  /** `--version`, plain stdout. */
  version(c: CallContext): Promise<string>;
  /** data.object 'template' -> data.template. */
  status(c: CallContext): Promise<BwStatus>;
  /** `unlock --raw`, interactive, key on stdout. */
  unlock(c: CallContext): Promise<string>;
  /** data.object 'list' -> data.data. */
  listItems(c: CallContext, organizationId?: string): Promise<unknown[]>;
  /** data.object 'item' -> data. */
  getItem(c: CallContext, id: string): Promise<unknown>;
  /** data.object 'string' -> data.data. */
  getTotp(c: CallContext, id: string): Promise<string>;
  listOrganizations(c: CallContext): Promise<unknown[]>;
  listFolders(c: CallContext): Promise<unknown[]>;
  listCollections(c: CallContext): Promise<unknown[]>;
  /** data.object 'message'. */
  sync(c: CallContext): Promise<void>;
}

export type RunFn = (launch: BwLaunch, base: Environment, call: BwCall, o: RunnerOptions) => Promise<BwOutcome>;

export interface CommandsOptions {
  launch: BwLaunch;
  env: Environment;
  /** The held session key, read at each call; undefined while locked. */
  key: () => string | undefined;
  hints: Hints;
  /** The session's clock; also handed to the runner, so caps and child deadlines agree. */
  now: () => number;
  operationTimeoutMs: number;
  unlockTimeoutMs: number;
  runner?: RunnerOptions;
  /** The runner; tests replace it to see the calls. */
  run?: RunFn;
}

type KeyUse = 'none' | 'held';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function unexpected(): BackendError {
  return new BackendError('internal', UNEXPECTED);
}

/** An id or organization id becomes one argument; one that bw could read as an option is refused. */
function argument(value: string): string {
  if (value === '' || value.startsWith('-')) throw new BackendError('internal', 'The bridge refused an id that bw would read as an option.');
  return value;
}

export function createBwCommands(o: CommandsOptions): BwCommands {
  const run = o.run ?? runBw;
  const runner: RunnerOptions = { ...o.runner, now: o.now };

  /** Runs one child and returns its stdout once it exited; every other outcome throws. */
  async function exec(c: CallContext, args: readonly string[], use: KeyUse, interactive = false): Promise<{ code: number | null; stdout: string }> {
    let key: string | undefined;
    if (use === 'held') {
      key = o.key();
      if (key === undefined) throw new BackendError('internal', 'A bw command that needs the vault ran while the bridge held no session key.');
    }
    const now = o.now();
    let deadline = now + (interactive ? o.unlockTimeoutMs : o.operationTimeoutMs);
    if (c.cap !== undefined) {
      if (c.cap <= now) throw new BackendError('timeout', 'The request ran out of time before bw could start.');
      deadline = Math.min(deadline, c.cap);
    }
    const outcome = await run(o.launch, o.env, { args, key, interactive, deadline, signal: c.signal }, runner);
    switch (outcome.kind) {
      case 'exit':
        return { code: outcome.code, stdout: outcome.stdout };
      case 'timeout':
        throw new BackendError('timeout', 'bw did not answer in time.');
      case 'aborted': {
        if (c.abortError !== undefined) throw c.abortError();
        const reason: unknown = c.signal?.reason;
        throw reason instanceof BackendError ? reason : new BackendError('internal', 'The bw command was stopped.');
      }
      case 'failed':
        throw new BackendError('internal', outcome.reason === 'spawn' ? 'bw could not be started.' : 'bw printed more than the bridge reads.');
    }
  }

  /** A `--response` command: the data of a success envelope, after checking its `object` kind. */
  async function data(c: CallContext, args: readonly string[], use: KeyUse, kind: string): Promise<Record<string, unknown>> {
    const { code, stdout } = await exec(c, [...args, '--response'], use);
    const envelope = parseEnvelope(stdout);
    if (envelope === undefined) throw unexpected();
    if (!envelope.success) throw failureFor(envelope.message, o.hints);
    const d = record(envelope.data);
    if (code !== 0 || d === undefined || d['object'] !== kind) throw unexpected();
    return d;
  }

  async function list(c: CallContext, args: readonly string[]): Promise<unknown[]> {
    const d = await data(c, args, 'held', 'list');
    const items = d['data'];
    if (!Array.isArray(items)) throw unexpected();
    return items;
  }

  return {
    async version(c) {
      const { code, stdout } = await exec(c, ['--version'], 'none');
      if (code !== 0) throw new BackendError('bw_missing', 'bw --version failed. Install @bitwarden/cli 2026.11.2 or later, or set the bw_path setting.');
      return stdout.trim();
    },

    async status(c) {
      const d = await data(c, ['status'], 'none', 'template');
      const t = record(d['template']);
      const status = t?.['status'];
      if (t === undefined || typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) throw unexpected();
      const result: BwStatus = { status: status as BwStatus['status'] };
      if (typeof t['userEmail'] === 'string') result.userEmail = t['userEmail'];
      if (typeof t['serverUrl'] === 'string') result.serverUrl = t['serverUrl'];
      return result;
    },

    async unlock(c) {
      const { code, stdout } = await exec(c, ['unlock', '--raw'], 'none', true);
      const key = stdout.trim();
      if (code !== 0 || !KEY_PATTERN.test(key)) throw new BackendError('locked', LOCKED_HINT);
      return key;
    },

    listItems: (c, organizationId) => list(c, organizationId === undefined ? ['list', 'items'] : ['list', 'items', '--organizationid', argument(organizationId)]),

    async getItem(c, id) {
      return data(c, ['get', 'item', argument(id)], 'held', 'item');
    },

    async getTotp(c, id) {
      const d = await data(c, ['get', 'totp', argument(id)], 'held', 'string');
      const code = d['data'];
      if (typeof code !== 'string' || !TOTP_PATTERN.test(code)) throw unexpected();
      return code;
    },

    listOrganizations: (c) => list(c, ['list', 'organizations']),
    listFolders: (c) => list(c, ['list', 'folders']),
    listCollections: (c) => list(c, ['list', 'collections']),

    async sync(c) {
      await data(c, ['sync'], 'held', 'message');
    },
  };
}

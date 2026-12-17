/**
 * The Bitwarden session of the broker: which bw runs, its version, the vault's login state, the
 * session key, the last sync and the name caches. The key lives in one closure variable and
 * reaches bw children only through BW_SESSION (bw-runner.ts); it is never put on an object that
 * is logged or returned.
 *
 * Every bw child runs through one queue (bw-queue.ts). A job first makes the vault usable: the
 * version check (kept once it passed), `bw status`, `bw unlock --raw` through Bitwarden Desktop
 * when the broker holds no key, and a sync right after each unlock. The broker never runs
 * `bw lock`: it removes the account's one stored unlock, so it would also end a session the
 * user unlocked in a terminal. At the idle window and at shutdown the broker forgets its key
 * instead. An unlock elsewhere makes the held key stale: the next job unlocks once more.
 */

import type { Environment } from '../paths.ts';
import type { FailureCode } from '../protocol.ts';
import { BackendError, type Account } from './backend.ts';
import { checkVersion, findBw, launchFor, SYSTEM_FILES, type BwLaunch, type FileProbe } from './bw-binary.ts';
import { createBwCommands, type BwCommands, type CallContext } from './bw-commands.ts';
import { OPERATION_TIMEOUT_MS, createQueue } from './bw-queue.ts';
import type { RunnerOptions } from './bw-runner.ts';
import type { Clock } from './clock.ts';
import type { LogDetail } from './service.ts';

export const UNLOCK_TIMEOUT_MS = 75_000;
/** How long a shutdown waits for the running bw child to be stopped and reaped. */
export const SHUTDOWN_LOCK_MS = 5_000;

/** Bitwarden's own servers; any other one needs `bw config server` before the login. */
export const OFFICIAL_SERVERS: readonly string[] = ['https://vault.bitwarden.com', 'https://vault.bitwarden.eu'];

export interface SessionOptions {
  /**
   * The broker's environment. bw runs with the user's own login: the data directory bw itself
   * picks, as in the user's terminal (bw-runner.ts passes the user's own setting on).
   */
  env: Environment;
  bwPath: string | undefined;
  node: string;
  clock: Clock;
  log(event: string, detail?: LogDetail): void;
  files?: FileProbe;
  runner?: RunnerOptions;
  operationTimeoutMs?: number;
  unlockTimeoutMs?: number;
  shutdownLockMs?: number;
}

export interface Names {
  organizations: Map<string, string>;
  folders: Map<string, string>;
  collections: Map<string, { name: string; organizationId: string }>;
}

/** Per vault (organization id, or null for the personal vault): item ids by lower-cased name. */
export type NameIndex = Map<string, string[]>;

/** What a job inside the vault gets: the commands, and the context (cap, abort) to pass. */
export interface VaultJob {
  bw: BwCommands;
  ctx: CallContext;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Ids by lower-cased name from a `bw list items` answer; only ids and names are read. */
export function buildNameIndex(items: readonly unknown[]): NameIndex {
  const index: NameIndex = new Map();
  for (const item of items) {
    const o = record(item);
    const id = o?.['id'];
    const name = o?.['name'];
    if (typeof id !== 'string' || typeof name !== 'string') continue;
    const key = name.toLowerCase();
    const ids = index.get(key);
    if (ids === undefined) index.set(key, [id]);
    else ids.push(id);
  }
  return index;
}

/** The items of one vault: an organization's, or the personal vault's (no organization id). */
function inVault(items: readonly unknown[], organizationId: string | null): unknown[] {
  return items.filter((item) => {
    const org = record(item)?.['organizationId'];
    return organizationId === null ? org === undefined || org === null : org === organizationId;
  });
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/**
 * What the user runs in a terminal to log bw in, with the `bw` found: `bw login`, and for a
 * self-hosted server `bw config server <url>` first.
 */
export function loginCommand(launch: BwLaunch, serverUrl: string | undefined): string {
  const bw = shellQuote(launch.bw);
  const intro = 'bw is not logged in. Ask the user to run this in a terminal (bw asks for the email, the master password and the two-step code itself):';
  const server = serverUrl?.replace(/\/+$/, '');
  // With no server in bw status, bw logs in to Bitwarden's own server; the text names a
  // self-hosted one as the exception.
  if (server === undefined || server === '') return `${intro} ${bw} login; for a self-hosted server, first ${bw} config server <url> with its URL`;
  if (OFFICIAL_SERVERS.includes(server)) return `${intro} ${bw} login`;
  return `${intro} ${bw} config server ${shellQuote(server)} && ${bw} login`;
}

export interface Session {
  /**
   * Runs `fn` in the queue after status, unlock and the first sync. Without `cap` (describe,
   * resolve, fetch) every child has its own per-command deadline and the job has no overall
   * one; with `cap` (search) a job still queued at the cap rejects with `timeout` and every
   * child's deadline is lowered to it.
   */
  withVault<T>(fn: (job: VaultJob) => Promise<T>, cap?: number): Promise<T>;
  /** Syncs when the last sync is older than `maxAgeMs`; true when it ran. */
  syncIfOlder(job: VaultJob, maxAgeMs: number): Promise<boolean>;
  names(job: VaultJob): Promise<Names>;
  /**
   * The vault's index, cached until the next sync or until the key is forgotten. `from` seeds
   * it from a list the caller already holds (search), so no second `listItems` runs.
   */
  nameIndex(job: VaultJob, organizationId: string | null, from?: readonly unknown[]): Promise<NameIndex>;
  account(): Account | undefined;
  /** Forgets the key, the account and the caches, as Backend.forget says; runs no bw. */
  forget(reason: 'idle' | 'shutdown'): Promise<void>;
  busy(): boolean;
  abort(code: FailureCode, message: string): void;
}

export function createSession(o: SessionOptions): Session {
  const { clock } = o;
  const files = o.files ?? SYSTEM_FILES;
  const operationTimeoutMs = o.operationTimeoutMs ?? OPERATION_TIMEOUT_MS;
  const unlockTimeoutMs = o.unlockTimeoutMs ?? UNLOCK_TIMEOUT_MS;
  const shutdownLockMs = o.shutdownLockMs ?? SHUTDOWN_LOCK_MS;
  const queue = createQueue(clock);

  // The session key: this variable is its only home in the broker.
  let key: string | undefined;
  let currentAccount: Account | undefined;
  let launch: BwLaunch | undefined;
  let commands: BwCommands | undefined;
  let serverUrl: string | undefined;
  let lastSync: number | undefined;
  let cachedNames: Names | undefined;
  const indexes = new Map<string | null, NameIndex>();
  let shutdown: Promise<void> | undefined;

  const hints = {
    get login(): string {
      return launch === undefined ? 'The bridge has not found bw yet.' : loginCommand(launch, serverUrl);
    },
  };

  const clearCaches = (): void => {
    cachedNames = undefined;
    indexes.clear();
  };

  const forget = (): void => {
    key = undefined;
    currentAccount = undefined;
    lastSync = undefined;
    clearCaches();
  };

  const contextFor = (signal: AbortSignal, cap: number | undefined): CallContext => ({
    cap,
    signal,
    abortError: () => queue.aborted() ?? new BackendError('internal', 'The bw command was stopped.'),
  });

  /** The commands for the bw found, once its version check passed; retried after a failure. */
  async function bwReady(ctx: CallContext): Promise<BwCommands> {
    if (commands !== undefined) return commands;
    const found = launchFor(findBw(o.bwPath, o.env['PATH'], files), o.node, files);
    launch = found;
    const candidate = createBwCommands({
      launch: found,
      env: o.env,
      key: () => key,
      hints,
      now: () => clock.now(),
      operationTimeoutMs,
      unlockTimeoutMs,
      runner: { ...o.runner, now: () => clock.now() },
    });
    checkVersion(await candidate.version(ctx));
    commands = candidate;
    return candidate;
  }

  async function syncNow(bw: BwCommands, ctx: CallContext): Promise<void> {
    try {
      await bw.sync(ctx);
    } catch (err) {
      o.log('sync', { result: 'failed' });
      throw err;
    }
    lastSync = clock.now();
    clearCaches();
    o.log('sync', { result: 'ok' });
  }

  /** Status, unlock and the first sync, when no key is held. */
  async function unlocked(bw: BwCommands, ctx: CallContext): Promise<void> {
    if (key !== undefined) return;
    const status = await bw.status(ctx);
    serverUrl = status.serverUrl;
    if (status.status === 'unauthenticated') throw new BackendError('not_logged_in', loginCommand(launch as BwLaunch, status.serverUrl));
    // `locked`, or `unlocked` for a key the broker does not hold: either way the broker unlocks
    // for a key of its own, and leaves bw's lock state to the user.
    let fresh: string;
    try {
      fresh = await bw.unlock(ctx);
    } catch (err) {
      o.log('unlock', { result: err instanceof BackendError && err.code === 'timeout' ? 'timeout' : 'locked' });
      throw err;
    }
    key = fresh;
    currentAccount = { email: status.userEmail ?? '', server: status.serverUrl ?? '' };
    o.log('unlock', { result: 'ok' });
    await syncNow(bw, ctx);
  }

  function withVault<T>(fn: (job: VaultJob) => Promise<T>, cap?: number): Promise<T> {
    return queue.run(async (signal) => {
      const ctx = contextFor(signal, cap);
      try {
        const bw = await bwReady(ctx);
        const heldBefore = key !== undefined;
        await unlocked(bw, ctx);
        try {
          return await fn({ bw, ctx });
        } catch (err) {
          // A key from an earlier job stops working when an unlock elsewhere (a terminal)
          // replaced bw's one stored unlock: unlock once more and rerun, within the same cap. A
          // key unlocked in this job is not retried, so a cancelled prompt never brings a second.
          if (!heldBefore || !(err instanceof BackendError) || err.code !== 'locked') throw err;
          forget();
          o.log('forget', { reason: 'stale' });
          await unlocked(bw, ctx);
          return await fn({ bw, ctx });
        }
      } catch (err) {
        // bw no longer takes the key, or it lost its login: drop the key, the account and the
        // caches, so the next job reads the status again.
        if (err instanceof BackendError && (err.code === 'locked' || err.code === 'not_logged_in')) forget();
        throw err;
      }
    }, cap);
  }

  /** At the idle window: waits for the running job, then forgets. bw is left as it is. */
  async function forgetAtIdle(): Promise<void> {
    await queue.run(async () => {
      if (key === undefined) return;
      forget();
      o.log('forget', { reason: 'idle' });
    });
  }

  /**
   * Before the broker exits: stops the queue and waits for the running job's child to be
   * reaped, within `shutdownLockMs`, then forgets. No bw command runs.
   */
  async function forgetAtShutdown(): Promise<void> {
    let budget: unknown;
    const expired = new Promise<'expired'>((resolve) => {
      budget = clock.setTimeout(() => resolve('expired'), shutdownLockMs);
    });
    queue.abort('displaced', 'The broker is shutting down.');
    try {
      // The running job's child was signalled by the abort; the runner stops and reaps it. A
      // job slow outside bw may outlast the budget: the broker does not wait for it.
      await Promise.race([queue.idle(), expired]);
    } finally {
      clock.clearTimeout(budget);
      forget();
      o.log('forget', { reason: 'shutdown' });
    }
  }

  return {
    withVault,

    async syncIfOlder(job, maxAgeMs) {
      if (lastSync !== undefined && clock.now() - lastSync <= maxAgeMs) return false;
      await syncNow(job.bw, job.ctx);
      return true;
    },

    async names(job) {
      if (cachedNames !== undefined) return cachedNames;
      const organizations = new Map<string, string>();
      for (const org of await job.bw.listOrganizations(job.ctx)) {
        const r = record(org);
        if (typeof r?.['id'] === 'string' && typeof r['name'] === 'string') organizations.set(r['id'], r['name']);
      }
      const folders = new Map<string, string>();
      for (const folder of await job.bw.listFolders(job.ctx)) {
        const r = record(folder);
        if (typeof r?.['id'] === 'string' && typeof r['name'] === 'string') folders.set(r['id'], r['name']);
      }
      const collections = new Map<string, { name: string; organizationId: string }>();
      for (const collection of await job.bw.listCollections(job.ctx)) {
        const r = record(collection);
        if (typeof r?.['id'] === 'string' && typeof r['name'] === 'string' && typeof r['organizationId'] === 'string') {
          collections.set(r['id'], { name: r['name'], organizationId: r['organizationId'] });
        }
      }
      cachedNames = { organizations, folders, collections };
      return cachedNames;
    },

    async nameIndex(job, organizationId, from) {
      const cached = indexes.get(organizationId);
      if (cached !== undefined) return cached;
      const items = from ?? (await job.bw.listItems(job.ctx, organizationId ?? undefined));
      const index = buildNameIndex(inVault(items, organizationId));
      indexes.set(organizationId, index);
      return index;
    },

    account: () => (currentAccount === undefined ? undefined : { ...currentAccount }),

    forget(reason) {
      if (reason === 'shutdown') {
        shutdown ??= forgetAtShutdown();
        return shutdown;
      }
      return forgetAtIdle();
    },

    busy: () => queue.busy(),
    abort: (code, message) => queue.abort(code, message),
  };
}

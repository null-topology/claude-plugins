/**
 * An in-memory stand-in for the vault side of the lookup and search tests: a BwCommands that
 * answers from a local copy of the vault (built with the envelope fixtures), a sync that
 * replaces the local copy with the server's, and a session with the sync rule and the name
 * caches of session-key.ts. No process is started. Every call is recorded with the cap of its
 * call context.
 */

import { BackendError } from '../../src/broker/backend.ts';
import type { BwCommands, CallContext } from '../../src/broker/bw-commands.ts';
import type { LookupSession } from '../../src/broker/bw-lookup.ts';
import { failureFor } from '../../src/broker/bw-runner.ts';
import { buildNameIndex, type NameIndex, type Names, type VaultJob } from '../../src/broker/session-key.ts';
import { itemEnvelope } from '../fixtures/bw-envelopes.ts';

export interface VaultData {
  items: Record<string, unknown>[];
  organizations: { id: string; name: string }[];
  folders: { id: string; name: string }[];
  collections: { id: string; name: string; organizationId: string }[];
  /** Current TOTP codes by item id; an item without one answers "No TOTP available for this login." */
  totp: Record<string, string>;
}

export interface Call {
  command: string;
  cap: number | undefined;
}

export interface FakeVault {
  /** What `bw` answers now, from its last sync. */
  local: VaultData;
  /** What the next sync brings; unchanged local data when undefined. */
  server: VaultData | undefined;
  calls: Call[];
  /** The clock the session's sync rule reads. */
  now: number;
  /** When the last sync ran (clock ms); undefined: never. */
  lastSync: number | undefined;
  bw: BwCommands;
  session: LookupSession;
  job(cap?: number): VaultJob;
  /** The commands run, in order. */
  commands(): string[];
  /** Runs inside a call before it answers: it may move the clock, or throw as a child killed at its deadline. */
  during: ((command: string) => void) | undefined;
}

const HINTS = { login: 'Log in first.' };

export function emptyVault(over: Partial<VaultData> = {}): VaultData {
  return { items: [], organizations: [], folders: [], collections: [], totp: {}, ...over };
}

function copy(v: VaultData): VaultData {
  return structuredClone(v);
}

export function fakeVault(local: VaultData, o: { now?: number; lastSync?: number } = {}): FakeVault {
  let cachedNames: Names | undefined;
  const indexes = new Map<string | null, NameIndex>();
  const v: FakeVault = {
    local: copy(local),
    server: undefined,
    calls: [],
    now: o.now ?? 1_000_000,
    lastSync: o.lastSync ?? o.now ?? 1_000_000,
    bw: undefined as unknown as BwCommands,
    session: undefined as unknown as LookupSession,
    job: (cap) => ({ bw: v.bw, ctx: { cap } }),
    commands: () => v.calls.map((c) => c.command),
    during: undefined,
  };

  const call = (c: CallContext, command: string): void => {
    v.calls.push({ command, cap: c.cap });
    // As the runner: no child starts once the cap has passed.
    if (c.cap !== undefined && c.cap <= v.now) throw new BackendError('timeout', 'The request ran out of time before bw could start.');
    v.during?.(command);
  };

  const refuse = (name: string) => async (): Promise<never> => {
    throw new Error(`the lookup must not call bw ${name}`);
  };

  v.bw = {
    version: refuse('--version'),
    status: refuse('status'),
    unlock: refuse('unlock'),
    async listItems(c, organizationId) {
      call(c, organizationId === undefined ? 'list items' : `list items --organizationid ${organizationId}`);
      // As bw list items: an item in the trash (deletedDate set) is left out; bw get item still returns it.
      const items = v.local.items.filter((i) => (organizationId === undefined || i['organizationId'] === organizationId) && (i['deletedDate'] ?? null) === null);
      return structuredClone(items);
    },
    async getItem(c, id) {
      call(c, `get item ${id}`);
      const found = v.local.items.find((i) => i['id'] === id);
      if (found === undefined) throw failureFor('Not found.', HINTS);
      return (itemEnvelope(structuredClone(found)) as { data: unknown }).data;
    },
    async getTotp(c, id) {
      call(c, `get totp ${id}`);
      const code = v.local.totp[id];
      if (code === undefined) throw failureFor('No TOTP available for this login.', HINTS);
      return code;
    },
    async listOrganizations(c) {
      call(c, 'list organizations');
      return v.local.organizations.map((org) => ({ object: 'organization', ...org }));
    },
    async listFolders(c) {
      call(c, 'list folders');
      return [{ object: 'folder', id: null, name: 'No Folder' }, ...v.local.folders.map((f) => ({ object: 'folder', ...f }))];
    },
    async listCollections(c) {
      call(c, 'list collections');
      return v.local.collections.map((col) => ({ object: 'collection', ...col }));
    },
    async sync(c) {
      call(c, 'sync');
      if (v.server !== undefined) v.local = copy(v.server);
    },
  };

  const record = (x: unknown): Record<string, unknown> | undefined => (x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined);

  v.session = {
    async syncIfOlder(job, maxAgeMs) {
      if (v.lastSync !== undefined && v.now - v.lastSync <= maxAgeMs) return false;
      await job.bw.sync(job.ctx);
      v.lastSync = v.now;
      cachedNames = undefined;
      indexes.clear();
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
      for (const f of await job.bw.listFolders(job.ctx)) {
        const r = record(f);
        if (typeof r?.['id'] === 'string' && typeof r['name'] === 'string') folders.set(r['id'], r['name']);
      }
      const collections = new Map<string, { name: string; organizationId: string }>();
      for (const col of await job.bw.listCollections(job.ctx)) {
        const r = record(col);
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
      const inVault = items.filter((i) => {
        const org = record(i)?.['organizationId'];
        return organizationId === null ? org === undefined || org === null : org === organizationId;
      });
      const index = buildNameIndex(inVault);
      indexes.set(organizationId, index);
      return index;
    },
    account: () => ({ email: 'user@example.test', server: 'https://vault.example.test' }),
  };
  return v;
}

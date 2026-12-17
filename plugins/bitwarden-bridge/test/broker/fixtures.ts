/**
 * Synthetic Bitwarden data for the broker tests and a fake Backend that serves it. Ids are
 * made up; values are marked `synthetic` so a test can assert none of them leaks. No bw runs.
 */

import { BackendError, type Account, type Backend, type FieldTarget, type ItemDescription, type SearchResult } from '../../src/broker/backend.ts';
import type { FieldClass } from '../../src/fields.ts';
import type { FailureCode } from '../../src/protocol.ts';

export const ACCOUNT: Account = { email: 'user@example.test', server: 'https://vault.example.test' };
/** What the window's account row shows: the snapshot fixed at issue. */
export const ACCOUNT_LABEL = `${ACCOUNT.email} · ${ACCOUNT.server}`;

export const VAULT = { id: null, name: 'My vault' } as const;
export const ITEM_ID = '0b6f3c1e-8f0a-4a57-9d43-2f1f0c9a7e11';
export const ITEM_NAME = 'Deploy server';
export const ITEM_REF = `bw://~/${ITEM_NAME}`;

export const TOKEN_REF = `${ITEM_REF}/fields/api token`;
export const TOKEN_VALUE = 'synthetic-api-token-value';
export const PASSWORD_REF = `${ITEM_REF}/login/password`;
export const PASSWORD_VALUE = 'synthetic-password-1';
export const USERNAME_REF = `${ITEM_REF}/login/username`;
export const USERNAME_VALUE = 'synthetic-user';
/** A secret shorter than 8 characters: issued and delivered, never masked. */
export const PIN_REF = `${ITEM_REF}/fields/pin`;
export const PIN_VALUE = 'syn';

function target(ref: string, path: string, cls: FieldClass, binding: FieldTarget['binding']): FieldTarget {
  return {
    ref,
    itemId: ITEM_ID,
    organizationId: null,
    vault: VAULT.name,
    folder: 'Work',
    collections: [],
    item: ITEM_NAME,
    itemType: 'Login',
    reprompt: false,
    path,
    cls,
    binding,
    account: ACCOUNT_LABEL,
  };
}

export interface FakeField {
  target: FieldTarget;
  value: string;
}

/** The fields the fake vault holds, by the ref `resolve` gets. */
export function defaultFields(): Map<string, FakeField> {
  return new Map([
    [TOKEN_REF, { target: target(TOKEN_REF, 'fields/api token', 'secret', { kind: 'named', name: 'api token', type: 1 }), value: TOKEN_VALUE }],
    [PASSWORD_REF, { target: target(PASSWORD_REF, 'login/password', 'secret', { kind: 'fixed' }), value: PASSWORD_VALUE }],
    [USERNAME_REF, { target: target(USERNAME_REF, 'login/username', 'plain', { kind: 'fixed' }), value: USERNAME_VALUE }],
    [PIN_REF, { target: target(PIN_REF, 'fields/pin', 'secret', { kind: 'named', name: 'pin', type: 1 }), value: PIN_VALUE }],
  ]);
}

export function defaultDescription(): ItemDescription {
  return {
    ref: ITEM_REF,
    vault: { ...VAULT },
    item: { id: ITEM_ID, name: ITEM_NAME, type: 'Login' },
    folder: 'Work',
    collections: [],
    reprompt: false,
    fields: [
      { path: 'login/username', ref: USERNAME_REF, label: 'Username', type: 'Text', cls: 'plain' },
      { path: 'login/password', ref: PASSWORD_REF, label: 'Password', type: 'Password', cls: 'secret' },
      { path: 'fields/api token', ref: TOKEN_REF, label: 'api token', type: 'Hidden', cls: 'secret' },
      { path: 'fields/pin', ref: PIN_REF, label: 'pin', type: 'Hidden', cls: 'short' },
    ],
  };
}

export interface FakeBackend extends Backend {
  /** The fields by ref; a test may change a value or delete a field between issue and approve. */
  fields: Map<string, FakeField>;
  /** The items `describe` answers for, by item ref. */
  items: Map<string, ItemDescription>;
  /** What `search` answers. */
  searchResult: SearchResult;
  /** Every call, as `search <query>`, `describe <ref>`, `resolve <ref>`, `fetch <ref>`, `forget <reason>` or `abort <code>`. */
  calls: string[];
  /** The search parameters, as the service passed them. */
  searches: Parameters<Backend['search']>[0][];
  /** The account of the key the fake holds; undefined once it forgot it. */
  unlockedAs: Account | undefined;
  /** Runs inside `fetch` before it answers: it may wait, or throw. */
  onFetch: ((target: FieldTarget) => Promise<void> | void) | undefined;
  /** Runs inside `resolve` and `describe` before they answer: it may wait, or throw. */
  onLookup: ((ref: string) => Promise<void> | void) | undefined;
  /** Runs inside `forget`; its promise is what `forget` returns. */
  onForget: ((reason: 'idle' | 'shutdown') => Promise<void>) | undefined;
  /** The abort the service asked for, once. */
  aborted: { code: FailureCode; message: string } | undefined;
}

export function fakeBackend(): FakeBackend {
  let running = 0;
  const b: FakeBackend = {
    fields: defaultFields(),
    items: new Map([[ITEM_REF, defaultDescription()]]),
    searchResult: { results: [], truncated: false },
    calls: [],
    searches: [],
    unlockedAs: undefined,
    onFetch: undefined,
    onLookup: undefined,
    onForget: undefined,
    aborted: undefined,

    async search(p) {
      b.calls.push(`search ${p.query}`);
      b.searches.push(p);
      return tracked(async () => structuredClone(b.searchResult));
    },

    async describe(ref) {
      b.calls.push(`describe ${ref}`);
      return tracked(async () => {
        await b.onLookup?.(ref);
        if (!ref.startsWith('bw://')) throw new BackendError('bad_ref', 'A ref starts with bw://.');
        const item = b.items.get(ref);
        if (item === undefined) throw new BackendError('not_found', 'No such item in the vault.');
        return structuredClone(item);
      });
    },

    async resolve(ref) {
      b.calls.push(`resolve ${ref}`);
      return tracked(async () => {
        await b.onLookup?.(ref);
        if (!ref.startsWith('bw://')) throw new BackendError('bad_ref', 'A ref starts with bw://.');
        const field = b.fields.get(ref);
        if (field === undefined) throw new BackendError('not_found', 'No such item in the vault.');
        return { target: { ...field.target, collections: [...field.target.collections] }, value: field.value };
      });
    },

    async fetch(t) {
      b.calls.push(`fetch ${t.ref}`);
      return tracked(async () => {
        await b.onFetch?.(t);
        const field = b.fields.get(t.ref);
        if (field === undefined || field.target.cls !== t.cls) throw new BackendError('field_gone', 'The field changed since the ticket was issued.');
        return field.value;
      });
    },

    account: () => (b.unlockedAs === undefined ? undefined : { ...b.unlockedAs }),

    forget(reason) {
      b.calls.push(`forget ${reason}`);
      if (b.onForget !== undefined) return b.onForget(reason);
      if (reason === 'idle' || reason === 'shutdown') b.unlockedAs = undefined;
      return Promise.resolve();
    },

    busy: () => running > 0,

    abort(code, message) {
      b.calls.push(`abort ${code}`);
      b.aborted ??= { code, message };
    },
  };

  async function tracked<T>(fn: () => Promise<T>): Promise<T> {
    if (b.aborted !== undefined) throw new BackendError(b.aborted.code, b.aborted.message);
    running++;
    try {
      const result = await fn();
      // A successful operation leaves the vault unlocked, as the real backend does.
      b.unlockedAs ??= { ...ACCOUNT };
      return result;
    } finally {
      running--;
    }
  }

  return b;
}

/** Every secret string the fixture fields carry. */
export function fixtureSecrets(fields: ReadonlyMap<string, FakeField> = defaultFields()): string[] {
  return [...fields.values()].filter((f) => f.target.cls === 'secret').map((f) => f.value);
}

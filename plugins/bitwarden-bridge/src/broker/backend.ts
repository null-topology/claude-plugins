/**
 * What the broker service needs from the password manager: the error every Bitwarden module
 * throws, the account the CLI is logged in as, the shapes the tools answer with (never a
 * value), the target fixed when tickets are issued, and the Backend interface itself.
 */

import type { FieldClass } from '../fields.ts';
import type { FailureCode } from '../protocol.ts';

export class BackendError extends Error {
  override name = 'BackendError';
  readonly code: FailureCode;

  constructor(code: FailureCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** From `bw status`: who the CLI is logged in as, and where. */
export interface Account {
  email: string;
  server: string;
}

/** One row of the `fields` tool: never a value. `cls` is `short` when the secret is too short to mask. */
export interface FieldEntry {
  path: string;
  ref: string;
  label: string;
  type: string;
  cls: 'secret' | 'plain' | 'short' | 'hidden';
}

export interface SearchHit {
  ref: string;
  vault: { id: string | null; name: string };
  item: { id: string; name: string; type: string };
  folder?: string;
  collections?: string[];
  field?: { path: string; ref: string };
}

export interface SearchResult {
  results: SearchHit[];
  truncated: boolean;
}

export interface ItemDescription {
  /** The item's canonical ref, `bw://<vault>/<item>`. */
  ref: string;
  vault: { id: string | null; name: string };
  item: { id: string; name: string; type: string };
  folder?: string;
  collections: string[];
  reprompt: boolean;
  fields: FieldEntry[];
}

/** Everything fixed at issue: what the window shows and what the approve-time read checks. */
export interface FieldTarget {
  readonly ref: string;
  readonly itemId: string;
  readonly organizationId: string | null;
  readonly vault: string;
  readonly folder: string | undefined;
  readonly collections: readonly string[];
  readonly item: string;
  readonly itemType: string;
  readonly reprompt: boolean;
  /** The canonical field path, such as `login/password` or `fields/#2`. */
  readonly path: string;
  readonly cls: FieldClass;
  /**
   * Follows the canonical path the window shows: a position (`fields/#n`, `login/uri/<n>`) is
   * bound to the item's revision, a named custom field to its name and type.
   */
  readonly binding: { kind: 'revision'; revisionDate: string } | { kind: 'named'; name: string; type: number } | { kind: 'fixed' };
  /** `<email> · <server>` at issue, kept so the window shows it even after the broker forgot its key. */
  readonly account: string;
}

export interface Resolved {
  target: FieldTarget;
  value: string;
}

export interface Backend {
  /** `deadline` is absolute (clock ms): search returns what it has when it passes. */
  search(p: { query: string; vault?: string | undefined; fields?: boolean | undefined; deadline: number }): Promise<SearchResult>;
  describe(ref: string): Promise<ItemDescription>;
  resolve(ref: string): Promise<Resolved>;
  fetch(target: FieldTarget): Promise<string>;
  account(): Account | undefined;
  /**
   * Forgets the session key, the account and the caches; bw itself is left as it is (no
   * `bw lock`). `'idle'` waits for the running bw job; `'shutdown'` stops the queue first and
   * returns within its budget.
   */
  forget(reason: 'idle' | 'shutdown'): Promise<void>;
  busy(): boolean;
  abort(code: FailureCode, message: string): void;
}

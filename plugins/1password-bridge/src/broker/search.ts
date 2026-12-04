/**
 * The `search` op: items whose title holds the query, and with `fields` also the fields whose
 * title or section title holds it. It reads titles and ids only; values never reach it, as
 * `getOutlines` drops them in the adapter.
 *
 * Each SDK call runs as its own pool operation, so a long search does not hold the account's
 * queue against other requests. The scan stops at the hit cap or at the deadline and answers
 * with what it found so far, marked `truncated`. The deadline starts once `listVaults` has
 * answered, so a cold or locked account or a long queue fails that call the way `fields` would
 * (the pool's own errors) instead of answering an empty `ok`.
 */

import type { SearchHit } from '../protocol.ts';
import { LookupError, pickVault, vaultTitles } from './lookup.ts';
import type { AccountClient, VaultInfo } from './onepassword.ts';
import type { Clock } from './pool.ts';

/** The most hits one search returns; reaching it stops the scan. */
export const SEARCH_MAX_HITS = 100;
/** How long one search may scan before it answers with what it found. */
export const SEARCH_DEADLINE_MS = 60_000;
/** The most items one `getOutlines` call reads. */
export const SEARCH_BATCH = 50;

export interface SearchOptions {
  /** Trimmed, matched case-insensitively as a substring. */
  query: string;
  /** A vault segment as in a ref: id, title, or the personal vault alias. */
  vault?: string;
  /** Match field and section titles too; reads every item of the searched vaults. */
  fields?: boolean;
  clock: Pick<Clock, 'now' | 'setTimeout' | 'clearTimeout'>;
  deadlineMs?: number;
  maxHits?: number;
  batch?: number;
}

export interface SearchResult {
  results: SearchHit[];
  truncated: boolean;
  skipped: number;
}

/** Runs one SDK call as a pool operation on the searched account. */
export type RunOnAccount = <T>(fn: (client: AccountClient) => Promise<T>) => Promise<T>;

const EXPIRED: unique symbol = Symbol('expired');

export async function search(run: RunOnAccount, options: SearchOptions): Promise<SearchResult> {
  const { clock } = options;
  const maxHits = options.maxHits ?? SEARCH_MAX_HITS;
  const batch = options.batch ?? SEARCH_BATCH;
  const needle = options.query.toLowerCase();
  const holds = (title: string): boolean => title !== '' && title.toLowerCase().includes(needle);

  const results: SearchHit[] = [];
  let skipped = 0;
  const done = (truncated: boolean): SearchResult => ({ results, truncated, skipped });
  /** Adds a hit; true when the cap is reached and the scan must stop. */
  const add = (hit: SearchHit): boolean => {
    results.push(hit);
    return results.length >= maxHits;
  };

  // The vault listing runs without the deadline: its failures are the pool's, as for `fields`.
  const vaults = await run((c) => c.listVaults());
  const deadline = clock.now() + (options.deadlineMs ?? SEARCH_DEADLINE_MS);

  /** One SDK call, or EXPIRED when the deadline passes first; no call starts after the deadline. */
  const call = async <T>(fn: (client: AccountClient) => Promise<T>): Promise<T | typeof EXPIRED> => {
    const remaining = deadline - clock.now();
    if (remaining <= 0) return EXPIRED;
    // A job that waited in the account's queue past the deadline makes no SDK call. The pool
    // still connects before it runs the job, so a cold account may still ask to authorize.
    const pending = run<T | typeof EXPIRED>((client) => (clock.now() >= deadline ? Promise.resolve(EXPIRED) : fn(client)));
    // A call the deadline overtook still settles in the pool; its outcome is no longer read.
    pending.catch(() => {});
    let handle: unknown;
    const timer = new Promise<typeof EXPIRED>((resolve) => {
      handle = clock.setTimeout(() => resolve(EXPIRED), remaining);
    });
    try {
      return await Promise.race([pending, timer]);
    } finally {
      clock.clearTimeout(handle);
    }
  };

  const searched = scope(vaults, options.vault);

  for (const vault of searched) {
    const listed = await call((c) => c.listItems(vault.id));
    if (listed === EXPIRED) return done(true);
    const v = { id: vault.id, title: vault.title };
    for (let start = 0; start < listed.length; start += batch) {
      const chunk = listed.slice(start, start + batch);
      for (const item of chunk) {
        if (holds(item.title) && add({ vault: v, item: { id: item.id, title: item.title, category: item.category } })) return done(true);
      }
      if (!options.fields) continue;
      const outlines = await call((c) => c.getOutlines(vault.id, chunk.map((item) => item.id)));
      if (outlines === EXPIRED) return done(true);
      skipped += outlines.skipped;
      for (const item of outlines.items) {
        const sections = new Map(item.sections.map((s) => [s.id, s.title]));
        for (const f of item.fields) {
          const section = f.sectionId === undefined ? undefined : sections.get(f.sectionId) || undefined;
          if (!holds(f.title) && !(section !== undefined && holds(section))) continue;
          const field: NonNullable<SearchHit['field']> = { id: f.id, title: f.title };
          if (f.sectionId !== undefined) field.sectionId = f.sectionId;
          if (section !== undefined) field.section = section;
          if (add({ vault: v, item: { id: item.id, title: item.title, category: item.category }, field })) return done(true);
        }
      }
    }
  }
  return done(false);
}

/** The vaults a search reads: all, or the one `segment` names as a ref's vault segment would. */
function scope(vaults: VaultInfo[], segment: string | undefined): VaultInfo[] {
  if (segment === undefined) return vaults;
  const found = pickVault(vaults, segment);
  if (found.length > 1) {
    throw new LookupError('ambiguous', `Vault ${JSON.stringify(segment)} matches ${found.length} vaults (ids ${found.map((v) => v.id).join(', ')}); use a vault id`);
  }
  if (found.length === 0) throw new LookupError('not_found', `No vault ${JSON.stringify(segment)} in this account (its vaults: ${vaultTitles(vaults)})`);
  return found;
}

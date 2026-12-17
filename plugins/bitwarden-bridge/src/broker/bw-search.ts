/**
 * The `search` op: items whose name holds the query (case-insensitive), and with `fields` also
 * the custom fields whose name holds it, one hit per field. One `bw list items` answers it, for
 * one vault or all of them; names and ids are read from it and every value is dropped with the
 * list when the search returns.
 *
 * The search has a cap (absolute clock ms) that every bw call of its job gets. The cap reached
 * before the item list returned is `timeout`, as for every other tool; after it, the hits found
 * so far are returned, marked `truncated`.
 */

import { formatPath } from '../bw-ref.ts';
import { customFieldsOf, itemTypeName, parseItem, type Item } from '../fields.ts';
import type { SearchHit, SearchResult } from './backend.ts';
import { collectionsOf, customPath, folderOf, refsFor, resolveVault, vaultOf, withRetry, type LookupSession, type Vault } from './bw-lookup.ts';
import type { NameIndex, VaultJob } from './session-key.ts';

/** How long one search may take, from the request. */
export const SEARCH_DEADLINE_MS = 60_000;
/** The most hits one search returns. */
export const SEARCH_MAX_HITS = 100;
/** A search syncs first when the last sync is older than this. */
export const SEARCH_SYNC_AGE_MS = 300_000;

export interface SearchParams {
  query: string;
  /** A vault segment as in a ref: `~`, an alias, an organization name or id. */
  vault?: string | undefined;
  fields?: boolean | undefined;
  /** The cap, absolute clock ms. */
  deadline: number;
}

export async function search(job: VaultJob, session: LookupSession, p: SearchParams, now: () => number): Promise<SearchResult> {
  await session.syncIfOlder(job, SEARCH_SYNC_AGE_MS);
  let names = await session.names(job);
  let scope: Vault | undefined;
  const segment = p.vault;
  if (segment !== undefined) {
    // A miss is listed again after a sync, when the last one is old enough (as for a ref).
    scope = await withRetry(job, session, async () => {
      names = await session.names(job);
      return resolveVault(segment, names);
    });
  }
  const listed = await job.bw.listItems(job.ctx, scope?.organizationId ?? undefined);
  if (now() >= p.deadline) return { results: [], truncated: true };

  // First pass: the items of the searched vaults, and each vault's index over all its items.
  const items: Item[] = [];
  for (const raw of listed) {
    let item: Item;
    try {
      item = parseItem(raw);
    } catch {
      // A sealed or malformed item has no name the search can read.
      continue;
    }
    if (scope !== undefined && item.organizationId !== scope.organizationId) continue;
    items.push(item);
  }
  const indexes = new Map<string | null, NameIndex>();
  for (const item of items) {
    if (!indexes.has(item.organizationId)) indexes.set(item.organizationId, await session.nameIndex(job, item.organizationId, listed));
  }

  // Second pass: the hits, checking the cap between items.
  const needle = p.query.toLowerCase();
  const holds = (name: string): boolean => name.toLowerCase().includes(needle);
  const results: SearchHit[] = [];
  const add = (hit: SearchHit): boolean => {
    if (results.length >= SEARCH_MAX_HITS) return false;
    results.push(hit);
    return true;
  };
  for (const item of items) {
    if (now() >= p.deadline) return { results, truncated: true };
    const refs = refsFor(item, names, indexes.get(item.organizationId) ?? new Map());
    const base: SearchHit = { ref: refs.item, vault: vaultOf(item.organizationId, names), item: { id: item.id, name: item.name, type: itemTypeName(item.type) } };
    const folder = folderOf(item, names);
    if (folder !== undefined) base.folder = folder;
    const collections = collectionsOf(item, names);
    if (collections.length > 0) base.collections = collections;
    if (holds(item.name) && !add(base)) return { results, truncated: true };
    if (p.fields !== true) continue;
    for (const c of customFieldsOf(item)) {
      if (c.value.state === 'none' || !holds(c.name)) continue;
      const out = refs.field(customPath(item, c), { kind: 'customIndex', index: c.index });
      if (!add({ ...base, field: { path: formatPath(out.path), ref: out.ref } })) return { results, truncated: true };
    }
  }
  return { results, truncated: false };
}

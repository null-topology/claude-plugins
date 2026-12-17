/**
 * The Backend the broker service uses, built from the Bitwarden session (session-key.ts), the
 * lookup (bw-lookup.ts) and the search (bw-search.ts). Each method is one job in the session's
 * queue. Only search has an overall cap, its deadline; describe, resolve and fetch leave each
 * bw child its own per-command timeout. A reference is parsed before any job is queued, so a
 * bad one starts no bw.
 */

import { parseFieldRef, parseItemRef, RefError } from '../bw-ref.ts';
import { BackendError, type Backend } from './backend.ts';
import { describeItem, fetchField, resolveField, withRetry } from './bw-lookup.ts';
import { search } from './bw-search.ts';
import { createSession, type SessionOptions } from './session-key.ts';

/** describe and resolve sync first when the last sync is older than this. */
export const READ_SYNC_AGE_MS = 300_000;

function parsed<T>(parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    if (err instanceof RefError) throw new BackendError('bad_ref', err.message);
    throw err;
  }
}

export function createBitwardenBackend(o: SessionOptions): Backend {
  const session = createSession(o);
  return {
    search: (p) => session.withVault((job) => search(job, session, p, () => o.clock.now()), p.deadline),

    async describe(ref) {
      const r = parsed(() => parseItemRef(ref));
      return session.withVault(async (job) => {
        await session.syncIfOlder(job, READ_SYNC_AGE_MS);
        return withRetry(job, session, () => describeItem(job, session, r));
      });
    },

    async resolve(ref) {
      const r = parsed(() => parseFieldRef(ref));
      return session.withVault(async (job) => {
        await session.syncIfOlder(job, READ_SYNC_AGE_MS);
        return withRetry(job, session, () => resolveField(job, session, r));
      });
    },

    fetch: (target) => session.withVault((job) => fetchField(job, session, target)),
    account: () => session.account(),
    forget: (reason) => session.forget(reason),
    busy: () => session.busy(),
    abort: (code, message) => session.abort(code, message),
  };
}

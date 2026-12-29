/**
 * At startup and after /clear: compares the session's handoff directories with the database, counts
 * the tasks nobody has closed and, once on a system, introduces the memory to a session that sees all
 * projects.
 */

import { fileURLToPath } from 'node:url';
import { resolveScope } from '../scope.ts';
import { visibleTasks } from '../search/tasks.ts';
import type { Settings } from '../settings.ts';
import { recordFailure, type Unavailable } from '../store/directory.ts';
import { explain } from '../store/explain.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { openStore, write } from '../store/store.ts';
import { catchUpSession, LIMIT_MS } from './catch-up.ts';
import type { HookEvent, HookOutput } from './output.ts';
import { unfinishedLine } from './unfinished.ts';

const FIRST_START =
  'seamless: handoffs of all projects on this system can now be found from every session. SEAMLESS_ANCESTORS=0 limits a session '
  + 'to its own directory and below, SEAMLESS_MEMORY=off switches this off. A 34 MB language model is downloaded once.';

/** The one line for a memory that stays out of work until somebody acts. The rest passes. */
function cannotWork(state: Unavailable, settings: Settings): HookOutput {
  if (!['not-writable', 'no-fts5', 'other-system', 'rebuilding', 'damaged'].includes(state)) return {};
  const cli = fileURLToPath(new URL('cli.js', import.meta.url));
  const line = `seamless: the handoff memory is not working: ${explain(state, settings, cli)}. Handoffs work without it.`;
  return { context: line, message: line };
}

/** Whether this process is the one to introduce the memory. When the lock is not to be had, the next start is. */
function isFirstStart(db: DatabaseSync): boolean {
  if (db.prepare("SELECT 1 FROM meta WHERE key = 'announced'").get()) return false;
  const insert = "INSERT INTO meta (key, value) VALUES ('announced', '1') ON CONFLICT DO NOTHING";
  return write(db, () => Number(db.prepare(insert).run().changes) === 1) === true;
}

export async function sessionStart(event: HookEvent, settings: Settings, deadline: number): Promise<HookOutput> {
  if (event.source !== 'startup' && event.source !== 'clear') return {};
  const opened = openStore(settings);
  if (opened.state !== 'open') return cannotWork(opened.state, settings);
  const { db } = opened;
  try {
    const scope = resolveScope(settings);
    const end = Math.min(deadline, Date.now() + LIMIT_MS);
    const { complete } = catchUpSession(db, scope, end);
    // Ended before its time, it met a lock; the next start catches up and counts.
    if (Date.now() >= deadline || (!complete && Date.now() < end)) return {};
    const line = unfinishedLine(visibleTasks(db, scope), complete);
    // Last: whatever fails before leaves the introduction to the next start. So does a session that is
    // limited to its own project, for which it would not be true.
    const message = [...(!scope.limited && isFirstStart(db) ? [FIRST_START] : []), ...(line === undefined ? [] : [line])].join('\n');
    return message === '' ? {} : { context: line, message };
  } catch (error) {
    return cannotWork(recordFailure(settings, error), settings);
  } finally {
    db.close();
  }
}

/** At startup and after /clear: compares the session's handoff directories with the database. */

import { fileURLToPath } from 'node:url';
import { resolveScope } from '../scope.ts';
import type { Settings } from '../settings.ts';
import { recordFailure, type Unavailable } from '../store/directory.ts';
import { explain } from '../store/explain.ts';
import { openStore } from '../store/store.ts';
import { catchUpSession } from './catch-up.ts';
import type { HookEvent, HookOutput } from './output.ts';

/** The one line for a memory that stays out of work until somebody acts. The rest passes. */
function cannotWork(state: Unavailable, settings: Settings): HookOutput {
  if (!['not-writable', 'no-fts5', 'other-system', 'rebuilding', 'damaged'].includes(state)) return {};
  const cli = fileURLToPath(new URL('cli.js', import.meta.url));
  const line = `seamless: the handoff memory is not working: ${explain(state, settings, cli)}. Handoffs work without it.`;
  return { context: line, message: line };
}

export async function sessionStart(event: HookEvent, settings: Settings, deadline: number): Promise<HookOutput> {
  if (event.source !== 'startup' && event.source !== 'clear') return {};
  const opened = openStore(settings);
  if (opened.state !== 'open') return cannotWork(opened.state, settings);
  const { db } = opened;
  try {
    catchUpSession(db, resolveScope(settings), deadline);
    return {};
  } catch (error) {
    return cannotWork(recordFailure(settings, error), settings);
  } finally {
    db.close();
  }
}

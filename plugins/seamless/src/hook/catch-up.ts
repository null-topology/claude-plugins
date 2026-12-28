/** The catch-up of a session's own handoff directories, at its start and after a shell command. */

import { sessionDirectories, todayGroup, type Scope } from '../scope.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { catchUp, knownDirectories } from '../store/sync.ts';

export const LIMIT_MS = 2000;

/**
 * Compares the directories the session sees with the database, for at most two seconds. Those the
 * database knows come first: they need no walk, and in a large tree the walk may take all the time.
 */
export function catchUpSession(db: DatabaseSync, scope: Scope, deadline: number): { complete: boolean; stored: number } {
  const end = Math.min(deadline, Date.now() + LIMIT_MS);
  const near = new Set([scope.location, ...knownDirectories(db).filter((dir) => todayGroup(scope, dir) !== undefined)]);
  const first = catchUp(db, [...near], end);
  if (!first.complete) return first;
  const walk = sessionDirectories(scope, end);
  const second = catchUp(db, walk.dirs.filter((dir) => !near.has(dir)), end);
  return { complete: walk.complete && second.complete, stored: first.stored + second.stored };
}

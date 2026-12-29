/**
 * Which handoff directories a session sees, and in which group. Everything the memory shows
 * passes through `groupOf`, before any filter, ranking, count or limit.
 */

import { existsSync, lstatSync, readdirSync } from 'node:fs';
import type { Group } from './contract.ts';
import { isWithin, type Settings } from './settings.ts';

export const SUFFIX = '/.seamless/handoffs';
/** Names of directories no walk goes into. */
export const PRUNED: ReadonlySet<string> = new Set(['.git', 'node_modules', 'worktrees', '.worktrees', '.terraform', 'vendor']);
const MAX_DEPTH = 7;

export interface Scope {
  readonly start: string;
  readonly home: string;
  /** SEAMLESS_HANDOFF_DIR, when set. */
  readonly override: string | undefined;
  /** Where the session writes new handoffs. */
  readonly location: string;
  /** SEAMLESS_SEARCH_ROOT, only when it is the override or contains it. */
  readonly root: string | undefined;
  readonly limited: boolean;
}

export function resolveScope(settings: Settings): Scope {
  const { start, home, handoffDir, agentDir, searchRoot, limited } = settings;
  const inStart = start === '/' ? SUFFIX : start + SUFFIX;
  const inAgent = agentDir && (agentDir === '/' ? '/workspace/handoffs' : `${agentDir}/workspace/handoffs`);
  return {
    start,
    home,
    override: handoffDir,
    location: handoffDir ?? inAgent ?? inStart,
    root: handoffDir && searchRoot && isWithin(handoffDir, searchRoot) ? searchRoot : undefined,
    limited,
  };
}

/**
 * The group of cleaned directory `dir` within the scope of the SessionStart hook, or undefined
 * outside it. Accepts exactly what in_handoff_scope in handoff-paths.sh accepts; a test holds the
 * two together.
 */
export function todayGroup(scope: Scope, dir: string): 'own' | 'above' | undefined {
  if (/[\n\r]/.test(dir)) return undefined;
  if (dir === scope.location) return 'own';
  if (scope.override !== undefined || !dir.endsWith(SUFFIX)) return undefined;

  const project = dir.slice(0, -SUFFIX.length);
  const start = scope.start === '/' ? '' : scope.start;
  if (project === start) return 'own';
  if (dir.startsWith(`${start}/`)) {
    const below = dir.slice(start.length + 1).split('/');
    const name = start.slice(start.lastIndexOf('/') + 1);
    return below.length <= MAX_DEPTH && ![name, ...below].some((segment) => PRUNED.has(segment)) ? 'own' : undefined;
  }
  if (scope.limited) return undefined;
  for (let above = start; ; ) {
    above = above.slice(0, above.lastIndexOf('/'));
    if (above === '' || above === scope.home) return undefined;
    if (project === above) return 'above';
  }
}

/** The group in which the session sees cleaned handoff directory `dir`; undefined: not at all. */
export function groupOf(scope: Scope, dir: string): Group | undefined {
  if (/[\n\r]/.test(dir)) return undefined;
  const near = scope.root !== undefined ? (isWithin(dir, scope.root) ? 'own' : undefined) : todayGroup(scope, dir);
  return near ?? (scope.limited ? undefined : 'other');
}

/**
 * The existing handoff directories the SessionStart hook would list: the location, those above,
 * then those below the startup directory, nearest first. As in that hook, a link counts at the
 * startup directory and above, where people set it on purpose, and not below. `complete` is false
 * when `deadline` (milliseconds since the epoch) ended the walk early.
 */
export function sessionDirectories(scope: Scope, deadline: number): { dirs: string[]; complete: boolean } {
  const dirs = new Set<string>();
  const add = (dir: string, isThere: (dir: string) => boolean = existsSync): void => {
    if (isThere(dir) && todayGroup(scope, dir) !== undefined) dirs.add(dir);
  };
  add(scope.location);
  if (scope.override !== undefined) return { dirs: [...dirs], complete: true };
  add(scope.start === '/' ? SUFFIX : scope.start + SUFFIX);

  for (let above = scope.start; above !== '/' && above !== ''; ) {
    above = above.slice(0, above.lastIndexOf('/'));
    if (above === '' || above === scope.home) break;
    add(above + SUFFIX);
  }

  let level = [scope.start === '/' ? '' : scope.start];
  for (let depth = 0; depth < MAX_DEPTH - 1 && level.length > 0; depth++) {
    const deeper: string[] = [];
    for (const parent of level) {
      if (Date.now() > deadline) return { dirs: [...dirs], complete: false };
      let entries;
      try {
        entries = readdirSync(parent || '/', { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || PRUNED.has(entry.name)) continue;
        if (entry.name === '.seamless') add(parent + SUFFIX, isRealDirectory);
        deeper.push(`${parent}/${entry.name}`);
      }
    }
    level = deeper;
  }
  return { dirs: [...dirs], complete: true };
}

/** Whether `dir` is there as a directory and not as a link to one. */
function isRealDirectory(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
}

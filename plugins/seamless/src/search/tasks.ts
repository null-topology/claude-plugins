/** The tasks a session may see. Whatever is shown, ranked or counted starts from `visibleTasks`. */

import { existsSync } from 'node:fs';
import { GROUPS, type Group, type HandoffRow } from '../contract.ts';
import { groupOf, type Scope } from '../scope.ts';
import type { DatabaseSync } from '../store/sqlite.ts';

/**
 * The files of one directory that share a `task` key or are joined by `previous` and `next`.
 */
export interface Task {
  readonly dir: string;
  readonly group: Group;
  /** The newest `task` key, else the newest file's name without its ending. */
  readonly name: string;
  /** Newest first, never empty. */
  readonly files: readonly HandoffRow[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The newer date first, then by path. */
export const byDate = (a: HandoffRow, b: HandoffRow): number => compare(b.date, a.date) || compare(a.path, b.path);

const newestFirst = (a: HandoffRow, b: HandoffRow): number =>
  compare(b.date, a.date) || Number(a.status === 'frozen') - Number(b.status === 'frozen') || byDate(a, b);

/**
 * The visible tasks, nearest group first, the newest first within a group. Files that are gone
 * and further copies of the same content are left out before files are joined.
 */
export function visibleTasks(
  db: DatabaseSync,
  scope: Scope,
  exists: (path: string) => boolean = existsSync,
): Task[] {
  const dirs = (db.prepare('SELECT id, path FROM dir ORDER BY path').all() as unknown as { id: number; path: string }[])
    .map((dir) => ({ ...dir, group: groupOf(scope, dir.path) }));
  const select = db.prepare(
    `SELECT id, path, file, date, status, task, ticket, started, previous, next, standing, title, summary,
       tags, related, content_hash AS contentHash
     FROM handoff WHERE dir = ? ORDER BY file`,
  );

  const contents = new Set<string>();
  const tasks: Task[] = [];
  for (const group of GROUPS) {
    const found: Task[] = [];
    for (const dir of dirs) {
      if (dir.group !== group) continue;
      const files: HandoffRow[] = [];
      for (const row of select.all(dir.id) as unknown as Stored[]) {
        if (contents.has(row.contentHash) || !exists(row.path)) continue;
        contents.add(row.contentHash);
        files.push({
          ...row,
          dir: dir.path,
          standing: row.standing === 1,
          tags: JSON.parse(row.tags) as string[],
          related: JSON.parse(row.related) as string[],
        });
      }
      for (const joined of join(files)) {
        const newest = joined[0]!;
        const name = joined.find((file) => file.task !== '')?.task ?? newest.file.replace(/\.md$/, '');
        found.push({ dir: dir.path, group, name, files: joined });
      }
    }
    tasks.push(...found.sort((a, b) => newestFirst(a.files[0]!, b.files[0]!)));
  }
  return tasks;
}

type Stored = Omit<HandoffRow, 'dir' | 'standing' | 'tags' | 'related'> & {
  readonly standing: number;
  readonly tags: string;
  readonly related: string;
};

/** Splits the files of one directory into tasks, each newest first. */
function join(files: readonly HandoffRow[]): HandoffRow[][] {
  // A tree per task over file names and keys. A name nobody has as a file still joins those that
  // name it: the day between them was deleted.
  const parents = new Map<string, string>();
  const rootOf = (node: string): string => {
    let root = node;
    for (let parent = parents.get(root); parent !== undefined; parent = parents.get(root)) root = parent;
    // Shortens the way for the next search, which keeps long chains cheap.
    while (node !== root) {
      const parent = parents.get(node)!;
      parents.set(node, root);
      node = parent;
    }
    return root;
  };
  const unite = (a: string, b: string): void => {
    const from = rootOf(a);
    const to = rootOf(b);
    if (from !== to) parents.set(from, to);
  };

  // A file name has no slash, so "key/" cannot be one.
  for (const { file, task, previous, next } of files) {
    if (task !== '') unite(file, `key/${task}`);
    if (isFileName(previous)) unite(file, previous);
    if (isFileName(next)) unite(file, next);
  }

  const tasks = new Map<string, HandoffRow[]>();
  for (const file of [...files].sort(newestFirst)) {
    const root = rootOf(file.file);
    const task = tasks.get(root);
    if (task) task.push(file);
    else tasks.set(root, [file]);
  }
  return [...tasks.values()];
}

/** `previous` and `next` name files of the same directory; a path in them joins nothing. */
const isFileName = (name: string): boolean => name.endsWith('.md') && !name.includes('/');

/** Whether nobody has closed the task or gone on with it elsewhere. */
export function isUnfinished(task: Task): boolean {
  const newest = task.files[0]!;
  if (newest.standing) return false;
  if (newest.status !== 'frozen') return newest.status === 'active';
  // The file may be there without being in `files`: not stored yet, or a copy of one that is shown.
  const continued = isFileName(newest.next)
    && (task.files.some((file) => file.file === newest.next) || existsSync(`${newest.dir}/${newest.next}`));
  return !continued;
}

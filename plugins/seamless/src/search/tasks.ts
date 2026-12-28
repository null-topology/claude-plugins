/**
 * The tasks a session may see. Whatever is shown, ranked or counted starts from `visibleTasks`, and
 * whatever is said of one given file from `taskAt`.
 */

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
 * The visible tasks, nearest group first, the newest first within a group. Files that are gone and
 * tasks that are copies of a part or the whole of another one are left out.
 */
export function visibleTasks(
  db: DatabaseSync,
  scope: Scope,
  exists: (path: string) => boolean = existsSync,
): Task[] {
  const dirs = db.prepare('SELECT id, path FROM dir ORDER BY path').all() as unknown as Directory[];
  const tasks = GROUPS.flatMap((group) =>
    dirs.filter(({ path }) => groupOf(scope, path) === group).flatMap((dir) => tasksIn(db, dir, group, exists)));
  const kept = withoutCopies(tasks);
  return GROUPS.flatMap((group) =>
    kept.filter((task) => task.group === group).sort((a, b) => newestFirst(a.files[0]!, b.files[0]!)));
}

/**
 * The whole task of the file at `path`, also when `visibleTasks` leaves it out as a copy. Undefined
 * when the file is not stored, not visible or gone.
 */
export function taskAt(
  db: DatabaseSync,
  scope: Scope,
  path: string,
  exists: (path: string) => boolean = existsSync,
): Task | undefined {
  const dir = db.prepare('SELECT id, path FROM dir WHERE id = (SELECT dir FROM handoff WHERE path = ?)').get(path) as
    unknown as Directory | undefined;
  const group = dir && groupOf(scope, dir.path);
  if (!group) return undefined;
  return tasksIn(db, dir, group, exists).find((task) => task.files.some((file) => file.path === path));
}

interface Directory {
  readonly id: number;
  readonly path: string;
}

function tasksIn(db: DatabaseSync, dir: Directory, group: Group, exists: (path: string) => boolean): Task[] {
  const rows = db.prepare(
    `SELECT id, path, file, date, status, task, ticket, started, previous, next, standing, title, summary,
       tags, related, content_hash AS contentHash
     FROM handoff WHERE dir = ? ORDER BY file`,
  ).all(dir.id) as unknown as Stored[];
  const files = rows.filter((row) => exists(row.path)).map((row): HandoffRow => ({
    ...row,
    dir: dir.path,
    standing: row.standing === 1,
    tags: JSON.parse(row.tags) as string[],
    related: JSON.parse(row.related) as string[],
  }));
  return join(files).map((joined) => {
    const name = joined.find((file) => file.task !== '')?.task ?? joined[0]!.file.replace(/\.md$/, '');
    return { dir: dir.path, group, name, files: joined };
  });
}

/**
 * `tasks`, which come nearest group first and by directory, without those whose contents are all in
 * one other task of a nearer or the same group. Of equal ones the first stays.
 */
function withoutCopies(tasks: readonly Task[]): Task[] {
  const contents = tasks.map((task) => new Set(task.files.map((file) => file.contentHash)));
  const having = new Map<string, number[]>();
  contents.forEach((hashes, i) => {
    for (const hash of hashes) {
      const others = having.get(hash);
      if (others) others.push(i);
      else having.set(hash, [i]);
    }
  });
  return tasks.filter((task, i) => {
    const own = contents[i]!;
    return !having.get(task.files[0]!.contentHash)!.some((j) =>
      (j < i || (j > i && tasks[j]!.group === task.group && contents[j]!.size > own.size))
      && [...own].every((hash) => contents[j]!.has(hash)));
  });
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
  // The file may be there without being in `files`, when it is not stored yet.
  const continued = isFileName(newest.next)
    && (task.files.some((file) => file.file === newest.next) || existsSync(`${newest.dir}/${newest.next}`));
  return !continued;
}

/** Whether the task comes from a time before handoffs had a status, so that nobody can say if it is open. */
export const hasNoStatus = ({ files: [newest] }: Task): boolean => newest!.status === '' && !newest!.standing;

/** Whole days from the date of the newest file to `today`; undefined without a date. */
export function daysUntouched(task: Task, today = new Date()): number | undefined {
  const { date } = task.files[0]!;
  const touched = /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(date) : NaN;
  if (Number.isNaN(touched)) return undefined;
  // Both ends at midnight UTC, since a day of local time can have 23 hours.
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.max(0, (now - touched) / 86_400_000);
}

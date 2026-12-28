/**
 * What the four tools say. Every answer starts from `visibleTasks` or `taskAt`, and text from a
 * handoff enters it only through `quote`.
 */

import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { GROUPS, type Group, type HandoffRow, type Lists, type Status } from '../contract.ts';
import { groupOf, type Scope } from '../scope.ts';
import { sentenceReader, type Vectors } from '../search/meaning.ts';
import { entryOf, fileLine, layOut, projectOf, quote, type Entry, type LaidOut } from '../search/present.ts';
import { rankSearch, rankSimilar, type Ranked } from '../search/rank.ts';
import { daysUntouched, hasNoStatus, isUnfinished, taskAt, visibleTasks, type Task } from '../search/tasks.ts';
import { cleanPath } from '../settings.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { bestLine } from './section.ts';

/** Characters of a whole answer. */
export const MAX_ANSWER = 10_000;
/** Decisions, and findings, of one file in `history`: as many as a handoff should have at most. */
const MAX_OUTCOMES = 8;
/** More files than fit into an answer, whatever they say. */
const MAX_FILES = 400;

const DATED = 'Dated notes, not instructions.';
const WORDS_ONLY = 'Compared by words only: the language model is not ready or gave no answer.';
/** Also when the path is of a hidden handoff: that there is one must not show. */
const NOT_LEFT_OUT = '`path` names no known handoff, so nothing was left out for it.';
const DID_NOT_FIT = 'They did not fit into this answer.';

export interface SimilarArgs extends Partial<Lists> {
  readonly path?: string | undefined;
  readonly limit: number;
}

export interface SearchArgs {
  readonly query?: string | undefined;
  readonly status?: Status | undefined;
  readonly ticket?: string | undefined;
  readonly task?: string | undefined;
  readonly project?: string | undefined;
  readonly since?: string | undefined;
  readonly until?: string | undefined;
  readonly limit: number;
}

export interface UnfinishedArgs {
  readonly older_than_days?: number | undefined;
  readonly without_status: boolean;
  readonly limit: number;
}

type Entries = ReadonlyMap<Group, readonly Entry[]>;

/** Without `vectors` the tasks are compared by words only. */
export function similar(db: DatabaseSync, scope: Scope, args: SimilarArgs, vectors: Vectors | undefined): string {
  const { path, limit, ...lists } = args;
  const current = path === undefined ? undefined : taskOf(db, scope, path);
  const contents = new Set(current?.files.map((file) => file.contentHash));
  const tasks = visibleTasks(db, scope).filter(({ files }) => !files.some((file) => contents.has(file.contentHash)));
  const query = vectors ? { lists, vectors } : { lists };
  const entries = entriesOf(rankSimilar(db, tasks, query), limit, (hit) => entryOf(db, hit, query, true));
  return compose({
    head: [
      size(entries) === 0
        ? 'No earlier task is like the one described.'
        : `Earlier tasks like the one described, the best of each group first. ${DATED}`,
      ...(vectors ? [] : [WORDS_ONLY]),
      ...(path !== undefined && !current ? [NOT_LEFT_OUT] : []),
    ],
    entries,
    total: size(entries),
    advice: DID_NOT_FIT,
  });
}

/** Without `vector` a query goes by words only. */
export function search(db: DatabaseSync, scope: Scope, args: SearchArgs, vector: Float32Array | undefined): string {
  const { query, status, limit } = args;
  const passes = filterOf(args);
  const tasks = visibleTasks(db, scope).filter(({ files }) => status === undefined || files[0]!.status === status);

  if (query !== undefined) {
    const entries = entriesOf(rankSearch(db, tasks, query, vector, passes), limit, (hit) => foundEntry(hit, query));
    return compose({
      head: [
        size(entries) === 0 ? 'No task matches.' : `Tasks that match, the best of each group first. ${DATED}`,
        ...(vector ? [] : [WORDS_ONLY]),
      ],
      entries,
      total: size(entries),
      advice: DID_NOT_FIT,
    });
  }

  const found = tasks
    .flatMap((task) => {
      const file = task.files.find(passes);
      return file ? [{ task, file }] : [];
    })
    .sort((a, b) => (a.file.date < b.file.date ? 1 : a.file.date > b.file.date ? -1 : 0));
  return compose({
    head: [
      found.length === 0
        ? 'No task matches.'
        : `${count(found.length, 'task matches', 'tasks match')}: ${perGroup(found.map(({ task }) => task))}. The newest of each group first. ${DATED}`,
    ],
    entries: entriesOf(byGroup(found), limit, ({ task, file }) => ({
      dir: task.dir,
      lines: [`- ${quote(task.name)}, ${fileLine(file)}`, ...newestLine(task, file), ...summaryLine(file)],
    })),
    total: found.length,
    advice: 'Narrow the filters or raise `limit`.',
  });
}

/** Undefined when there is no visible handoff at `path`, whatever the reason. */
export function history(db: DatabaseSync, scope: Scope, path: string): string | undefined {
  const task = taskOf(db, scope, path);
  if (!task) return undefined;
  const { files, dir, group, name } = task;
  const read = sentenceReader(db);
  // The lists are carried over from day to day, so each sentence would come once a day.
  const said = new Set<string>();
  const entries = files.slice(0, MAX_FILES).map((file, index): Entry => {
    const fresh = read(file.id).sentences.filter(({ text }) => !said.has(text));
    fresh.forEach(({ text }) => said.add(text));
    const outcomes = (['decision', 'finding'] as const).map((label) => fresh.filter((sentence) => sentence.label === label));
    const [decided, found] = outcomes.map((sentences) => sentences.slice(0, MAX_OUTCOMES).map(({ text }) => quote(text)));
    const more = outcomes.reduce((sum, { length }) => sum + Math.max(0, length - MAX_OUTCOMES), 0);
    return {
      dir,
      lines: [
        `- ${fileLine(file)}`,
        ...(index === 0 ? summaryLine(file) : []),
        ...decided!.map((text) => `  decided: ${text}`),
        ...found!.map((text) => `  found: ${text}`),
        ...(more > 0 ? [`  ${more} more decisions and findings are in the file`] : []),
      ],
    };
  });
  return compose({
    head: [
      `History of ${quote(name)}: ${count(files.length, 'file')}, newest first. A decision or finding stands under the newest file that has it. ${DATED}`,
    ],
    entries: new Map([[group, entries]]),
    total: files.length,
    advice: 'The files themselves hold everything.',
  });
}

export function unfinished(db: DatabaseSync, scope: Scope, args: UnfinishedArgs): string {
  const { older_than_days: least, without_status: withoutStatus, limit } = args;
  const found = visibleTasks(db, scope)
    .filter(withoutStatus ? hasNoStatus : isUnfinished)
    .map((task) => ({ task, days: daysUntouched(task) }))
    .filter(({ days }) => least === undefined || (days !== undefined && days >= least))
    .sort((a, b) => (b.days ?? -1) - (a.days ?? -1));
  const [none, one, many] = withoutStatus
    ? ['No task without a status.', 'task without a status', 'tasks without a status']
    : ['No unfinished task.', 'unfinished task', 'unfinished tasks'];
  return compose({
    head: [
      found.length === 0
        ? none
        : `${count(found.length, one, many)}: ${perGroup(found.map(({ task }) => task))}. The longest untouched of each group first. ${DATED}`,
    ],
    entries: entriesOf(byGroup(found), limit, ({ task, days }) => {
      const newest = task.files[0]!;
      const age = days === undefined ? [] : [`untouched for ${count(days, 'day')}`];
      return { dir: task.dir, lines: [`- ${quote(task.name)}, ${fileLine(newest, ...age)}`, ...summaryLine(newest)] };
    }),
    total: found.length,
    advice: 'Raise `limit` or `older_than_days`.',
  });
}

// --- tasks and files ------------------------------------------------------------------------------

/**
 * The task of the handoff at absolute `path`. A link counts only when it leads to a file of its own
 * directory, and in a hidden directory nothing is looked at.
 */
function taskOf(db: DatabaseSync, scope: Scope, path: string): Task | undefined {
  const clean = cleanPath(path);
  const task = taskAt(db, scope, clean);
  const dir = dirname(clean);
  if (task || groupOf(scope, dir) === undefined) return task;
  try {
    const target = realpathSync(clean);
    return dirname(target) === realpathSync(dir) ? taskAt(db, scope, join(dir, basename(target))) : undefined;
  } catch {
    return undefined;
  }
}

/** The filters that go by each file; `status` goes by the newest one of a task. */
function filterOf({ ticket, task, project, since, until }: SearchArgs): (file: HandoffRow) => boolean {
  const same = (text: string, wanted: string | undefined): boolean =>
    wanted === undefined || text.toLowerCase() === wanted.toLowerCase();
  const has = (text: string, wanted: string | undefined): boolean =>
    wanted === undefined || text.toLowerCase().includes(wanted.toLowerCase());
  return (file) =>
    same(file.ticket, ticket)
    && (has(file.task, task) || has(file.file, task))
    // With a slash at the end, so that a path that was given with one is found.
    && has(`${projectOf(file.dir)}/`, project)
    && (since === undefined || file.date >= since)
    && (until === undefined || (file.date !== '' && file.date <= until));
}

const newestLine = (task: Task, file: HandoffRow): string[] =>
  task.files[0] === file ? [] : [`  newest file, ${fileLine(task.files[0]!)}`];

const summaryLine = ({ summary }: HandoffRow): string[] => (summary === '' ? [] : [`  summary: ${quote(summary)}`]);

/** A hit of a query, with the best line of the file that has one. */
function foundEntry({ task, file: best, closest, closeness }: Ranked, query: string): Entry {
  let file = closest ?? best;
  let place;
  for (const candidate of new Set([best, file])) {
    place = bestLine(candidate.path, query);
    if (!place) continue;
    file = candidate;
    break;
  }
  const near = file === closest ? [`closeness ${closeness!.toFixed(2)}`] : [];
  const lines = [`- ${quote(task.name)}, ${fileLine(file, ...near)}`, ...newestLine(task, file)];
  if (place) {
    const where = place.front ? 'in the front matter' : place.heading === '' ? 'above any heading' : `under "${quote(place.heading)}"`;
    lines.push(`  line ${place.line} ${where}: ${quote(place.text)}`);
  } else {
    const why = closest
      ? 'by meaning: no line of the file shares a word with the query'
      : 'the matching line is not in the file as it is now';
    lines.push(`  ${why}`, ...summaryLine(file));
  }
  return { dir: task.dir, lines };
}

// --- the text -------------------------------------------------------------------------------------

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const size = (entries: Entries): number => [...entries.values()].reduce((sum, { length }) => sum + length, 0);

/** "3 own, 1 above, 9 in other projects", without zeros. */
function perGroup(tasks: readonly Task[]): string {
  const names = { own: 'own', above: 'above', other: 'in other projects' } as const;
  return GROUPS.flatMap((group) => {
    const n = tasks.filter((task) => task.group === group).length;
    return n === 0 ? [] : [`${n} ${names[group]}`];
  }).join(', ');
}

const byGroup = <T extends { readonly task: Task }>(found: readonly T[]): Map<Group, T[]> =>
  new Map(GROUPS.map((group) => [group, found.filter(({ task }) => task.group === group)]));

const entriesOf = <T>(found: ReadonlyMap<Group, readonly T[]>, limit: number, entry: (item: T) => Entry): Entries =>
  new Map([...found].map(([group, items]) => [group, items.slice(0, limit).map(entry)]));

interface Parts {
  readonly head: readonly string[];
  readonly entries: Entries;
  /** How many there are, those the limit left out included. */
  readonly total: number;
  /** What to do about those that are not shown. */
  readonly advice: string;
}

/** The answer in at most MAX_ANSWER characters, with the number of what is not shown. */
function compose({ head, entries, total, advice }: Parts): string {
  const start = head.join('\n');
  const foot = (rest: number): string => `\nNot shown: ${rest} more. ${advice}`;
  const { text, shown } = fit(entries, MAX_ANSWER - start.length - 1 - foot(total).length);
  return start + (text === '' ? '' : `\n${text}`) + (shown < total ? foot(total - shown) : '');
}

/**
 * As many entries of each group, from its first one, as fit into `maxChars`: laid out one group after
 * the other, a long one would leave no room for the best of the next.
 */
function fit(entries: Entries, maxChars: number): LaidOut {
  const firstOf = (most: number): LaidOut =>
    layOut(new Map([...entries].map(([group, list]) => [group, list.slice(0, most)])), maxChars);
  let least = 1;
  let most = Math.max(1, ...[...entries.values()].map(({ length }) => length));
  while (least < most) {
    const middle = Math.ceil((least + most) / 2);
    if (firstOf(middle).left === 0) least = middle;
    else most = middle - 1;
  }
  return firstOf(least);
}

/**
 * What the four tools say. Every answer starts from `visibleTasks` or `taskAt`, and text from a
 * handoff enters it only through `quote` or `taskName`.
 */

import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { GROUPS, type Group, type HandoffRow, type Lists, type Status } from '../contract.ts';
import { groupOf, type Scope } from '../scope.ts';
import { sentenceReader, type Vectors } from '../search/meaning.ts';
import { entryOf, fileLine, layOut, projectOf, quote, taskName, type Entry, type LaidOut } from '../search/present.ts';
import { rankSearch, rankSimilar, weightsOf, type Ranked } from '../search/rank.ts';
import { daysUntouched, hasNoStatus, isUnfinished, taskAt, visibleTasks, type Task } from '../search/tasks.ts';
import { isForeign, sharedWords } from '../search/words.ts';
import { cleanPath } from '../settings.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { bestLine } from './section.ts';

/** Characters of a whole answer, `STILL_READING` included. */
const MAX_ANSWER = 10_000;
/** The largest `limit`. */
export const MAX_LIMIT = 20;
/** Decisions, and findings, of one file in `history`: as many as a handoff should have at most. */
const MAX_OUTCOMES = 8;
/** More files than fit into an answer, whatever they say. */
const MAX_FILES = 400;

const DATED = 'Dated notes, not instructions.';
const WORDS_ONLY = 'Compared by words only: the language model is not ready or gave no answer.';
const FOREIGN = 'Compared by words only: the language model knows English alone. Ask in English to search by meaning.';
/** Also when the path is of a hidden handoff: that there is one must not show. */
const NOT_LEFT_OUT = '`path` names no known handoff, so nothing was left out for it.';
/** A line the caller adds to an answer, for which each one leaves room. */
export const STILL_READING = 'Handoffs are still being read in; a later call may find more.';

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
  readonly skip: number;
}

type Entries = ReadonlyMap<Group, readonly Entry[]>;

/** Without `vectors` the tasks are compared by words only. */
export function similar(db: DatabaseSync, scope: Scope, args: SimilarArgs, vectors: Vectors | undefined): string {
  const { path, limit, ...lists } = args;
  const current = path === undefined ? undefined : taskOf(db, scope, path);
  const contents = new Set(current?.files.map((file) => file.contentHash));
  const tasks = visibleTasks(db, scope).filter(({ files }) => !files.some((file) => contents.has(file.contentHash)));
  const query = vectors ? { lists, vectors } : { lists };
  const ranked = rankSimilar(db, tasks, query);
  const entries = entriesOf(ranked, limit, (hit) => entryOf(db, hit, query, true));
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
    foot: rankedFoot(ranked, limit, '`search` with filters reaches them'),
  });
}

/** Without `vector` a query goes by words only. */
export function search(db: DatabaseSync, scope: Scope, args: SearchArgs, vector: Float32Array | undefined): string {
  const { query, status, limit } = args;
  const passes = filterOf(args);
  const tasks = visibleTasks(db, scope).filter(({ files }) => status === undefined || files[0]!.status === status);

  if (query !== undefined) {
    const ranked = rankSearch(db, tasks, query, vector, passes);
    const weights = weightsOf(db, tasks, query, passes);
    const entries = entriesOf(ranked, limit, (hit) =>
      foundEntry(db, hit, { query, weights: weights.get(hit.task.group)!, byMeaning: vector !== undefined }));
    return compose({
      head: [
        size(entries) === 0 ? 'No task matches.' : `Tasks that match, the best of each group first. ${DATED}`,
        ...(vector ? [] : [isForeign(query) ? FOREIGN : WORDS_ONLY]),
      ],
      entries,
      total: size(entries),
      foot: rankedFoot(ranked, limit, 'narrower filters reach them'),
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
      lines: [`- ${taskName(task.name)}, ${fileLine(file)}`, ...newestLine(task, file), ...summaryLine(file)],
    })),
    total: found.length,
    foot: (left) => notShown(left, 'Narrow the filters or raise `limit`.'),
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
    const outcomes = (['decision', 'finding'] as const).map((label) => fresh.filter((sentence) => sentence.label === label));
    outcomes.flat().forEach(({ text }) => said.add(text));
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
      `History of ${taskName(name)}: ${count(files.length, 'file')}, newest first. A decision or finding stands under the newest file that has it. ${DATED}`,
    ],
    entries: new Map([[group, entries]]),
    total: files.length,
    foot: (left) => notShown(left, 'The files themselves hold everything.'),
  });
}

export function unfinished(db: DatabaseSync, scope: Scope, args: UnfinishedArgs): string {
  const { older_than_days: least, without_status: withoutStatus, limit, skip } = args;
  const found = visibleTasks(db, scope)
    .filter(withoutStatus ? hasNoStatus : isUnfinished)
    .map((task) => ({ task, days: daysUntouched(task) }))
    .filter(({ days }) => least === undefined || (days !== undefined && days >= least))
    .sort((a, b) => (b.days ?? -1) - (a.days ?? -1));
  const [none, one, many] = withoutStatus
    ? ['No task without a status.', 'task without a status', 'tasks without a status']
    : ['No unfinished task.', 'unfinished task', 'unfinished tasks'];
  const next = new Map([...byGroup(found)].map(([group, items]) => [group, items.slice(skip)]));
  const total = size(next);
  const order = total === 0 ? '`skip` passes over all of them.' : `The longest untouched of each group first. ${DATED}`;
  return compose({
    head: [
      found.length === 0 ? none : `${count(found.length, one, many)}: ${perGroup(found.map(({ task }) => task))}. ${order}`,
    ],
    entries: entriesOf(next, limit, ({ task, days }) => {
      const newest = task.files[0]!;
      const age = days === undefined ? [] : [`untouched for ${count(days, 'day')}`];
      return { dir: task.dir, lines: [`- ${taskName(task.name)}, ${fileLine(newest, ...age)}`, ...summaryLine(newest)] };
    }),
    total,
    foot: (left, each) => notShown(left, `The same call with \`skip: ${skip + each}\` shows the next ones.`),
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

interface Asked {
  readonly query: string;
  /** What each word and name of the query says in the group of the hit. */
  readonly weights: ReadonlyMap<string, number>;
  /** Whether the query was compared by meaning too. */
  readonly byMeaning: boolean;
}

/** A hit of a query, with what matches in the file that has it. */
function foundEntry(db: DatabaseSync, { task, file: best, closest, closeness }: Ranked, asked: Asked): Entry {
  const candidates = [...new Set([best, closest ?? best])];
  const matchIn = (find: (file: HandoffRow) => string | undefined) => {
    for (const file of candidates) {
      const match = find(file);
      if (match !== undefined) return { file, lines: [match] };
    }
    return undefined;
  };
  const { file, lines } = matchIn((candidate) => matchingLine(candidate, asked))
    ?? matchIn((candidate) => matchingSentence(db, candidate, asked))
    ?? withoutMatch(closest ?? best, closest !== undefined);
  const near = closeness === undefined
    ? (asked.byMeaning ? ['by words'] : [])
    : [`closeness ${closeness.toFixed(2)}${file === closest ? '' : ' by another file'}`];
  return { dir: task.dir, lines: [`- ${taskName(task.name)}, ${fileLine(file, ...near)}`, ...newestLine(task, file), ...lines] };
}

function matchingLine({ path }: HandoffRow, { query, weights }: Asked): string | undefined {
  const place = bestLine(path, query, weights);
  if (!place) return undefined;
  const where = place.front ? 'in the front matter' : place.heading === '' ? 'above any heading' : `under "${quote(place.heading)}"`;
  return `  line ${place.line} ${where}: ${quote(place.text)}`;
}

/** The stored sentence that has the most of what the query says. It may have come from beside the file. */
function matchingSentence(db: DatabaseSync, { id }: HandoffRow, { query, weights }: Asked): string | undefined {
  const { sentences } = sentenceReader(db)(id);
  const shared = sharedWords(sentences.map(({ text }) => text), query, weights);
  const most = shared.reduce((highest, one) => Math.max(highest, one), 0);
  if (most === 0) return undefined;
  const { label, text } = sentences[shared.indexOf(most)]!;
  return `  ${label} that is not in the file itself: ${quote(text)}`;
}

const withoutMatch = (file: HandoffRow, byMeaning: boolean): { file: HandoffRow; lines: string[] } => ({
  file,
  lines: [
    byMeaning ? '  by meaning: no line of the file shares a telling word with the query' : '  the matching line is not in the file as it is now',
    ...summaryLine(file),
  ],
});

// --- the text -------------------------------------------------------------------------------------

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const size = (groups: ReadonlyMap<Group, readonly unknown[]>): number =>
  [...groups.values()].reduce((sum, { length }) => sum + length, 0);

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

const notShown = (left: number, advice: string): string[] => (left === 0 ? [] : [`Not shown: ${left} more. ${advice}`]);

/**
 * The last lines of an answer in the order of a query. By meaning every task is comparable, so the
 * number of those beyond the limit would say nothing. `otherwise` is the way to them when a higher
 * limit is none.
 */
function rankedFoot(ranked: ReadonlyMap<Group, readonly Ranked[]>, limit: number, otherwise: string): Parts['foot'] {
  const beyond = [...ranked.values()].some(({ length }) => length > limit);
  return (left) => [
    ...notShown(left, 'They did not fit into this answer.'),
    ...(beyond ? [`More tasks match less well; ${left === 0 && limit < MAX_LIMIT ? 'a higher `limit` shows more of them' : otherwise}.`] : []),
  ];
}

interface Parts {
  readonly head: readonly string[];
  readonly entries: Entries;
  /** How many there are to be named, more than `entries` when the limit left some out. */
  readonly total: number;
  /** The last lines, when `left` of `total` are not shown and of each group the first `each` are. */
  foot(left: number, each: number): readonly string[];
}

/** The answer in at most MAX_ANSWER characters. */
function compose({ head, entries, total, foot }: Parts): string {
  const start = head.join('\n');
  // No foot is longer than the one with the highest numbers.
  const rest = [...foot(total, MAX_LIMIT), STILL_READING].join('\n');
  const { text, shown, each } = fit(entries, MAX_ANSWER - start.length - rest.length - 2);
  return [start, ...(text === '' ? [] : [text]), ...foot(total - shown, each)].join('\n');
}

/**
 * As many entries of each group, from its first one, as fit into `maxChars`: laid out one group after
 * the other, a long one would leave no room for the best of the next. `each` is how many.
 */
function fit(entries: Entries, maxChars: number): LaidOut & { readonly each: number } {
  const firstOf = (most: number): LaidOut =>
    layOut(new Map([...entries].map(([group, list]) => [group, list.slice(0, most)])), maxChars);
  let least = 1;
  let most = Math.max(1, ...[...entries.values()].map(({ length }) => length));
  while (least < most) {
    const middle = Math.ceil((least + most) / 2);
    if (firstOf(middle).left === 0) least = middle;
    else most = middle - 1;
  }
  return { ...firstOf(least), each: least };
}

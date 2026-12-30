/** Ranks visible tasks by words and by meaning, every group by itself. */

import { GROUPS, SEARCH_CLOSENESS, type Group, type HandoffRow } from '../contract.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { cosine, queryVectors, sentenceReader, type Query } from './meaning.ts';
import { byDate, type Task } from './tasks.ts';
import { coverageOf, namesOf, readWords, scoreWords, weighTerms, type Words } from './words.ts';

export type { Query, Vectors } from './meaning.ts';

export interface Ranked {
  readonly task: Task;
  /** The task's best file, by which it is ranked. */
  readonly file: HandoffRow;
  /** Of the task's closest file, from -1 to 1; undefined when nothing could be compared. */
  readonly closeness: number | undefined;
  /** The file `closeness` is of: `file` itself or, when that is less close, another one. */
  readonly closest: HandoffRow | undefined;
}

const HAS_WORD = /[\p{L}\p{N}]/u;

/** Dampens the lead of the first ranks. */
const RANK_OFFSET = 10;

/** How far behind the closest file of its group a file may be to answer a query. */
const CLOSENESS_SPAN = 0.05;
/** The part of what the words of a query say with which a file answers it, however close it is. */
const FULL_COVERAGE = 0.9;
/** For a file without closeness: the part of the best coverage in its group that it must have. */
const COVERAGE_SPAN = 0.6;
/**
 * And, when the model was asked, the least coverage: a query about something else seldom gets there.
 * Without the model a query may be in another script and share no more than a name with its answer.
 */
const LEAST_COVERAGE = 0.25;

/**
 * Tasks like the one `query` describes, the best first. A task that shares no word with it and has
 * no vectors to compare is left out, and so is a group without a hit.
 */
export function rankSimilar(db: DatabaseSync, tasks: readonly Task[], query: Query): Map<Group, Ranked[]> {
  const { subject = [], need = [], work = [], setting = [] } = query.lists;
  const text = [...subject, ...need, ...work, ...setting].join('\n');
  // A vector of nothing is still close to something.
  return HAS_WORD.test(text) ? rank(db, tasks, readWords(db, 'brief', text), queryVectors(query)) : new Map();
}

/**
 * Tasks that match a free query, over the whole text of the files for which `passes` holds. Files
 * that hardly match are left out: something is always the nearest. A single word or name is looked
 * up, and its meaning counts only when no file has it.
 */
export function rankSearch(
  db: DatabaseSync,
  tasks: readonly Task[],
  query: string,
  vector: Float32Array | undefined,
  passes: (file: HandoffRow) => boolean = () => true,
): Map<Group, Ranked[]> {
  if (!HAS_WORD.test(query)) return new Map();
  const single = !/\s/.test(query.trim());
  const words = readWords(db, 'page', query, namesOf(query));
  const has = ({ id }: HandoffRow): boolean => words.counts.length > 0 && words.counts.every((count) => count.has(id));
  const lookedUp = single && tasks.some(({ files }) => files.some((file) => passes(file) && has(file)));
  return rank(db, tasks, words, vector && !lookedUp ? [vector] : [], passes, (files, closeness) => {
    if (lookedUp) return files.filter(has);
    const coverage = coverageOf(words, files.map(({ id }) => id));
    const most = (scores: Scores): number => Math.max(0, ...scores.values());
    // Decided for each file: one with a closeness must not raise what those without one need.
    const spoken = Math.max(vector ? LEAST_COVERAGE : 0, COVERAGE_SPAN * most(coverage));
    const near = Math.max(SEARCH_CLOSENESS, most(closeness) - CLOSENESS_SPAN);
    return files.filter(({ id }) => {
      const close = closeness.get(id);
      if (close !== undefined && close >= near) return true;
      // Sums of weights are off by a rounding error.
      return coverage.get(id)! >= Math.max(Number.MIN_VALUE, (close === undefined ? spoken : FULL_COVERAGE) - 1e-9);
    });
  });
}

/**
 * What each word and name of `query` says in a group, by how few of the files that `rankSearch`
 * compares there have it.
 */
export function weightsOf(
  db: DatabaseSync,
  tasks: readonly Task[],
  query: string,
  passes: (file: HandoffRow) => boolean = () => true,
): Map<Group, ReadonlyMap<string, number>> {
  const words = readWords(db, 'page', query, namesOf(query));
  return new Map(GROUPS.map((group) => {
    const files = tasks.filter((task) => task.group === group).flatMap((task) => task.files.filter(passes));
    const weights = weighTerms(words, files.map(({ id }) => id));
    return [group, new Map(words.terms.map((term, i) => [term, weights[i]!]))];
  }));
}

/** `keep` says which files of a group are ranked. */
function rank(
  db: DatabaseSync,
  tasks: readonly Task[],
  words: Words,
  vectors: readonly Float32Array[],
  passes: (file: HandoffRow) => boolean = () => true,
  keep: (files: readonly HandoffRow[], closeness: Scores) => readonly HandoffRow[] = (files) => files,
): Map<Group, Ranked[]> {
  const ranked = new Map<Group, Ranked[]>();
  for (const group of GROUPS) {
    const taskOf = new Map<HandoffRow, Task>();
    for (const task of tasks) {
      if (task.group !== group) continue;
      for (const file of task.files) if (passes(file)) taskOf.set(file, task);
    }
    // Sorting is stable, so this order also settles every tie below.
    const all = [...taskOf.keys()].sort(byDate);
    const ids = all.map((file) => file.id);
    const scores = scoreWords(words, ids);
    const closeness = closenessOf(db, ids, vectors);
    const files = keep(all, closeness);

    const byWords = ranksOf(files, scores);
    const byMeaning = ranksOf(files.filter((file) => closeness.has(file.id)), closeness);
    const joined = new Map(files.map(({ id }) => {
      const rankByWords = byWords.get(id)!;
      return [id, 1 / (RANK_OFFSET + rankByWords) + 1 / (RANK_OFFSET + (byMeaning.get(id) ?? rankByWords))];
    }));

    const best = new Map<Task, Ranked>();
    for (const file of sorted(files, joined)) {
      const close = closeness.get(file.id);
      if (close === undefined && !scores.has(file.id)) continue;
      const task = taskOf.get(file)!;
      const hit = best.get(task);
      if (hit && (close === undefined || close <= (hit.closeness ?? -Infinity))) continue;
      best.set(task, { task, file: hit?.file ?? file, closeness: close, closest: close === undefined ? undefined : file });
    }
    if (best.size > 0) ranked.set(group, [...best.values()]);
  }
  return ranked;
}

type Scores = ReadonlyMap<number, number>;

/** Highest score first, files without one last. */
const sorted = (files: readonly HandoffRow[], scores: Scores): HandoffRow[] =>
  [...files].sort((a, b) => (scores.get(b.id) ?? -Infinity) - (scores.get(a.id) ?? -Infinity) || 0);

const ranksOf = (files: readonly HandoffRow[], scores: Scores): Map<number, number> =>
  new Map(sorted(files, scores).map((file, rank) => [file.id, rank]));

/**
 * For each file whose sentences all have a vector: the mean, over the sentences of the query, of
 * the best cosine with any sentence of the file.
 */
function closenessOf(db: DatabaseSync, ids: readonly number[], vectors: readonly Float32Array[]): Map<number, number> {
  const closeness = new Map<number, number>();
  if (vectors.length === 0) return closeness;
  const read = sentenceReader(db);
  for (const id of ids) {
    const stored = read(id).vectors;
    if (stored.length === 0) continue;
    const best = new Array<number>(vectors.length).fill(-1);
    for (const other of stored) {
      vectors.forEach((vector, i) => {
        best[i] = Math.max(best[i]!, cosine(vector, other));
      });
    }
    closeness.set(id, best.reduce((sum, value) => sum + value, 0) / best.length);
  }
  return closeness;
}

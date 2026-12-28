/** Ranks visible tasks by words and by meaning, every group by itself. */

import { GROUPS, type Group, type HandoffRow } from '../contract.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { cosine, queryVectors, sentenceReader, type Query } from './meaning.ts';
import { byDate, type Task } from './tasks.ts';
import { readWords, scoreWords } from './words.ts';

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

/** Dampens the lead of the first ranks. */
const RANK_OFFSET = 10;

/**
 * Tasks like the one `query` describes, the best first. A task that shares no word with it and has
 * no vectors to compare is left out, and so is a group without a hit.
 */
export function rankSimilar(db: DatabaseSync, tasks: readonly Task[], query: Query): Map<Group, Ranked[]> {
  const { subject = [], need = [], work = [], setting = [] } = query.lists;
  return rank(db, tasks, 'brief', [...subject, ...need, ...work, ...setting].join('\n'), queryVectors(query));
}

/** Tasks that match a free query, over the whole text of the files for which `passes` holds. */
export function rankSearch(
  db: DatabaseSync,
  tasks: readonly Task[],
  query: string,
  vector: Float32Array | undefined,
  passes: (file: HandoffRow) => boolean = () => true,
): Map<Group, Ranked[]> {
  return rank(db, tasks, 'page', query, vector ? [vector] : [], passes);
}

function rank(
  db: DatabaseSync,
  tasks: readonly Task[],
  table: 'page' | 'brief',
  text: string,
  vectors: readonly Float32Array[],
  passes: (file: HandoffRow) => boolean = () => true,
): Map<Group, Ranked[]> {
  const ranked = new Map<Group, Ranked[]>();
  // A vector of nothing is still close to something.
  if (!/[\p{L}\p{N}]/u.test(text)) return ranked;

  const words = readWords(db, table, text);
  for (const group of GROUPS) {
    const taskOf = new Map<HandoffRow, Task>();
    for (const task of tasks) {
      if (task.group !== group) continue;
      for (const file of task.files) if (passes(file)) taskOf.set(file, task);
    }
    // Sorting is stable, so this order also settles every tie below.
    const files = [...taskOf.keys()].sort(byDate);
    const ids = files.map((file) => file.id);
    const scores = scoreWords(words, ids);
    const closeness = closenessOf(db, ids, vectors);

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

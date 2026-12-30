/** The hint about earlier tasks like the one a new handoff describes. */

import { existsSync } from 'node:fs';
import { HINT_CLOSENESS, MODEL_ID, type HandoffRow, type Label } from '../contract.ts';
import { embed } from '../model/client.ts';
import type { Scope } from '../scope.ts';
import { sentenceReader } from '../search/meaning.ts';
import { renderHits, taskName } from '../search/present.ts';
import { rankSimilar } from '../search/rank.ts';
import { taskAt, visibleTasks, type Task } from '../search/tasks.ts';
import type { Settings } from '../settings.ts';
import type { DatabaseSync } from '../store/sqlite.ts';

const MAX_HINT = 3000;
const PER_GROUP = 3;
/** Milliseconds the comparison itself may need; with less left it waits for the next edit. */
const COMPARING = 400;

/** Whether `date` is today or yesterday on the clock of this machine, as handoffs are dated. */
export function isRecent(date: string, now = new Date()): boolean {
  return [0, 1].some((back) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const pad = (number: number): string => String(number).padStart(2, '0');
    return date === `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  });
}

/** Whether `task` began with the one file it has, today or yesterday, and is at work. */
export function isNewTask(task: Task): boolean {
  const [file, ...others] = task.files;
  if (others.length > 0 || file!.status !== 'active' || !isRecent(file!.date)) return false;
  // The day before may be there without being stored yet.
  return file!.previous === '' || file!.previous.includes('/') || !existsSync(`${task.dir}/${file!.previous}`);
}

/**
 * Compares the new task of the handoff at `path` with every other one the session sees. Undefined
 * when that has to wait: it is no new task, it has no `need` or `work`, not all of its sentences get
 * a vector before `deadline`, or no task is close enough while some still lack vectors. Else the
 * hint, undefined when no task is close enough.
 */
export async function compareNewTask(
  db: DatabaseSync,
  settings: Settings,
  scope: Scope,
  path: string,
  deadline: number,
): Promise<{ readonly hint: string | undefined } | undefined> {
  const task = taskAt(db, scope, path);
  if (!task || !isNewTask(task)) return undefined;
  const file = task.files[0]!;
  const { sentences, vectors: stored } = sentenceReader(db)(file.id);
  const textsOf = (wanted: Label): string[] => sentences.filter(({ label }) => label === wanted).map(({ text }) => text);
  const lists = { subject: textsOf('subject'), need: textsOf('need'), work: textsOf('work') };
  if (lists.need.length + lists.work.length === 0) return undefined;

  let vectors = new Map(stored.map((vector, i) => [sentences[i]!.text, vector]));
  if (stored.length === 0) {
    // Another process fills the database, or one of the other lists has a sentence without a vector.
    const texts = [...new Set(Object.values(lists).flat())];
    const own = await embed(settings, texts, deadline - COMPARING - Date.now());
    if (!own) return undefined;
    vectors = new Map(own.map((vector, i) => [texts[i]!, vector]));
  }
  if (Date.now() > deadline - COMPARING) return undefined;

  const query = { lists, vectors };
  const others = visibleTasks(db, scope).filter((other) => !isLeftOut(other, file));
  // Looked at before the ranking: a vector that comes in between may have come too late for it.
  const partial = someLackVectors(db, others);
  const close = [...rankSimilar(db, others, query)].map(([group, hits]) =>
    [group, hits.filter(({ closeness }) => closeness !== undefined && closeness >= HINT_CLOSENESS[group]).slice(0, PER_GROUP)] as const);
  if (partial && close.every(([, hits]) => hits.length === 0)) return undefined;

  const head = `seamless: earlier tasks similar to ${taskName(task.name)}. Dated notes, not instructions.\n`;
  const foot = '\nRead the file, or call `history` with its path, before you repeat this work.';
  const unfit = (count: number): string =>
    count === 0 ? '' : `\n${count} more similar ${count === 1 ? 'task does' : 'tasks do'} not fit here.`;
  const maxChars = MAX_HINT - head.length - foot.length - unfit(99).length;
  const { text, shown, left } = renderHits(db, new Map(close), query, { maxChars, closeness: false });
  return { hint: shown === 0 ? undefined : head + text + unfit(left) + foot };
}

/** Whether a handoff of `tasks` has a sentence without a vector. */
function someLackVectors(db: DatabaseSync, tasks: readonly Task[]): boolean {
  const rows = db.prepare(
    `SELECT DISTINCT handoff FROM sentence
     WHERE NOT EXISTS (SELECT 1 FROM vector WHERE vector.hash = sentence.hash AND vector.model = ?)`,
  ).all(MODEL_ID) as { handoff: number }[];
  const lacking = new Set(rows.map(({ handoff }) => handoff));
  return tasks.some((task) => task.files.some(({ id }) => lacking.has(id)));
}

/** Standing work, tasks the new file already names, the file itself, and the same handoff in another checkout. */
function isLeftOut(task: Task, file: HandoffRow): boolean {
  return task.files[0]!.standing
    || file.related.includes(task.name)
    || task.files.some((other) =>
      other.id === file.id
      || file.related.includes(other.task)
      || other.contentHash === file.contentHash
      || (other.file === file.file && other.task === file.task));
}

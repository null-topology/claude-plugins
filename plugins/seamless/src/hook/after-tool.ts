/**
 * After a Write, an Edit or a shell command: takes the handoffs it touched into the database. After
 * an edit it also tells the session what the file lacks and which earlier tasks resemble it.
 */

import type { HandoffRow } from '../contract.ts';
import { fillVectors } from '../model/client.ts';
import { resolveScope, todayGroup, type Scope } from '../scope.ts';
import { sentenceReader } from '../search/meaning.ts';
import { taskAt } from '../search/tasks.ts';
import { cleanPath, type Settings } from '../settings.ts';
import { recordFailure } from '../store/directory.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { openStore, write } from '../store/store.ts';
import { storeFile } from '../store/sync.ts';
import { catchUpSession } from './catch-up.ts';
import { compareNewTask, isNewTask, isRecent } from './hint.ts';
import { fieldsNote, outcomeNote } from './notes.ts';
import type { HookEvent, HookOutput } from './output.ts';

/**
 * Milliseconds before the deadline at which the filling of vectors, the comparison and the wait for
 * the lock the marks need have to end. The filling may overrun its own by one wait for the lock.
 */
const FILLED = 1500;
const COMPARED = 500;
const CLAIMED = 200;
/** The longest wait for that lock. */
const LOCK_WAIT = 1000;

/** The handoff an edit went to, when the session's scope has it. */
function editedHandoff(event: HookEvent, settings: Settings): string | undefined {
  const named = event.tool_input?.file_path;
  if (typeof named !== 'string' || !named.endsWith('.md')) return undefined;
  const base = typeof event.cwd === 'string' ? event.cwd : settings.start;
  const path = cleanPath(named.startsWith('/') ? named : `${base}/${named}`);
  const dir = path.slice(0, path.lastIndexOf('/')) || '/';
  return todayGroup(resolveScope(settings), dir) === undefined ? undefined : path;
}

export async function afterTool(event: HookEvent, settings: Settings, deadline: number): Promise<HookOutput> {
  // A command is not parsed: it may have touched any of the session's directories.
  const shell = event.tool_name === 'Bash';
  const path = shell ? undefined : editedHandoff(event, settings);
  if (!shell && path === undefined) return {};

  const opened = openStore(settings);
  if (opened.state !== 'open') return {};
  const { db } = opened;
  try {
    const scope = resolveScope(settings);
    if (path === undefined) {
      const { stored } = catchUpSession(db, scope, deadline);
      if (stored > 0) await fillVectors(settings, deadline - Date.now());
      return {};
    }
    const before = statusOf(db, path);
    const stored = storeFile(db, path);
    if (!stored) return {};
    return await speak(db, settings, scope, path, { ...stored, before }, deadline);
  } catch (error) {
    recordFailure(settings, error);
    return {};
  } finally {
    db.close();
  }
}

/** The status the database has for `path`. Undefined when it has none or does not say: storing goes on. */
function statusOf(db: DatabaseSync, path: string): string | undefined {
  try {
    return (db.prepare('SELECT status FROM handoff WHERE path = ?').get(path) as { status: string } | undefined)?.status;
  } catch {
    return undefined;
  }
}

/** The columns of `handoff` that remember what a file has been told. */
type Mark = 'compared' | 'noted_fields' | 'noted_outcome';

interface Saying {
  readonly mark: Mark;
  /** Undefined: there is nothing to say, and it is not to be looked at again. */
  readonly text: string | undefined;
}

/** Adds the vectors of the stored file and says what is due for it, each thing once. */
async function speak(
  db: DatabaseSync,
  settings: Settings,
  scope: Scope,
  path: string,
  stored: { readonly id: number; readonly changed: boolean; readonly before: string | undefined },
  deadline: number,
): Promise<HookOutput> {
  const task = taskAt(db, scope, path);
  const file = task?.files.find((one) => one.id === stored.id);
  const marks = db.prepare('SELECT compared, noted_fields, noted_outcome FROM handoff WHERE id = ?').get(stored.id) as
    Record<Mark, number> | undefined;
  const sayings = file && marks ? notesFor(db, file, marks, stored.before) : [];
  const compare = marks?.compared === 0 && task !== undefined && isNewTask(task);

  // Not only after a change: a catch-up may have stored the file between the edit and this hook.
  if (stored.changed || compare) await fillVectors(settings, deadline - FILLED - Date.now());
  if (compare) {
    try {
      const compared = await compareNewTask(db, settings, scope, path, deadline - COMPARED);
      if (compared) sayings.unshift({ mark: 'compared', text: compared.hint });
    } catch (error) {
      recordFailure(settings, error);
    }
  }
  const said = claim(db, stored.id, sayings, deadline - CLAIMED);
  return said.length > 0 ? { context: said.join('\n\n') } : {};
}

function notesFor(db: DatabaseSync, file: HandoffRow, marks: Record<Mark, number>, before: string | undefined): Saying[] {
  const { sentences } = sentenceReader(db)(file.id);
  const fields = marks.noted_fields === 0 ? fieldsNote(file, sentences) : undefined;
  // An old file that was closed long ago is not being closed now. A recent one may be: a catch-up
  // that was faster, or a hook that failed, leaves the new status without the note.
  const closing = (before !== 'done' && before !== 'dropped') || isRecent(file.date);
  const outcome = marks.noted_outcome === 0 && closing ? outcomeNote(file, sentences) : undefined;
  return [
    ...(fields === undefined ? [] : [{ mark: 'noted_fields', text: fields } as const]),
    ...(outcome === undefined ? [] : [{ mark: 'noted_outcome', text: outcome } as const]),
  ];
}

/**
 * Sets the marks and returns the texts of those this process was the first to set. Comes last, so
 * that nothing which fails or is killed before leaves a mark for a text nobody saw.
 */
function claim(db: DatabaseSync, id: number, sayings: readonly Saying[], deadline: number): string[] {
  if (sayings.length === 0) return [];
  db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.min(LOCK_WAIT, deadline - Date.now())).toFixed(0)}`);
  const first = write(db, () =>
    sayings.filter(({ mark }) =>
      Number(db.prepare(`UPDATE handoff SET ${mark} = 1 WHERE id = ? AND ${mark} = 0`).run(id).changes) === 1));
  return (first ?? []).flatMap(({ text }) => text ?? []);
}

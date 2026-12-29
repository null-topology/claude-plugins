/**
 * After a Write, an Edit or a shell command: takes the handoffs it touched into the database. After
 * an edit it also tells the session what the file lacks and which earlier tasks resemble it.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HandoffRow } from '../contract.ts';
import { fillVectors } from '../model/client.ts';
import { resolveScope, todayGroup, type Scope } from '../scope.ts';
import { sentenceReader } from '../search/meaning.ts';
import { taskAt } from '../search/tasks.ts';
import { cleanPath, type Settings } from '../settings.ts';
import { recordFailure } from '../store/directory.ts';
import { DATABASE_FILE } from '../store/schema.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { openStore, write } from '../store/store.ts';
import { storeFile } from '../store/sync.ts';
import { catchUpKnown } from './catch-up.ts';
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

/** The Markdown file an edit went to. */
function editedFile(event: HookEvent, settings: Settings): string | undefined {
  const named = event.tool_input?.file_path;
  if (typeof named !== 'string' || !named.endsWith('.md')) return undefined;
  const base = typeof event.cwd === 'string' ? event.cwd : settings.start;
  return cleanPath(named.startsWith('/') ? named : `${base}/${named}`);
}

export async function afterTool(event: HookEvent, settings: Settings, deadline: number): Promise<HookOutput> {
  // A command is not parsed: it may have touched any of the session's directories.
  const shell = event.tool_name === 'Bash';
  const path = shell ? undefined : editedFile(event, settings);
  if (!shell && path === undefined) return {};
  const scope = resolveScope(settings);
  const dir = path?.slice(0, path.lastIndexOf('/')) || '/';
  const foreign = path !== undefined && todayGroup(scope, dir) === undefined;
  // Opening the database would make it, and an empty one knows no directory.
  if (foreign && !(settings.dataDir !== undefined && existsSync(join(settings.dataDir, DATABASE_FILE)))) return {};

  const opened = openStore(settings);
  if (opened.state !== 'open') return {};
  const { db } = opened;
  try {
    if (path === undefined) {
      const { stored } = catchUpKnown(db, scope, deadline);
      if (stored > 0) await fillVectors(settings, deadline - Date.now());
      return {};
    }
    // A task of another project may be closed from here. A directory nobody works in is left alone.
    if (foreign && !db.prepare('SELECT 1 FROM dir WHERE path = ?').get(dir)) return {};
    const before = statusOf(db, path);
    if (before && before !== 'active' && !markAsBegun(db, path)) return {};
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

/**
 * Keeps a file that is closed or frozen from being compared: when it goes on, it does not begin a
 * task. Has to come before the new state is stored, which leaves no trace of the old one. False when
 * the database is locked.
 */
function markAsBegun(db: DatabaseSync, path: string): boolean {
  return write(db, () => db.prepare('UPDATE handoff SET compared = 1 WHERE path = ?').run(path)) !== undefined;
}

/** The columns of `handoff` that remember what a file has been told. */
type Mark = 'compared' | 'noted_fields' | 'noted_outcome';

/** What the row of a file says besides its keys. */
interface State extends Readonly<Record<Mark, number>> {
  /** Another one: the file or its lists have changed. */
  readonly hash: string;
  /** A JSON array. */
  readonly key_points: string;
}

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
  // Read before anything else about the file: while the hash is this one, all the rest belongs to it.
  const state = db.prepare('SELECT hash, key_points, compared, noted_fields, noted_outcome FROM handoff WHERE id = ?').get(stored.id) as
    State | undefined;
  const task = taskAt(db, scope, path);
  const file = task?.files.find((one) => one.id === stored.id);
  if (!state || !task || !file) return {};
  const sayings = notesFor(db, file, state, stored.before);
  const compare = state.compared === 0 && isNewTask(task);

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
  const said = claim(db, stored.id, state.hash, sayings, deadline - CLAIMED);
  return said.length > 0 ? { context: said.join('\n\n') } : {};
}

function notesFor(db: DatabaseSync, file: HandoffRow, state: State, before: string | undefined): Saying[] {
  const { sentences } = sentenceReader(db)(file.id);
  // Written before there were sentence lists. Such a file stays as it is.
  if (sentences.length === 0 && state.key_points !== '[]') return [];
  const fields = state.noted_fields === 0 ? fieldsNote(file, sentences) : undefined;
  // An old file that was closed long ago is not being closed now. A recent one may be: a catch-up
  // that was faster, or a hook that failed, leaves the new status without the note.
  const closing = (before !== 'done' && before !== 'dropped') || isRecent(file.date);
  const outcome = state.noted_outcome === 0 && closing ? outcomeNote(file, sentences) : undefined;
  return [
    ...(fields === undefined ? [] : [{ mark: 'noted_fields', text: fields } as const]),
    ...(outcome === undefined ? [] : [{ mark: 'noted_outcome', text: outcome } as const]),
  ];
}

/**
 * Sets the marks and returns the texts of those this process was the first to set. None when the row
 * no longer has `hash`, the state the texts were made from: the hook that stored the newer one
 * speaks for it. Comes last, so that nothing which fails or is killed before leaves a mark for a
 * text nobody saw.
 */
function claim(db: DatabaseSync, id: number, hash: string, sayings: readonly Saying[], deadline: number): string[] {
  if (sayings.length === 0) return [];
  db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.min(LOCK_WAIT, deadline - Date.now())).toFixed(0)}`);
  const first = write(db, () =>
    sayings.filter(({ mark }) =>
      Number(db.prepare(`UPDATE handoff SET ${mark} = 1 WHERE id = ? AND hash = ? AND ${mark} = 0`).run(id, hash).changes) === 1));
  return (first ?? []).flatMap(({ text }) => text ?? []);
}

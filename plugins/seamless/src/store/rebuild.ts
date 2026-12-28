/** Builds the database anew from the handoff files. */

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Settings } from '../settings.ts';
import { DAMAGED, isDamage, readIfThere, REBUILDING, recordFailure, type Unavailable } from './directory.ts';
import { DATABASE_FILE } from './schema.ts';
import { loadSqlite } from './sqlite.ts';
import { isEmpty, openAt, write } from './store.ts';
import { catchUp, knownDirectories } from './sync.ts';

export type Rebuilt =
  | {
      readonly state: 'done';
      /** Directories taken over from the old file; undefined when it could not be read. */
      readonly dirs: number | undefined;
      readonly stored: number;
    }
  | { readonly state: Unavailable };

/** Whether the process that left the mark is still running. */
function isRunning(pid: number): boolean {
  if (!(pid > 0) || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What the new file takes over from the old one; everything else comes from the handoffs. */
interface Kept {
  /** The handoff directories; undefined when the file is too damaged to name them. */
  readonly dirs: readonly string[] | undefined;
  /** Whether the user has been told about the memory. */
  readonly announced: boolean;
}

/**
 * Reads the old file as far as it is whole. Any error but damage is thrown, a lock included: such a
 * file may be whole, and must not be replaced.
 */
function readOld(file: string): Kept {
  if (!existsSync(file)) return { dirs: [], announced: false };
  // Until the file says otherwise: whoever repairs a damaged one knows the memory.
  let announced = true;
  const db = new (loadSqlite()!.DatabaseSync)(file);
  try {
    // EXCLUSIVE, so that anybody still at work keeps the file, a mere reader included.
    db.exec('PRAGMA busy_timeout=1000; BEGIN EXCLUSIVE');
    if (isEmpty(db)) return { dirs: [], announced: false };
    announced = db.prepare("SELECT 1 FROM meta WHERE key = 'announced'").get() !== undefined;
    return { dirs: knownDirectories(db), announced };
  } catch (error) {
    if (isDamage(error)) return { dirs: undefined, announced };
    throw error;
  } finally {
    db.close();
  }
}

/**
 * Leaves a mark that keeps every process from opening the database, waits `waitMs`, which has to be
 * longer than any process keeps it open (taking the file away from one gives it I/O errors), builds
 * a new file from the directories the old one knows and puts it in place. When the old one is still
 * locked after that, nothing changes. After a rebuild that was killed the mark stays, and the next
 * rebuild takes it over. Never throws.
 */
export async function rebuild(settings: Settings, waitMs: number): Promise<Rebuilt> {
  const { dataDir } = settings;
  if (settings.off) return { state: 'off' };
  if (dataDir === undefined) return { state: 'no-directory' };
  const mark = join(dataDir, REBUILDING);
  const file = join(dataDir, DATABASE_FILE);
  const fresh = `${file}.new`;
  const dropFresh = (): void => [fresh, `${fresh}-journal`].forEach((path) => rmSync(path, { force: true }));
  let holding = false;
  try {
    const opened = openAt(settings, `${DATABASE_FILE}.new`, () => {
      if (isRunning(Number(readIfThere(mark)))) return 'rebuilding';
      writeFileSync(mark, String(process.pid));
      holding = true;
      dropFresh();
      return undefined;
    });
    if (opened.state !== 'open') return opened;
    const { db } = opened;
    let stored: number;
    let dirs: Kept['dirs'];
    try {
      await sleep(waitMs);
      // Two that took over the same mark: the later one goes on.
      if (readFileSync(mark, 'utf8') !== String(process.pid)) {
        holding = false;
        return { state: 'rebuilding' };
      }
      const old = readOld(file);
      dirs = old.dirs;
      write(db, () => {
        if (old.announced) db.exec("INSERT INTO meta VALUES ('announced', '1')");
        // Missing directories too: a later catch-up fills them when their disk is back.
        dirs?.forEach((dir) => db.prepare('INSERT INTO dir (path) VALUES (?)').run(dir));
      });
      stored = catchUp(db, dirs ?? [], Infinity).stored;
    } finally {
      db.close();
    }
    // The old journal goes first: next to the new file it would be rolled back into it.
    rmSync(`${file}-journal`, { force: true });
    renameSync(fresh, file);
    rmSync(join(dataDir, DAMAGED), { force: true });
    return { state: 'done', dirs: dirs?.length, stored };
  } catch (error) {
    return { state: recordFailure(settings, error) };
  } finally {
    if (holding) {
      dropFresh();
      rmSync(mark, { force: true });
    }
  }
}

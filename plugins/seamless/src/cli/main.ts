/** Entry of `dist/cli.js`: import, rebuild, forget, model, status. */

import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_ID } from '../contract.ts';
import { downloadModel, modelReady } from '../model/files.ts';
import { resolveScope, sessionDirectories } from '../scope.ts';
import { cleanPath, readSettings, type Settings } from '../settings.ts';
import { obstacle, recordFailure, type Unavailable } from '../store/directory.ts';
import { explain } from '../store/explain.ts';
import { rebuild } from '../store/rebuild.ts';
import { DATABASE_FILE } from '../store/schema.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { openStore } from '../store/store.ts';
import { catchUp, compact, forget, knownDirectories } from '../store/sync.ts';

const USAGE = `Usage: node cli.js <command>

  import <directory>...  take in the handoffs of a handoff directory, or of all below a directory
  rebuild                build the database anew from the handoff files; takes at least 10 seconds
  forget <directory>     remove what is stored of a directory and all below it; no file is touched
  model                  download the language model now
  status                 show what is stored
`;

/** Longer than any process keeps the database open. */
const REBUILD_WAIT_MS = 10_000;
/** How long an import keeps it open at a time. */
const IMPORT_SLICE_MS = 5000;

const settings = readSettings(process.env, process.cwd());

const say = (line: string): void => void process.stdout.write(`${line}\n`);
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Ends the command with a message and exit code 1. */
class Failure extends Error {}

const unavailable = (state: Unavailable, used: Settings): Failure =>
  new Failure(`The handoff memory is not available: ${explain(state, used, fileURLToPath(import.meta.url))}.`);

function withStore<T>(used: Settings, work: (db: DatabaseSync) => T): T {
  const opened = openStore(used);
  if (opened.state !== 'open') throw unavailable(opened.state, used);
  try {
    return work(opened.db);
  } catch (error) {
    throw error instanceof Failure ? error : unavailable(recordFailure(used, error), used);
  } finally {
    opened.db.close();
  }
}

const absolute = (path: string): string => cleanPath(path.startsWith('/') ? path : `${process.cwd()}/${path}`);

/** Whether `dir` holds handoffs itself: by its name, by the setting, or by the index a hook left. */
function isHandoffDirectory(dir: string): boolean {
  if (dir.endsWith('/handoffs') || dir === settings.handoffDir) return true;
  try {
    return readFileSync(join(dir, 'index.tsv'), 'utf8').startsWith('date\tmodified\tstatus\ttask\t');
  } catch {
    return false;
  }
}

/** Whether the files of `dir` can be listed and reached; says so when they cannot. */
function isReadable(dir: string): boolean {
  let problem = 'No such directory';
  try {
    if (statSync(dir).isDirectory()) {
      accessSync(dir, constants.R_OK | constants.X_OK);
      return true;
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) problem = 'This directory cannot be read';
  }
  process.stderr.write(`${problem}: ${dir}\n`);
  return false;
}

function importDirectories(named: readonly string[]): void {
  const dirs = new Set<string>();
  const left = new Set<string>();
  for (const dir of named.map(absolute)) {
    if (!isReadable(dir)) {
      left.add(dir);
      continue;
    }
    const scope = resolveScope({ ...settings, start: dir, handoffDir: undefined, agentDir: undefined, limited: true });
    const found = isHandoffDirectory(dir) ? [dir] : sessionDirectories(scope, Infinity).dirs;
    if (found.length === 0) say(`No handoff directory in ${dir}`);
    for (const each of found) {
      if (dirs.has(each) || left.has(each)) continue;
      (each === dir || isReadable(each) ? dirs : left).add(each);
    }
  }

  let stored = 0;
  for (let idle = 0; dirs.size > 0; ) {
    const result = withStore(settings, (db) => catchUp(db, [...dirs], Date.now() + IMPORT_SLICE_MS));
    stored += result.stored;
    if (result.complete) break;
    idle = result.stored > 0 ? 0 : idle + 1;
    if (idle === 5) throw unavailable('busy', settings);
  }
  if (dirs.size > 0) say(`${count(stored, 'new or changed handoff')} stored from ${count(dirs.size, 'directory', 'directories')}.`);
  if (left.size > 0) throw new Failure('Not every directory was imported.');
}

async function rebuildStore(): Promise<void> {
  say(`A rebuild takes at least ${REBUILD_WAIT_MS / 1000} seconds: sessions at work have to let go of the database first.`);
  const result = await rebuild(settings, REBUILD_WAIT_MS);
  if (result.state !== 'done') throw unavailable(result.state, settings);
  if (result.dirs === undefined) {
    say('The damaged database could not name its directories. The new one is empty: run "import" for the directories of your projects.');
  } else {
    say(`${count(result.stored, 'handoff')} stored from ${count(result.dirs, 'directory', 'directories')}.`);
  }
}

function forgetDirectory(named: string): void {
  const dir = absolute(named);
  // Also with the memory switched off: that is when somebody wants to be rid of what it holds.
  const used = { ...settings, off: false };
  const removed = withStore(used, (db) => forget(db, dir));
  if (!removed) throw unavailable('busy', settings);
  say(`${count(removed.handoffs, 'handoff')} from ${count(removed.dirs, 'directory', 'directories')} forgotten. The files are untouched; a session that starts there stores them again.`);
  // Also when nothing was left to remove: an earlier call may not have come this far.
  let compacted = false;
  try {
    compacted = withStore(used, compact);
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    process.stderr.write(`${error.message}\n`);
  }
  if (!compacted) throw new Failure('The database could not be compacted: what was forgotten is no longer found, but its text may still be in the file. Run the same command again.');
}

async function getModel(): Promise<void> {
  if (settings.off) throw unavailable('off', settings);
  const result = await downloadModel(settings, { force: true });
  if (result === 'later') throw new Failure('Another process is downloading the model.');
  if (result === 'failed') throw new Failure('The model could not be downloaded.');
  say('The model is ready.');
}

function showStatus(): void {
  const used = { ...settings, off: false };
  if (settings.off) say('SEAMLESS_MEMORY=off: sessions here do not use the memory.');
  say(`Data directory: ${settings.dataDir ?? 'none'}`);
  if (settings.dataDir !== undefined && !existsSync(join(settings.dataDir, DATABASE_FILE))) {
    // Opening the database would make it.
    const state = obstacle(settings.dataDir);
    if (state) throw unavailable(state, used);
    return say('Nothing is stored yet.');
  }
  withStore(used, (db) => {
    const number = (sql: string, ...values: string[]): number => (db.prepare(sql).get(...values) as { n: number }).n;
    const megabytes = statSync(join(settings.dataDir!, DATABASE_FILE)).size / 1e6;
    const without = number(
      'SELECT count(DISTINCT hash) AS n FROM sentence WHERE hash NOT IN (SELECT hash FROM vector WHERE model = ?)',
      MODEL_ID,
    );
    say(`Database: ${megabytes.toFixed(1)} MB, ${count(number('SELECT count(*) AS n FROM handoff'), 'handoff')}`);
    say(`Sentences: ${number('SELECT count(DISTINCT hash) AS n FROM sentence')}, ${without} of them without a vector`);
    say(`Model: ${modelReady(used) ? 'ready' : 'not there'}`);
    say('Directories:');
    for (const dir of knownDirectories(db)) {
      const files = number('SELECT count(*) AS n FROM handoff h JOIN dir d ON d.id = h.dir WHERE d.path = ?', dir);
      say(`  ${dir}: ${files}${existsSync(dir) ? '' : ', missing now'}`);
    }
  });
}

const [command, ...args] = process.argv.slice(2);
const usage = (code: number): void => {
  (code === 0 ? process.stdout : process.stderr).write(USAGE);
  process.exitCode = code;
};

try {
  if (command === 'import' && args.length > 0) importDirectories(args);
  else if (command === 'forget' && args.length === 1) forgetDirectory(args[0]!);
  else if (command === 'rebuild' && args.length === 0) await rebuildStore();
  else if (command === 'model' && args.length === 0) await getModel();
  else if (command === 'status' && args.length === 0) showStatus();
  else usage(command === 'help' || command === '--help' ? 0 : 2);
} catch (error) {
  if (!(error instanceof Failure)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}

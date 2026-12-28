/** The files of the embedding model: where they lie, whether they are whole, the download. */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MODEL_ID } from '../contract.ts';
import type { Settings } from '../settings.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { openStore, write } from '../store/store.ts';
import { freeLease, holdLease, LEASE_MS } from './lease.ts';

export const MODEL_FILE = 'model_quantized.onnx';
export const TOKENIZER_FILE = 'tokenizer.json';

export interface ModelFile {
  /** Name in the model directory. */
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

const ORIGIN = 'https://huggingface.co/Xenova/gte-small/resolve/5927d1727bb12db490052a1b33265ad78058de08';

const PINNED: readonly ModelFile[] = [
  {
    name: TOKENIZER_FILE,
    url: `${ORIGIN}/tokenizer.json`,
    bytes: 711_661,
    sha256: 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  },
  {
    name: MODEL_FILE,
    url: `${ORIGIN}/onnx/model_quantized.onnx`,
    bytes: 34_014_426,
    sha256: '18dec105109b6004369799ca4761fb8fb413c64172c02147bcfac186b5c5f6cb',
  },
];

/** Milliseconds for both files together; enough for half a megabit per second. */
const TIME_LIMIT = 10 * 60_000;
const RETRY_AFTER = 24 * 60 * 60_000;
/** Ending of a file that is still being written. */
const PARTIAL = '.part';
/** What follows the file's name while it is written. */
const LEFTOVER = /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.part$/;

export function modelDirectory(dataDir: string): string {
  return join(dataDir, 'model');
}

/** Whether both files are in place with the pinned sizes. */
export function modelReady(settings: Settings): boolean {
  if (settings.off || settings.dataDir === undefined) return false;
  const directory = modelDirectory(settings.dataDir);
  return PINNED.every(({ name, bytes }) => {
    const found = statSync(join(directory, name), { throwIfNoEntry: false });
    return found !== undefined && found.isFile() && found.size === bytes;
  });
}

/** With this code the worker ends when a file is not the pinned one. */
export const NOT_PINNED = 3;

/** The content of a model file; undefined when it is not the pinned one. */
export function readPinned(directory: string, name: string): Buffer | undefined {
  const content = readFileSync(join(directory, name));
  const pinned = PINNED.find((file) => file.name === name)?.sha256;
  return createHash('sha256').update(content).digest('hex') === pinned ? content : undefined;
}

export type Download = 'ready' | 'later' | 'failed';

/**
 * Makes sure the model is there. `later`: another process is at it, or the last attempt failed less
 * than a day ago; `force` skips that wait. Never throws.
 */
export function downloadModel(settings: Settings, options: { readonly force?: boolean } = {}): Promise<Download> {
  return download(settings, PINNED, TIME_LIMIT, options.force === true);
}

/** `downloadModel` for any files. */
export async function download(
  settings: Settings,
  files: readonly ModelFile[],
  timeLimit: number,
  force: boolean,
): Promise<Download> {
  if (settings.off || settings.dataDir === undefined) return 'failed';
  const directory = modelDirectory(settings.dataDir);
  const holder = randomUUID();
  let renewal: NodeJS.Timeout | undefined;
  try {
    if ((await missing(directory, files)).length === 0) return 'ready';

    const claim = inStore(settings, (db) => {
      const failed = Date.now() - Number(value(db, 'model_attempt') ?? 0);
      if (!force && failed >= 0 && failed < RETRY_AFTER) return false;
      return holdLease(db, 'model', holder);
    });
    if (claim !== true) return claim === undefined ? 'failed' : 'later';
    renewal = setInterval(() => {
      try {
        inStore(settings, (db) => holdLease(db, 'model', holder));
      } catch {
        // The next turn comes before the lease runs out.
      }
    }, LEASE_MS / 3);
  } catch {
    return 'failed';
  }

  const partial = (file: ModelFile): string => join(directory, `${file.name}.${holder}${PARTIAL}`);
  let done = false;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    removeLeftovers(directory, files);
    // Again: another process may have finished between the first look and the lease.
    const wanted = await missing(directory, files);
    const signal = AbortSignal.timeout(timeLimit);
    for (const file of wanted) await fetchFile(file, partial(file), signal);
    for (const file of wanted) renameSync(partial(file), join(directory, file.name));
    done = true;
  } catch {
    // Recorded below.
  }
  clearInterval(renewal);
  for (const file of files) {
    try {
      rmSync(partial(file), { force: true });
    } catch {
      // Left to the next download.
    }
  }
  try {
    inStore(settings, (db) => {
      if (done) {
        setValue(db, 'model', MODEL_ID);
        db.prepare("DELETE FROM meta WHERE key = 'model_attempt'").run();
      } else {
        setValue(db, 'model_attempt', String(Date.now()));
      }
      freeLease(db, 'model', holder);
    });
  } catch {
    // The lease runs out by itself.
  }
  return done ? 'ready' : 'failed';
}

/** The files that are not in place with the right content. */
async function missing(directory: string, files: readonly ModelFile[]): Promise<ModelFile[]> {
  const result: ModelFile[] = [];
  for (const file of files) if (!(await isWhole(join(directory, file.name), file))) result.push(file);
  return result;
}

async function isWhole(path: string, file: ModelFile): Promise<boolean> {
  try {
    const found = statSync(path);
    if (!found.isFile() || found.size !== file.bytes) return false;
    const hash = createHash('sha256');
    await pipeline(createReadStream(path), hash);
    return hash.digest('hex') === file.sha256;
  } catch {
    return false;
  }
}

async function fetchFile(file: ModelFile, target: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(file.url, { signal });
  try {
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    await store(response.body, file, target, signal);
  } catch (error) {
    // An answer nobody reads to its end keeps the process alive. One that was read refuses this.
    await response.body?.cancel().catch(() => {});
    throw error;
  }
}

async function store(body: ReadableStream<Uint8Array>, file: ModelFile, target: string, signal: AbortSignal): Promise<void> {
  const hash = createHash('sha256');
  let size = 0;
  // A stream that opens the file itself can do so after the pipeline has failed and the caller has cleaned up.
  const output = await open(target, 'wx', 0o600);
  try {
    await pipeline(
      body,
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > file.bytes) throw new Error('too large');
          hash.update(chunk);
          yield chunk;
        }
      },
      output.createWriteStream({ flush: true }),
      { signal },
    );
  } finally {
    await output.close();
  }
  if (size !== file.bytes || hash.digest('hex') !== file.sha256) throw new Error('not the pinned file');
}

/** Removes what killed downloads left; to be called with the lease. Other files are somebody else's. */
function removeLeftovers(directory: string, files: readonly ModelFile[]): void {
  try {
    for (const name of readdirSync(directory)) {
      const own = files.some((file) => name.startsWith(`${file.name}.`) && LEFTOVER.test(name.slice(file.name.length)));
      if (own) rmSync(join(directory, name), { force: true });
    }
  } catch {
    // They only take space, which is no reason to do without the model.
  }
}

/** Runs `work` in one write transaction; undefined without a database, false without the lock. */
function inStore<T>(settings: Settings, work: (db: DatabaseSync) => T): T | false | undefined {
  const store = openStore(settings);
  if (store.state !== 'open') return store.state === 'busy' || store.state === 'rebuilding' ? false : undefined;
  try {
    return write(store.db, () => work(store.db)) ?? false;
  } finally {
    store.db.close();
  }
}

function value(db: DatabaseSync, key: string): string | undefined {
  return (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

function setValue(db: DatabaseSync, key: string, text: string): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, text);
}

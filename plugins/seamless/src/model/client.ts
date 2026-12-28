/** What the hook, the server and the command line ask of the worker, a short-lived process. */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DIMENSIONS, MODEL_ID } from '../contract.ts';
import type { Settings } from '../settings.ts';
import { openStore, write } from '../store/store.ts';
import { modelDirectory, modelReady } from './files.ts';
import { freeLease, holdLease } from './lease.ts';

const VECTOR_BYTES = DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;
/** Texts between two transactions: under a second of work, and what a kill can cost. */
const BATCH = 32;
const LONGEST_TIMER = 2 ** 31 - 1;

/**
 * One vector of length 1 per text, in order; undefined without the model, on an error or when
 * `timeoutMs` ran out. Never throws, and leaves no process behind.
 */
export async function embed(
  settings: Settings,
  texts: readonly string[],
  timeoutMs: number,
): Promise<Float32Array[] | undefined> {
  let worker: Worker | undefined;
  try {
    if (!modelReady(settings) || timeoutMs <= 0) return undefined;
    if (texts.length === 0) return [];
    worker = startWorker(settings);
    const vectors = await worker.run(texts, timeoutMs);
    return vectors.length === texts.length ? vectors : undefined;
  } catch {
    return undefined;
  } finally {
    await worker?.stop();
  }
}

/**
 * Has a worker add missing vectors to the database until none is left or `timeoutMs` ran out, those
 * of the latest sentences first. Does nothing while another process on the system fills. Returns how
 * many are still missing; undefined when that is unknown or the worker failed, so that a caller
 * which repeats while some are missing ends. Never throws, and leaves no process behind.
 */
export async function fillVectors(settings: Settings, timeoutMs: number): Promise<number | undefined> {
  const deadline = performance.now() + timeoutMs;
  const holder = randomUUID();
  let worker: Worker | undefined;
  try {
    if (!modelReady(settings)) return undefined;
    let done: Filled[] = [];
    let last = timeoutMs <= 0;
    for (;;) {
      const turn = exchange(settings, holder, done, last);
      if (!turn || !turn.held) return worker?.failed ? undefined : turn?.missing;
      worker ??= startWorker(settings);
      const vectors = await worker.run(turn.texts.map(({ text }) => text), deadline - performance.now());
      done = vectors.map((vector, index) => ({ hash: turn.texts[index]!.hash, vector }));
      last = done.length < turn.texts.length || performance.now() >= deadline;
    }
  } catch {
    return undefined;
  } finally {
    await worker?.stop();
  }
}

interface Filled {
  readonly hash: string;
  readonly vector: Float32Array;
}

interface Turn {
  readonly missing: number;
  /** The lease is ours, and `texts` are to be done; otherwise the filling ends here. */
  readonly held: boolean;
  readonly texts: readonly { readonly hash: string; readonly text: string }[];
}

/**
 * Stores what is done and takes the next texts, in one short transaction. The database is open only
 * here, never while the model runs. Undefined without a database or its lock.
 */
function exchange(settings: Settings, holder: string, done: readonly Filled[], last: boolean): Turn | undefined {
  const store = openStore(settings);
  if (store.state !== 'open') return undefined;
  const { db } = store;
  try {
    return write(db, () => {
      const insert = db.prepare('INSERT OR IGNORE INTO vector (hash, model, value) VALUES (?, ?, ?)');
      for (const { hash, vector } of done) insert.run(hash, MODEL_ID, new Uint8Array(vector.buffer));
      const texts = db
        .prepare(
          `SELECT hash, text, count(*) OVER () AS missing, max(id) AS latest FROM sentence
           WHERE NOT EXISTS (SELECT 1 FROM vector WHERE vector.hash = sentence.hash AND vector.model = ?)
           GROUP BY hash ORDER BY latest DESC LIMIT ?`,
        )
        .all(MODEL_ID, BATCH) as { hash: string; text: string; missing: number }[];
      const held = texts.length > 0 && !last && holdLease(db, 'vectors', holder);
      if (!held) freeLease(db, 'vectors', holder);
      return { missing: texts[0]?.missing ?? 0, held, texts };
    });
  } finally {
    db.close();
  }
}

interface Worker {
  /** The vectors that came before `timeoutMs` ran out or the worker ended: all, or the first ones. */
  run(texts: readonly string[], timeoutMs: number): Promise<Float32Array[]>;
  /** The worker ended by itself. */
  readonly failed: boolean;
  /** Ends the worker and waits until it is gone. */
  stop(): Promise<void>;
}

/** Starts the worker that lies next to the running bundle. It ends by itself when this process dies. */
function startWorker(settings: Settings): Worker {
  const directory = modelDirectory(settings.dataDir!);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./worker.js', import.meta.url)), directory], {
    cwd: directory,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let failed = false;
  let received: Buffer[] = [];
  let size = 0;
  let check = (): void => {};
  const gone = new Promise<void>((resolve) => {
    const end = (): void => {
      failed = true;
      check();
      resolve();
    };
    child.on('error', end);
    child.on('close', end);
  });
  child.stdin.on('error', () => {}); // The worker is gone; `close` follows.
  child.stdout.on('data', (chunk: Buffer) => {
    received.push(chunk);
    size += chunk.length;
    check();
  });

  return {
    get failed() {
      return failed;
    },
    async run(texts, timeoutMs) {
      child.stdin.write(`${JSON.stringify(texts)}\n`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(timeoutMs, LONGEST_TIMER));
        check = () => {
          if (!failed && size < texts.length * VECTOR_BYTES) return;
          clearTimeout(timer);
          resolve();
        };
        check();
      });
      const bytes = Buffer.concat(received);
      received = [];
      size = 0;
      // Copied, since a Float32Array needs an aligned start.
      return Array.from(
        { length: Math.min(texts.length, Math.floor(bytes.length / VECTOR_BYTES)) },
        (_, index) => new Float32Array(new Uint8Array(bytes.subarray(index * VECTOR_BYTES, (index + 1) * VECTOR_BYTES)).buffer),
      );
    },
    async stop() {
      child.kill('SIGKILL');
      await gone;
    },
  };
}

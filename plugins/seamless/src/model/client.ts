/** What the hook, the server and the command line ask of the worker, a short-lived process. */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DIMENSIONS, MODEL_ID } from '../contract.ts';
import type { Settings } from '../settings.ts';
import { openStore, write } from '../store/store.ts';
import { modelDirectory, modelReady, NOT_PINNED } from './files.ts';
import { freeLease, holdLease } from './lease.ts';

const VECTOR_BYTES = DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;
/** Texts between two transactions: under a second of work, and what a kill can cost. */
const BATCH = 32;
/** Milliseconds between two tries for the lock, each of which may wait for it, too. */
const PAUSE = 20;
const LONGEST_TIMER = 2 ** 31 - 1;

/** Why a worker ended by itself: `files`, a file of the model is not the pinned one; `other`, anything else. */
export type WorkerFailure = 'files' | 'other';

/**
 * One vector of length 1 per text, in order; undefined without the model, on an error, when a text
 * has none or when `timeoutMs` ran out. `onFailure` is told when the worker ended before it was done.
 * Never throws, and leaves no process behind.
 */
export async function embed(
  settings: Settings,
  texts: readonly string[],
  timeoutMs: number,
  onFailure?: (reason: WorkerFailure) => void,
): Promise<Float32Array[] | undefined> {
  let worker: Worker | undefined;
  try {
    if (!modelReady(settings) || timeoutMs <= 0) return undefined;
    if (texts.length === 0) return [];
    worker = startWorker(settings);
    const vectors = await worker.run(texts, timeoutMs);
    if (vectors.length < texts.length && worker.failure) onFailure?.(worker.failure);
    const usable = vectors.filter((vector) => vector !== undefined);
    return usable.length === texts.length ? usable : undefined;
  } catch {
    return undefined;
  } finally {
    await worker?.stop();
  }
}

/**
 * Has a worker add missing vectors to the database until none is left or `timeoutMs` ran out, those
 * of the latest sentences first. Does nothing while another process on the system fills.
 *
 * Returns how many are still missing, above 0 only when this call stored a vector, so that a caller
 * which repeats while the answer is above 0 always ends; 0 when none is missing; undefined when it
 * could not work, got nothing done, or another process fills. With `timeoutMs` 0 or less it only
 * counts. `onFailure` is told when the worker ended before it was done. Never throws, and leaves no
 * process behind.
 */
export async function fillVectors(
  settings: Settings,
  timeoutMs: number,
  onFailure?: (reason: WorkerFailure) => void,
): Promise<number | undefined> {
  const deadline = performance.now() + timeoutMs;
  const holder = randomUUID();
  /** Texts the model could not embed, so that this call does not try them again. */
  const refused = new Set<string>();
  let worker: Worker | undefined;
  let holding = false;
  try {
    if (!modelReady(settings)) return undefined;
    let done: Filled[] = [];
    let stored = 0;
    let last = false;
    for (;;) {
      const turn = exchange(settings, holder, done, refused, last ? 0 : deadline);
      if (turn === undefined) return undefined;
      if (turn === 'locked') {
        // Before the first batch there is nothing to lose by giving up.
        if (worker && performance.now() < deadline) {
          await sleep(PAUSE);
          continue;
        }
        holding = false; // Not to be given back without the lock; it runs out.
        return undefined;
      }
      holding = turn.held;
      stored += turn.stored;
      if (!turn.held) return stored > 0 || turn.missing === 0 || timeoutMs <= 0 ? turn.missing : undefined;

      worker ??= startWorker(settings);
      const vectors = await worker.run(turn.texts.map(({ text }) => text), deadline - performance.now());
      if (vectors.length < turn.texts.length && worker.failure) onFailure?.(worker.failure);
      done = [];
      for (const [index, vector] of vectors.entries()) {
        const { hash } = turn.texts[index]!;
        if (vector) done.push({ hash, vector });
        else refused.add(hash);
      }
      last = done.length === 0 || vectors.length < turn.texts.length;
    }
  } catch {
    return undefined;
  } finally {
    await worker?.stop();
    if (holding) release(settings, holder);
  }
}

interface Filled {
  readonly hash: string;
  readonly vector: Float32Array;
}

interface Turn {
  /** Vectors this turn added. */
  readonly stored: number;
  readonly missing: number;
  /** The lease is ours, and `texts` are to be done; otherwise the filling ends here. */
  readonly held: boolean;
  readonly texts: readonly { readonly hash: string; readonly text: string }[];
}

/**
 * Stores what is done and, before `deadline`, takes the next texts, in one short transaction. The
 * database is open only here, never while the model runs. Undefined without a database.
 */
function exchange(
  settings: Settings,
  holder: string,
  done: readonly Filled[],
  refused: ReadonlySet<string>,
  deadline: number,
): Turn | 'locked' | undefined {
  const store = openStore(settings);
  if (store.state !== 'open') return store.state === 'busy' ? 'locked' : undefined;
  const { db } = store;
  try {
    const turn = write(db, (): Turn => {
      const insert = db.prepare('INSERT OR IGNORE INTO vector (hash, model, value) VALUES (?, ?, ?)');
      let stored = 0;
      for (const { hash, vector } of done) stored += Number(insert.run(hash, MODEL_ID, new Uint8Array(vector.buffer)).changes);
      const rows = db
        .prepare(
          `SELECT hash, text, count(*) OVER () AS missing, max(id) AS latest FROM sentence
           WHERE NOT EXISTS (SELECT 1 FROM vector WHERE vector.hash = sentence.hash AND vector.model = ?)
           GROUP BY hash ORDER BY latest DESC LIMIT ?`,
        )
        .all(MODEL_ID, BATCH + refused.size) as { hash: string; text: string; missing: number }[];
      const texts = rows.filter(({ hash }) => !refused.has(hash)).slice(0, BATCH);
      // Looked at here, since the wait for the lock may have used up the time.
      const held = texts.length > 0 && performance.now() < deadline && holdLease(db, 'vectors', holder);
      if (!held) freeLease(db, 'vectors', holder);
      return { stored, missing: rows[0]?.missing ?? 0, held, texts };
    });
    return turn ?? 'locked';
  } finally {
    db.close();
  }
}

/** Gives the lease back after a failure. */
function release(settings: Settings, holder: string): void {
  try {
    const store = openStore(settings);
    if (store.state !== 'open') return;
    try {
      write(store.db, () => freeLease(store.db, 'vectors', holder));
    } finally {
      store.db.close();
    }
  } catch {
    // It runs out by itself.
  }
}

interface Worker {
  /**
   * What came before `timeoutMs` ran out or the worker ended: for all texts, or for the first ones.
   * Undefined stands for a text the model cannot embed.
   */
  run(texts: readonly string[], timeoutMs: number): Promise<(Float32Array | undefined)[]>;
  /** Set when the worker ended by itself. */
  readonly failure: WorkerFailure | undefined;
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
  let failure: WorkerFailure | undefined;
  let received: Buffer[] = [];
  let size = 0;
  let check = (): void => {};
  const gone = new Promise<void>((resolve) => {
    const end = (reason: WorkerFailure): void => {
      failure ??= reason;
      check();
      resolve();
    };
    child.on('error', () => end('other'));
    child.on('close', (code) => end(code === NOT_PINNED ? 'files' : 'other'));
  });
  child.stdin.on('error', () => {}); // The worker is gone; `close` follows.
  child.stdout.on('data', (chunk: Buffer) => {
    received.push(chunk);
    size += chunk.length;
    check();
  });

  return {
    get failure() {
      return failure;
    },
    async run(texts, timeoutMs) {
      child.stdin.write(`${JSON.stringify(texts)}\n`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(timeoutMs, LONGEST_TIMER));
        check = () => {
          if (!failure && size < texts.length * VECTOR_BYTES) return;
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
        (_, index) => {
          const vector = new Float32Array(new Uint8Array(bytes.subarray(index * VECTOR_BYTES, (index + 1) * VECTOR_BYTES)).buffer);
          return vector.some((value) => value !== 0) ? vector : undefined;
        },
      );
    },
    async stop() {
      child.kill('SIGKILL');
      await gone;
    },
  };
}

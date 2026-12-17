/**
 * One job at a time, in arrival order. A job gets an AbortSignal; aborting the queue rejects
 * every waiting job at once, refuses later ones, and signals the running job, whose bw child
 * is then stopped and reaped by bw-runner.ts.
 */

import type { FailureCode } from '../protocol.ts';
import { BackendError } from './backend.ts';
import type { Clock } from './clock.ts';

export const OPERATION_TIMEOUT_MS = 120_000;

export interface Queue {
  /** `cap` (absolute clock ms): a job still waiting when it passes rejects with `timeout`. */
  run<T>(job: (signal: AbortSignal) => Promise<T>, cap?: number): Promise<T>;
  abort(code: FailureCode, message: string): void;
  close(): void;
  /** Settles when the running job has settled; at once when none runs. Never rejects. */
  idle(): Promise<void>;
  busy(): boolean;
  /** The abort error, once aborted. */
  aborted(): BackendError | undefined;
}

export function createQueue(clock: Clock): Queue {
  type Waiter = { start: () => void; fail: (e: BackendError) => void };
  const waiters: Waiter[] = [];
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let abortError: BackendError | undefined;

  const next = (): void => {
    if (running !== undefined || abortError !== undefined) return;
    waiters.shift()?.start();
  };

  const abort = (code: FailureCode, message: string): void => {
    if (abortError !== undefined) return;
    abortError = new BackendError(code, message);
    for (const w of waiters.splice(0)) w.fail(abortError);
    controller?.abort(abortError);
  };

  return {
    run<T>(job: (signal: AbortSignal) => Promise<T>, cap?: number): Promise<T> {
      if (abortError !== undefined) return Promise.reject(abortError);
      if (cap !== undefined && cap <= clock.now()) {
        return Promise.reject(new BackendError('timeout', 'The request ran out of time before it started.'));
      }
      return new Promise<T>((resolve, reject) => {
        let expiry: unknown;
        const expired = (): BackendError => new BackendError('timeout', 'The request ran out of time while waiting for bw.');
        const waiter: Waiter = {
          fail: (e) => {
            if (expiry !== undefined) clock.clearTimeout(expiry);
            reject(e);
          },
          start: () => {
            if (expiry !== undefined) clock.clearTimeout(expiry);
            // The cap may pass before its timer fires (a late timer): such a waiter never starts.
            if (cap !== undefined && cap <= clock.now()) {
              reject(expired());
              next();
              return;
            }
            const c = new AbortController();
            controller = c;
            const p = Promise.resolve().then(() => job(c.signal));
            running = p
              .then(
                () => undefined,
                () => undefined,
              )
              .then(() => {
                running = undefined;
                controller = undefined;
                next();
              });
            p.then(resolve, reject);
          },
        };
        waiters.push(waiter);
        if (cap !== undefined) {
          expiry = clock.setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i < 0) return; // already started or failed
            waiters.splice(i, 1);
            reject(expired());
          }, cap - clock.now());
        }
        next();
      });
    },
    abort,
    close: () => abort('displaced', 'Another broker took over this state directory.'),
    idle: () => running ?? Promise.resolve(),
    busy: () => running !== undefined || waiters.length > 0,
    aborted: () => abortError,
  };
}

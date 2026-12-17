import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BackendError } from '../../src/broker/backend.ts';
import { createQueue } from '../../src/broker/bw-queue.ts';
import type { FailureCode } from '../../src/protocol.ts';
import { FakeClock, flush } from './clock.ts';

interface Gate<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
}

function gate<T = void>(): Gate<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Settles to the outcome of `p`, so a test can look at it without awaiting it first. */
function watch<T>(p: Promise<T>): { state: () => 'pending' | 'resolved' | 'rejected'; value: () => T | undefined; error: () => unknown } {
  let state: 'pending' | 'resolved' | 'rejected' = 'pending';
  let value: T | undefined;
  let error: unknown;
  p.then(
    (v) => {
      state = 'resolved';
      value = v;
    },
    (e: unknown) => {
      state = 'rejected';
      error = e;
    },
  );
  return { state: () => state, value: () => value, error: () => error };
}

function isBackend(err: unknown, code: FailureCode): boolean {
  return err instanceof BackendError && err.code === code;
}

describe('bw queue', () => {
  test('runs one job at a time in arrival order', async () => {
    const q = createQueue(new FakeClock());
    const order: string[] = [];
    const gates = [gate(), gate(), gate()];
    const runs = gates.map((g, i) =>
      watch(
        q.run(async () => {
          order.push(`start ${i}`);
          await g.promise;
          order.push(`end ${i}`);
          return i;
        }),
      ),
    );
    await flush();
    assert.deepEqual(order, ['start 0']);
    gates[1]?.resolve();
    await flush();
    assert.deepEqual(order, ['start 0'], 'the second waits for the first even when its gate is open');
    gates[0]?.resolve();
    await flush();
    assert.deepEqual(order, ['start 0', 'end 0', 'start 1', 'end 1', 'start 2']);
    gates[2]?.resolve();
    await flush();
    assert.deepEqual(runs.map((r) => r.value()), [0, 1, 2]);
  });

  test('a job that throws does not stop the next', async () => {
    const q = createQueue(new FakeClock());
    const first = watch(
      q.run(async () => {
        throw new BackendError('not_found', 'no');
      }),
    );
    const second = watch(q.run(async () => 'ok'));
    await flush();
    assert.equal(first.state(), 'rejected');
    assert.equal(second.value(), 'ok');
  });

  test('busy while a job runs or waits; idle settles when the running job has settled', async () => {
    const q = createQueue(new FakeClock());
    assert.equal(q.busy(), false);
    let idleAtOnce = false;
    await q.idle().then(() => (idleAtOnce = true));
    assert.equal(idleAtOnce, true);
    const g1 = gate();
    const g2 = gate();
    watch(q.run(() => g1.promise));
    watch(q.run(() => g2.promise));
    await flush();
    assert.equal(q.busy(), true);
    const idle = watch(q.idle());
    await flush();
    assert.equal(idle.state(), 'pending');
    g1.reject(new Error('failed job'));
    await flush();
    assert.equal(idle.state(), 'resolved', 'idle never rejects and follows the running job');
    assert.equal(q.busy(), true, 'the second job runs');
    g2.resolve();
    await flush();
    assert.equal(q.busy(), false);
  });

  test('abort rejects every waiting job at once and every later one, and signals the running job', async () => {
    const q = createQueue(new FakeClock());
    let signal: AbortSignal | undefined;
    const g = gate();
    const running = watch(
      q.run(async (s) => {
        signal = s;
        await g.promise;
        return 'done';
      }),
    );
    let started = false;
    const waiting = [watch(q.run(async () => (started = true))), watch(q.run(async () => (started = true)))];
    await flush();
    q.abort('busy', 'stopping');
    await flush();
    for (const w of waiting) assert.ok(isBackend(w.error(), 'busy'));
    assert.equal(running.state(), 'pending', 'the waiting jobs did not wait for the running one');
    assert.equal(signal?.aborted, true);
    assert.ok(isBackend(signal?.reason, 'busy'));
    await assert.rejects(q.run(async () => 'late'), (err) => isBackend(err, 'busy'));
    g.resolve();
    await flush();
    assert.equal(running.value(), 'done');
    assert.equal(started, false);
    assert.ok(isBackend(q.aborted(), 'busy'));
  });

  test('close is abort with displaced; a second abort keeps the first error', async () => {
    const q = createQueue(new FakeClock());
    q.close();
    const first = q.aborted();
    assert.ok(isBackend(first, 'displaced'));
    q.abort('busy', 'later');
    assert.equal(q.aborted(), first);
    await assert.rejects(q.run(async () => 1), (err) => err === first);
  });

  test('a waiting job whose cap passes rejects with timeout at the cap and never starts', async () => {
    const clock = new FakeClock();
    const q = createQueue(clock);
    const g = gate();
    q.run(() => g.promise);
    let started = false;
    const capped = watch(q.run(async () => (started = true), 1000));
    const later = watch(q.run(async () => 'later'));
    await clock.advance(999);
    assert.equal(capped.state(), 'pending');
    await clock.advance(1);
    assert.ok(isBackend(capped.error(), 'timeout'));
    g.resolve();
    await flush();
    assert.equal(started, false);
    assert.equal(later.value(), 'later', 'removed from the queue, the next one runs');
  });

  test('a waiter whose cap passed before its turn, while its timer has not fired, rejects with timeout and never starts', async () => {
    const clock = new FakeClock();
    const q = createQueue(clock);
    const g = gate();
    q.run(() => g.promise);
    let started = false;
    const capped = watch(q.run(async () => (started = true), 1000));
    const later = watch(q.run(async () => 'later'));
    await flush();
    // Time passes the cap without firing the expiry timer, as when synchronous work delays it.
    clock.t = 1050;
    g.resolve();
    await flush();
    assert.equal(started, false, 'the expired waiter did not start');
    assert.ok(isBackend(capped.error(), 'timeout'));
    assert.equal(later.value(), 'later', 'the waiter after it starts');
  });

  test('a cap already past rejects at once; a job that started before its cap is not touched', async () => {
    const clock = new FakeClock();
    clock.t = 500;
    const q = createQueue(clock);
    await assert.rejects(q.run(async () => 1, 500), (err) => isBackend(err, 'timeout'));
    const g = gate<string>();
    const started = watch(q.run(() => g.promise, 600));
    await clock.advance(1000);
    assert.equal(started.state(), 'pending');
    g.resolve('finished');
    await flush();
    assert.equal(started.value(), 'finished');
  });
});

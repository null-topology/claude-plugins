import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { MODEL_ID } from '../../src/contract.ts';
import { LEASE_MS } from '../../src/model/lease.ts';
import type { Settings } from '../../src/settings.ts';
import { DATABASE_FILE } from '../../src/store/schema.ts';
import type { DatabaseSync } from '../../src/store/sqlite.ts';
import { openStore } from '../../src/store/store.ts';
import { addHandoff } from '../fixtures.ts';
import { clientWithFakeWorker, hollowModel, isAlive, scratch, settingsFor, workerLog, type Client } from './helpers.ts';

const bin = scratch({ after });
let client: Client;
let clientFile: string;
before(async () => {
  ({ client, file: clientFile } = await clientWithFakeWorker(bin));
});

function open(settings: Settings): DatabaseSync {
  const store = openStore(settings);
  assert.equal(store.state, 'open');
  return (store as { db: DatabaseSync }).db;
}

/** A database with `count` different sentences, each in two handoffs, and a model for the fake worker. */
function filled(settings: Settings, count: number, word: string): string {
  const db = open(settings);
  const sentences = Array.from({ length: count }, (_, index) => `The ${word} thing number ${index} needs a vector.`);
  addHandoff(db, { path: '/p/.seamless/handoffs/2026-01-01-a.md', lists: { work: sentences } });
  addHandoff(db, { path: '/p/.seamless/handoffs/2026-01-02-b.md', lists: { finding: sentences } });
  db.close();
  return hollowModel(settings);
}

function count(settings: Settings, table: 'vector' | 'lease'): number {
  const db = open(settings);
  const { n } = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
  db.close();
  return n;
}

/** Every vector lies under the hash of its own text: the fake worker marks the place the hash begins with. */
function assertOwnVectors(settings: Settings, expected: number): void {
  const db = open(settings);
  const rows = db.prepare('SELECT hash, value FROM vector').all() as { hash: string; value: Uint8Array }[];
  db.close();
  assert.equal(rows.length, expected);
  const strange = rows.filter(({ hash, value }) => new Float32Array(new Uint8Array(value).buffer).indexOf(1) !== Number.parseInt(hash.slice(0, 2), 16));
  assert.equal(strange.length, 0, `${strange.length} vectors of another text`);
}

describe('fillVectors', () => {
  test('fills every missing vector once and gives the lease back', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 300, 'quick');
    assert.equal(await client.fillVectors(settings, 20_000), 0);
    const { texts, pids } = workerLog(model);
    assert.equal(texts.length, 300);
    assert.equal(new Set(texts).size, 300);
    assert.equal(pids.length, 1);
    assert.equal(isAlive(pids[0]!), false);
    const db = open(settings);
    const rows = db.prepare('SELECT model, length(value) AS bytes, count(*) AS n FROM vector GROUP BY model, bytes').all();
    assert.deepEqual(rows.map((row) => ({ ...row })), [{ model: MODEL_ID, bytes: 1536, n: 300 }]);
    db.close();
    assertOwnVectors(settings, 300);
    assert.equal(count(settings, 'lease'), 0);

    assert.equal(await client.fillVectors(settings, 20_000), 0);
    assert.equal(workerLog(model).pids.length, 1, 'nothing missing starts no worker');
  });

  test('takes the latest sentences first', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 100, 'old');
    const db = open(settings);
    addHandoff(db, { path: '/p/.seamless/handoffs/2026-02-01-c.md', lists: { need: ['The newest sentence of all.'] } });
    db.close();
    await client.fillVectors(settings, 20_000);
    assert.equal(workerLog(model).texts[0], 'The newest sentence of all.');
  });

  test('goes on after the worker was killed in the middle', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 200, 'slow');
    const running = client.fillVectors(settings, 30_000);
    while (count(settings, 'vector') < 64) await setTimeout(20);
    process.kill(workerLog(model).pids[0]!, 'SIGKILL');
    const left = await running;
    const kept = count(settings, 'vector');
    assert.ok(kept >= 64 && kept < 200, `${kept} kept`);
    assert.equal(left, 200 - kept);
    assert.equal(count(settings, 'lease'), 0);

    assert.equal(await client.fillVectors(settings, 30_000), 0);
    assertOwnVectors(settings, 200);
    // At most the vectors on their way when it was killed are done twice.
    assert.ok(workerLog(model).texts.length <= 200 + 32);
  });

  test('goes on after the whole process was killed, once its lease has run out', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 200, 'slow');
    const program = `const { fillVectors } = await import(${JSON.stringify(clientFile)}); await fillVectors(${JSON.stringify(settings)}, 30000);`;
    const child = execFile(process.execPath, ['--input-type=module', '-e', program], () => {});
    while (count(settings, 'vector') < 32) await setTimeout(20);
    child.kill('SIGKILL');
    await setTimeout(500);
    assert.equal(isAlive(workerLog(model).pids[0]!), false, 'the worker ends with the process that started it');
    assert.equal(await client.fillVectors(settings, 30_000), undefined, 'the lease still holds');

    const db = open(settings);
    db.prepare('UPDATE lease SET until = ?').run(Date.now() - 1);
    db.close();
    assert.equal(await client.fillVectors(settings, 30_000), 0);
    assertOwnVectors(settings, 200);
  });

  test('gives no number while another process fills, so that a caller which repeats ends', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 5, 'quick');
    const db = open(settings);
    db.prepare("INSERT INTO lease VALUES ('vectors', 'someone', ?)").run(Date.now() + LEASE_MS);
    db.close();
    assert.equal(await client.fillVectors(settings, 20_000), undefined);
    assert.equal(await client.fillVectors(settings, 0), 5, 'without time it only counts');
    assert.equal(workerLog(model).pids.length, 0);
  });

  test('renews its lease while it works', async (t) => {
    const settings = settingsFor(scratch(t));
    filled(settings, 200, 'slow');
    const until = (): number => {
      const db = open(settings);
      const lease = db.prepare('SELECT until FROM lease').get() as { until: number };
      db.close();
      return lease.until;
    };
    const running = client.fillVectors(settings, 30_000);
    while (count(settings, 'vector') < 32) await setTimeout(20);
    const first = until();
    while (count(settings, 'vector') < 96) await setTimeout(20);
    assert.ok(until() > first);
    assert.equal(await running, 0);
  });

  test('keeps a batch while another process has the lock, and stores it afterwards', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 96, 'slow');
    const running = client.fillVectors(settings, 30_000);
    while (count(settings, 'vector') < 32) await setTimeout(20);
    const db = open(settings);
    db.exec('BEGIN IMMEDIATE');
    // Longer than one wait of the client.
    await setTimeout(1300);
    db.exec('COMMIT');
    db.close();
    assert.equal(await running, 0);
    assertOwnVectors(settings, 96);
    const { texts, pids } = workerLog(model);
    assert.equal(texts.length, 96, 'nothing is computed twice');
    assert.equal(pids.length, 1);
    assert.equal(count(settings, 'lease'), 0);
  });

  test('gives the lease back when the vectors cannot be stored', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 5, 'quick');
    const db = open(settings);
    db.exec("CREATE TRIGGER full BEFORE INSERT ON vector BEGIN SELECT RAISE(ABORT, 'no space'); END");
    db.close();
    assert.equal(await client.fillVectors(settings, 20_000), undefined);
    assert.equal(count(settings, 'lease'), 0);
    assert.equal(isAlive(workerLog(model).pids[0]!), false);
  });

  test('ignores a lease made before the clock went back', async (t) => {
    const settings = settingsFor(scratch(t));
    filled(settings, 5, 'quick');
    const db = open(settings);
    db.prepare("INSERT INTO lease VALUES ('vectors', 'someone', ?)").run(Date.now() + 10 * LEASE_MS);
    db.close();
    assert.equal(await client.fillVectors(settings, 20_000), 0);
  });

  test('lets only one of several processes work', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 200, 'slow');
    const program = `const { fillVectors } = await import(${JSON.stringify(clientFile)}); console.log(await fillVectors(${JSON.stringify(settings)}, 30000));`;
    const results = await Promise.all(
      Array.from({ length: 4 }, () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', program])),
    );
    // 0 from the one that worked, and from one that started when all was done.
    const answers = results.map(({ stdout }) => stdout.trim());
    assert.ok(answers.includes('0') && answers.every((answer) => answer === '0' || answer === 'undefined'), String(answers));
    const { texts, pids } = workerLog(model);
    assert.equal(pids.length, 1);
    assert.equal(texts.length, 200);
    assertOwnVectors(settings, 200);
  });

  test('holds no lock while the model runs', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 96, 'slow');
    const db = open(settings);
    db.exec('PRAGMA busy_timeout = 0');
    const running = client.fillVectors(settings, 30_000);
    let taken = 0;
    let refused = 0;
    let busy = true;
    void running.then(() => (busy = false));
    while (busy) {
      try {
        db.exec('BEGIN EXCLUSIVE');
        db.exec('COMMIT');
        taken++;
      } catch {
        refused++;
      }
      await setTimeout(5);
    }
    assert.equal(await running, 0);
    assert.equal(refused, 0, 'the client works in this thread, so only a lock kept over a wait could refuse');
    assert.ok(taken > 50, `${taken} times`);
    assert.equal(workerLog(model).texts.length, 96);
    db.close();
  });

  test('stops in time, keeps what is done and says how much is left', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 300, 'slow');
    const start = performance.now();
    const left = await client.fillVectors(settings, 1000);
    const took = performance.now() - start;
    assert.ok(took < 1800, `${took} ms`);
    assert.ok(left !== undefined && left > 0 && left < 300, String(left));
    assert.equal(count(settings, 'vector'), 300 - left);
    assert.equal(count(settings, 'lease'), 0);
    assert.equal(isAlive(workerLog(model).pids[0]!), false);
    assert.equal(await client.fillVectors(settings, 0), left, 'without time it only counts');
    assert.equal(workerLog(model).pids.length, 1);
  });

  test('leaves out a text the model cannot embed, though it is the latest, and does all others', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = filled(settings, 40, 'quick');
    const db = open(settings);
    addHandoff(db, { path: '/p/.seamless/handoffs/2026-02-01-c.md', lists: { need: ['This one is unfit.'] } });
    db.close();
    const reasons: string[] = [];
    assert.equal(await client.fillVectors(settings, 20_000, (reason) => reasons.push(reason)), 1);
    assertOwnVectors(settings, 40);
    assert.equal(count(settings, 'lease'), 0);
    const { texts, pids } = workerLog(model);
    assert.equal(texts[0], 'This one is unfit.');
    assert.equal(texts.length, 41, 'nothing is tried twice');
    assert.equal(pids.length, 1);

    assert.equal(await client.fillVectors(settings, 20_000), undefined, 'nothing new came of it');
    assertOwnVectors(settings, 40);
    assert.equal(count(settings, 'lease'), 0);
    assert.deepEqual(reasons, []);
  });

  test('keeps the good vectors of a batch in which the worker ended, says why, and does not repeat by itself', async (t) => {
    const settings = settingsFor(scratch(t));
    const db = open(settings);
    addHandoff(db, { path: '/p/.seamless/handoffs/2026-01-01-a.md', lists: { work: ['will crash', 'last but one', 'latest'] } });
    db.close();
    const model = hollowModel(settings);
    const reasons: string[] = [];
    const fill = (): Promise<number | undefined> => client.fillVectors(settings, 20_000, (reason) => reasons.push(reason));
    assert.equal(await fill(), 1);
    assertOwnVectors(settings, 2);
    assert.equal(count(settings, 'lease'), 0);
    assert.equal(workerLog(model).pids.length, 1);
    assert.equal(await fill(), undefined);
    assert.deepEqual(reasons, ['other', 'other']);
  });

  test('is undefined without a model', async (t) => {
    const settings = settingsFor(scratch(t));
    filled(settings, 5, 'quick');
    rmSync(join(settings.dataDir!, 'model'), { recursive: true });
    assert.equal(await client.fillVectors(settings, 1000), undefined);
    assert.equal(await client.fillVectors(settingsFor(scratch(t), { SEAMLESS_MEMORY: 'off' }), 1000), undefined);
  });

  test('is undefined without a database', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = hollowModel(settings);
    mkdirSync(join(settings.dataDir!, DATABASE_FILE));
    assert.notEqual(openStore(settings).state, 'open');
    assert.equal(await client.fillVectors(settings, 1000), undefined);
    assert.equal(await client.fillVectors(settings, 0), undefined);
    assert.equal(workerLog(model).pids.length, 0);
  });
});

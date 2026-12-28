import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openStore } from '../../src/store/store.ts';
import { clientWithFakeWorker, hollowModel, isAlive, logged, scratch, settingsFor, workerLog, type Client } from './helpers.ts';

const bin = scratch({ after });
let client: Client;
before(async () => {
  ({ client } = await clientWithFakeWorker(bin));
});

/** Where the fake worker puts the 1 for a text. */
const place = (text: string): number => createHash('sha256').update(text).digest()[0]!;

describe('embed', () => {
  test('returns one vector per text, in order, whatever the text holds', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = hollowModel(settings);
    const texts = ['one', 'two\nlines', '', 'separator \u2028 and \u2029', 'quote " and \\', '\ud800 alone', 'x'.repeat(300_000), 'one'];
    const vectors = await client.embed(settings, texts, 10_000);
    assert.deepEqual(vectors?.map((vector) => vector.indexOf(1)), texts.map(place));
    assert.deepEqual(vectors?.map((vector) => vector.length), texts.map(() => 384));
    assert.deepEqual(workerLog(model).texts, texts);
  });

  test('gives the worker no text as an argument and leaves no process behind', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = hollowModel(settings);
    await client.embed(settings, ['a private sentence'], 10_000);
    const { pids, args } = workerLog(model);
    assert.equal(pids.length, 1);
    assert.equal(args[0]!.length, 3);
    assert.doesNotMatch(args[0]!.join(' '), /sentence/);
    assert.equal(isAlive(pids[0]!), false);
  });

  test('ends a worker that does not answer in time', async (t) => {
    const settings = settingsFor(scratch(t));
    const model = hollowModel(settings);
    const start = performance.now();
    assert.equal(await client.embed(settings, ['one', 'hang'], 700), undefined);
    const took = performance.now() - start;
    assert.ok(took >= 650 && took < 1500, `${took} ms`);
    const { pids } = workerLog(model);
    assert.equal(pids.length, 1);
    assert.equal(isAlive(pids[0]!), false);
  });

  test('returns undefined at once when the worker ends early or is not there', async (t) => {
    const settings = settingsFor(scratch(t));
    hollowModel(settings);
    const start = performance.now();
    assert.equal(await client.embed(settings, ['one', 'crash'], 30_000), undefined);
    const lonely = scratch(t);
    const alone = (await clientWithFakeWorker(lonely)).client;
    rmSync(join(lonely, 'worker.js'));
    assert.equal(await alone.embed(settings, ['one'], 30_000), undefined);
    assert.ok(performance.now() - start < 5000);
  });

  test('logs why a worker ended, telling files that are not the pinned ones apart, and nothing else', async (t) => {
    const settings = settingsFor(scratch(t));
    hollowModel(settings);
    const store = openStore(settings);
    if (store.state === 'open') store.db.close();
    const embed = (text: string, timeoutMs: number): Promise<Float32Array[] | undefined> =>
      client.embed(settings, [text], timeoutMs);
    assert.equal(await embed('hang', 500), undefined);
    assert.equal(await embed('unfit', 30_000), undefined, 'a text without a vector');
    assert.equal((await embed('one', 30_000))?.length, 1);
    assert.deepEqual(logged(settings), []);
    assert.equal(await embed('forged secret', 30_000), undefined);
    assert.equal(await embed('crash secret', 30_000), undefined);
    const lines = logged(settings);
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /not the pinned one/);
    assert.match(lines[1]!, /ended before it was done/);
    assert.doesNotMatch(lines.join(), /secret/);
  });

  test('starts nothing without a whole model, without time, without texts, or when off', async (t) => {
    const home = scratch(t);
    const settings = settingsFor(home);
    assert.equal(await client.embed(settings, ['one'], 1000), undefined);
    let model = hollowModel(settings, 1000);
    assert.equal(await client.embed(settings, ['one'], 1000), undefined);
    model = hollowModel(settings);
    assert.equal(await client.embed(settings, ['one'], 0), undefined);
    assert.equal(await client.embed(settingsFor(home, { SEAMLESS_MEMORY: 'off' }), ['one'], 1000), undefined);
    assert.deepEqual(await client.embed(settings, [], 1000), []);
    assert.deepEqual(workerLog(model).pids, []);
  });
});

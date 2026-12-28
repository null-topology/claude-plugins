/**
 * The bundles with the real model. Skipped unless SEAMLESS_TEST_DATA_DIR names a data directory whose
 * model/ holds both files. SEAMLESS_TEST_REFERENCE names a directory with texts.json, an array of
 * texts, and vectors.bin, their vectors by another runtime as 32-bit floats.
 */

import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { bundleClient, isAlive, scratch, settingsFor, type Client } from './helpers.ts';

const DATA = process.env['SEAMLESS_TEST_DATA_DIR'];
const REFERENCE = process.env['SEAMLESS_TEST_REFERENCE'];
const SENTENCES = Array.from({ length: 33 }, (_, index) => `The payment worker number ${index} loses a charge when the payment provider times out.`);

const dot = (a: Float32Array, b: Float32Array): number => a.reduce((sum, value, index) => sum + value * b[index]!, 0);

describe('with the real model', { skip: !DATA }, () => {
  const dist = scratch({ after });
  let client: Client;
  let clientFile: string;
  before(async () => {
    const { bundle } = (await import(new URL('../../scripts/build.mjs', import.meta.url).href)) as { bundle: (outdir: string) => Promise<unknown> };
    await bundle(dist);
    clientFile = await bundleClient(dist);
    client = (await import(clientFile)) as Client;
  });
  const settings = settingsFor('/nowhere', { SEAMLESS_DATA_DIR: DATA ?? '/nowhere' });

  test('close in meaning is close in vectors of length 1, and a text has the same one in any company', async () => {
    const [charge, refund, garden] = (await client.embed(
      settings,
      ['Retry a failed charge.', 'Repeat a payment that did not go through.', 'Water the tomatoes in the morning.'],
      30_000,
    ))!;
    assert.ok(dot(charge!, refund!) > dot(charge!, garden!) + 0.05);
    assert.ok(Math.abs(dot(charge!, charge!) - 1) < 1e-5);
    assert.deepEqual((await client.embed(settings, ['Retry a failed charge.'], 30_000))![0], charge);
  });

  test('a cold process embeds 33 sentences in under 2 seconds', async (t) => {
    const times: number[] = [];
    for (let round = 0; round < 7; round++) {
      const start = performance.now();
      assert.equal((await client.embed(settings, SENTENCES, 30_000))?.length, 33);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    t.diagnostic(`33 sentences: ${times.map(Math.round).join(', ')} ms`);
    assert.ok(times[3]! < 2000, `${times[3]} ms`);
  });

  test('is stopped in the middle of its work, by its time and by the death of its caller', async (t) => {
    const home = scratch(t);
    // A worker.js that notes its process and then is the real one.
    const noted = scratch(t);
    const file = await bundleClient(noted);
    symlinkSync(join(dist, 'ort.wasm.br'), join(noted, 'ort.wasm.br'));
    const pids = join(home, 'pids');
    writeFileSync(
      join(noted, 'worker.js'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n'); await import(${JSON.stringify(join(dist, 'worker.js'))});`,
    );
    const many = Array.from({ length: 5000 }, (_, index) => SENTENCES[index % 33]!);
    const start = performance.now();
    assert.equal(await ((await import(file)) as Client).embed(settings, many, 1000), undefined);
    assert.ok(performance.now() - start < 1500);

    const program = `const { embed } = await import(${JSON.stringify(file)}); await embed(${JSON.stringify(settings)}, Array(5000).fill(${JSON.stringify(SENTENCES[0])}), 60000);`;
    const caller = execFile(process.execPath, ['--input-type=module', '-e', program], () => {});
    await setTimeout(1500);
    caller.kill('SIGKILL');
    await setTimeout(1000);
    const started = readFileSync(pids, 'utf8').trim().split('\n').map(Number);
    assert.equal(started.length, 2);
    assert.deepEqual(started.map(isAlive), [false, false]);
  });

  test('works without a network and never tries one', (t) => {
    const log = join(scratch(t), 'network');
    const program = `const { embed } = await import(${JSON.stringify(clientFile)}); console.log((await embed(${JSON.stringify(settings)}, ['one'], 30000))?.length);`;
    const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: `--import ${new URL('./no-network.mjs', import.meta.url).href}`, NETWORK_LOG: log },
    });
    assert.deepEqual({ stdout, stderr, tried: existsSync(log) }, { stdout: '1\n', stderr: '', tried: false });
  });

  test('gives the vectors of the reference', { skip: !REFERENCE }, async (t) => {
    const texts = JSON.parse(readFileSync(join(REFERENCE!, 'texts.json'), 'utf8')) as string[];
    const bytes = new Uint8Array(readFileSync(join(REFERENCE!, 'vectors.bin')));
    const reference = new Float32Array(bytes.buffer);
    assert.equal(reference.length, texts.length * 384);
    const vectors = (await client.embed(settings, texts, 600_000))!;
    const closeness = vectors.map((vector, index) => dot(vector, reference.subarray(index * 384, (index + 1) * 384)));
    const order = closeness.map((_, index) => index).sort((a, b) => closeness[a]! - closeness[b]!);
    t.diagnostic(`${texts.length} texts, least ${closeness[order[0]!]}, median ${closeness[order[order.length >> 1]!]}`);
    // The reference was made in batches, where the vector of a text depends a little on its neighbours.
    const misses = order.filter((index) => !(closeness[index]! >= 0.993));
    // Numbers only: the texts may be private.
    for (const index of misses.slice(0, 20)) t.diagnostic(`miss: text ${index}, ${texts[index]!.length} characters, ${closeness[index]}`);
    assert.equal(misses.length, 0, `${misses.length} texts below 0.993`);
  });
});

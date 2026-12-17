import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BackendError } from '../../src/broker/backend.ts';
import type { BwLaunch } from '../../src/broker/bw-binary.ts';
import { BW_MESSAGES, childEnv, EXIT_DRAIN_MS, failureFor, KEPT_ENV, MAX_STDERR_BYTES, parseEnvelope, runBw, type BwOutcome } from '../../src/broker/bw-runner.ts';
import { alive, FAKE_BW, FAKE_KEY, fakeBw, waitForStarts, type FakeBw } from './fake-bw-helpers.ts';

let bw: FakeBw;

beforeEach(() => {
  bw = fakeBw('bw-runner-');
});

afterEach(() => {
  bw.cleanup();
});

const soon = (ms = 10_000): number => Date.now() + ms;

describe('the fake bw', () => {
  test('is an executable Node script', () => {
    // Executable by owner, group and others; the write bits follow the checkout's umask.
    assert.equal(statSync(FAKE_BW).mode & 0o111, 0o111);
    assert.deepEqual(bw.launch, { runtime: process.execPath, prefix: [realpathSync(FAKE_BW)], bw: FAKE_BW, real: realpathSync(FAKE_BW) });
  });
});

describe('childEnv', () => {
  const base = {
    PATH: '/usr/bin',
    HOME: '/home/someone',
    TMPDIR: '/tmp/x',
    LANG: 'en_US.UTF-8',
    HTTPS_PROXY: 'http://proxy.example.test:3128',
    NODE_OPTIONS: '--require /evil.js',
    BW_SESSION: 'inherited-key',
    BW_CLEANEXIT: 'true',
    BW_RESPONSE: 'true',
    BITWARDENCLI_APPDATA_DIR: '/home/someone/.config/Bitwarden CLI',
    BITWARDENCLI_CONNECTOR_X: 'x',
    SECRET_X: 'not-for-bw',
  };

  test('keeps only the listed names and sets BW_NOINTERACTION; BITWARDENCLI_APPDATA_DIR is passed on only when the broker has it', () => {
    assert.deepEqual(childEnv(base, {}), {
      PATH: '/usr/bin',
      HOME: '/home/someone',
      TMPDIR: '/tmp/x',
      LANG: 'en_US.UTF-8',
      HTTPS_PROXY: 'http://proxy.example.test:3128',
      BITWARDENCLI_APPDATA_DIR: '/home/someone/.config/Bitwarden CLI',
      BW_NOINTERACTION: 'true',
    });
    const { BITWARDENCLI_APPDATA_DIR: _dir, ...without } = base;
    const env = childEnv(without, {});
    assert.equal('BITWARDENCLI_APPDATA_DIR' in env, false, 'the bridge sets no bw data directory of its own');
    assert.deepEqual(Object.keys(env).sort(), ['BW_NOINTERACTION', 'HOME', 'HTTPS_PROXY', 'LANG', 'PATH', 'TMPDIR']);
    for (const name of KEPT_ENV as readonly string[]) assert.ok(!name.startsWith('BW') && name !== 'NODE_OPTIONS', name);
    assert.deepEqual((KEPT_ENV as readonly string[]).filter((name) => name.startsWith('BITWARDENCLI_')), ['BITWARDENCLI_APPDATA_DIR']);
  });

  test('XDG_CONFIG_HOME is passed on when the broker has it: bw on Linux keeps its data under it', () => {
    const env = childEnv({ ...base, XDG_CONFIG_HOME: '/home/someone/.cfg' }, {});
    assert.equal(env['XDG_CONFIG_HOME'], '/home/someone/.cfg');
    assert.equal('XDG_CONFIG_HOME' in childEnv(base, {}), false);
  });

  test("a key goes into BW_SESSION, the broker's own BW_SESSION never; an interactive call has no BW_NOINTERACTION", () => {
    assert.equal(childEnv(base, { key: FAKE_KEY })['BW_SESSION'], FAKE_KEY);
    assert.equal('BW_SESSION' in childEnv(base, {}), false);
    const unlock = childEnv(base, { interactive: true });
    assert.equal('BW_NOINTERACTION' in unlock, false);
    assert.equal('BW_SESSION' in unlock, false);
  });
});

describe('the environment a bw child gets', () => {
  /** A stand-in bw that prints the two variables this test looks at; the values are invented. */
  const printer: BwLaunch = {
    runtime: process.execPath,
    prefix: ['-e', 'process.stdout.write(JSON.stringify({ dir: process.env.BITWARDENCLI_APPDATA_DIR ?? null, session: process.env.BW_SESSION ?? null }))'],
    bw: process.execPath,
    real: process.execPath,
  };
  const seen = async (base: Record<string, string>, key?: string): Promise<unknown> => {
    const outcome = await runBw(printer, base, { args: [], key, deadline: soon() });
    assert.equal(outcome.kind, 'exit');
    return JSON.parse(outcome.kind === 'exit' ? outcome.stdout : 'null');
  };

  test("has BITWARDENCLI_APPDATA_DIR exactly when the broker's environment has it, and BW_SESSION only from the broker's key", async () => {
    const dir = join(bw.root, 'user-bw-dir');
    const home = { PATH: '/usr/bin:/bin', HOME: join(bw.root, 'home'), BW_SESSION: 'inherited-key' };
    assert.deepEqual(await seen(home), { dir: null, session: null });
    assert.deepEqual(await seen({ ...home, BITWARDENCLI_APPDATA_DIR: dir }), { dir, session: null });
    assert.deepEqual(await seen({ ...home, BITWARDENCLI_APPDATA_DIR: dir }, FAKE_KEY), { dir, session: FAKE_KEY });
    assert.deepEqual(await seen(home, FAKE_KEY), { dir: null, session: FAKE_KEY });
  });
});

describe('runBw', () => {
  test('passes the arguments after the prefix, the key only in the environment, stdin closed; returns the exit code and both streams', async () => {
    bw.scenario({ 'list items': { stdout: 'out text', stderr: 'err text', exit: 3, requireKey: FAKE_KEY } });
    const outcome = await runBw(bw.launch, bw.env, { args: ['list', 'items', '--response'], key: FAKE_KEY, deadline: soon() });
    assert.deepEqual(outcome, { kind: 'exit', code: 3, stdout: 'out text', stderr: 'err text' });
    const [start] = bw.starts();
    assert.deepEqual(start?.argv, ['list', 'items', '--response']);
    assert.equal(start?.hasKey, true);
    assert.equal(start?.stdinNull, true);
    assert.ok(!(start?.argv ?? []).some((a) => a.includes(FAKE_KEY)));
    assert.deepEqual(start?.envNames, ['BITWARDENCLI_APPDATA_DIR', 'BW_NOINTERACTION', 'BW_SESSION', 'HOME', 'LANG', 'PATH', 'TMPDIR']);
  });

  test('a child past its deadline is stopped and reaped; a later run works', async () => {
    bw.scenario({ status: [{ sleepMs: 5000, stdout: 'late' }, { stdout: 'ok' }] });
    const started = Date.now();
    assert.deepEqual(await runBw(bw.launch, bw.env, { args: ['status'], deadline: Date.now() + 200 }), { kind: 'timeout' });
    assert.ok(Date.now() - started < 4000);
    const [first] = bw.starts();
    assert.ok(first !== undefined);
    assert.equal(alive(first.pid), false, 'reaped');
    assert.deepEqual(await runBw(bw.launch, bw.env, { args: ['status'], deadline: soon() }), { kind: 'exit', code: 0, stdout: 'ok', stderr: '' });
  });

  test('a deadline already past starts no child', async () => {
    bw.scenario({ status: { stdout: 'ok' } });
    assert.deepEqual(await runBw(bw.launch, bw.env, { args: ['status'], deadline: Date.now() - 1 }), { kind: 'timeout' });
    assert.deepEqual(bw.records(), []);
  });

  test('a child that ignores SIGTERM is killed after the grace; the call settles once it is reaped', async () => {
    bw.scenario({ status: { sleepMs: 10_000, ignoreTerm: true } });
    const deadline = Date.now() + 1000;
    const outcome = await runBw(bw.launch, bw.env, { args: ['status'], deadline }, { killGraceMs: 300 });
    assert.deepEqual(outcome, { kind: 'timeout' });
    assert.ok(Date.now() >= deadline + 300, 'not before the grace');
    const [start] = bw.starts();
    assert.ok(start !== undefined);
    assert.equal(alive(start.pid), false, 'reaped');
    assert.equal(bw.records().filter((r) => r.event === 'end').length, 0, 'killed, not ended');
  });

  test('an abort while the child runs stops it and answers aborted once it is reaped', async () => {
    bw.scenario({ sync: { sleepMs: 10_000 } });
    const controller = new AbortController();
    const running = runBw(bw.launch, bw.env, { args: ['sync'], deadline: soon(), signal: controller.signal });
    await waitForStarts(bw);
    controller.abort();
    assert.deepEqual(await running, { kind: 'aborted' });
    assert.equal(alive(bw.starts()[0]?.pid ?? 0), false);
  });

  test('a signal already aborted starts no child', async () => {
    bw.scenario({ sync: { stdout: 'x' } });
    assert.deepEqual(await runBw(bw.launch, bw.env, { args: ['sync'], deadline: soon(), signal: AbortSignal.abort() }), { kind: 'aborted' });
    assert.deepEqual(bw.records(), []);
  });

  test('stderr keeps at most MAX_STDERR_BYTES, also of a chunk that crosses the limit', async () => {
    // Two writes of 35,000 bytes, apart in time, so they arrive as two chunks.
    const script = "process.stderr.write('a'.repeat(35000)); setTimeout(() => process.stderr.write('b'.repeat(35000)), 100);";
    const outcome = await runBw({ runtime: process.execPath, prefix: ['-e', script], bw: process.execPath, real: process.execPath }, bw.env, { args: [], deadline: soon() });
    assert.equal(outcome.kind, 'exit');
    const stderr = outcome.kind === 'exit' ? outcome.stderr : '';
    assert.equal(MAX_STDERR_BYTES, 65_536);
    assert.equal(Buffer.byteLength(stderr), MAX_STDERR_BYTES);
    assert.equal(stderr, 'a'.repeat(35000) + 'b'.repeat(MAX_STDERR_BYTES - 35000));
  });

  test('stdout over the cap fails with too_large and the child is killed', async () => {
    bw.scenario({ 'list items': { stdout: 'x'.repeat(4096), sleepMs: 0 } });
    const outcome = await runBw(bw.launch, bw.env, { args: ['list', 'items'], deadline: soon() }, { maxStdoutBytes: 1024 });
    assert.deepEqual(outcome, { kind: 'failed', reason: 'too_large' });
    assert.equal(alive(bw.starts()[0]?.pid ?? 0), false);
  });

  /**
   * A stand-in bw that starts a process holding its stdout and stderr for `holdMs`, writes that
   * process's pid to a file, prints `out`, and then either exits or (with `stay`) ignores
   * SIGTERM and keeps running.
   */
  function pipeHolder(holdMs: number, stay: boolean): { launch: BwLaunch; heldPid: () => number } {
    const pidFile = join(bw.root, 'held.pid');
    const script = [
      "const { spawn } = require('node:child_process');",
      `const held = spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${holdMs})'], { stdio: ['ignore', 'inherit', 'inherit'] });`,
      'held.unref();',
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(held.pid));`,
      "process.stdout.write('out');",
      stay ? "process.on('SIGTERM', () => {}); setTimeout(() => {}, 10000);" : '',
    ].join('\n');
    return {
      launch: { runtime: process.execPath, prefix: ['-e', script], bw: process.execPath, real: process.execPath },
      heldPid: () => Number(readFileSync(pidFile, 'utf8')),
    };
  }

  test('a bw that exits while another process holds its pipes settles at its exit with what it printed', { timeout: 10_000 }, async () => {
    const { launch, heldPid } = pipeHolder(4000, false);
    const started = Date.now();
    try {
      const outcome = await runBw(launch, bw.env, { args: [], deadline: soon() });
      assert.deepEqual(outcome, { kind: 'exit', code: 0, stdout: 'out', stderr: '' });
      assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
      assert.equal(EXIT_DRAIN_MS, 200);
    } finally {
      process.kill(heldPid(), 'SIGKILL');
    }
  });

  test('a bw stopped at its deadline while another process holds its pipes settles within deadline, grace and drain', { timeout: 10_000 }, async () => {
    const { launch, heldPid } = pipeHolder(4000, true);
    const deadline = Date.now() + 500;
    try {
      const outcome = await runBw(launch, bw.env, { args: [], deadline }, { killGraceMs: 300 });
      assert.deepEqual(outcome, { kind: 'timeout' });
      const late = Date.now() - (deadline + 300 + EXIT_DRAIN_MS);
      assert.ok(late < 300, `settled ${late} ms after deadline, grace and drain`);
    } finally {
      process.kill(heldPid(), 'SIGKILL');
    }
  });

  test('a missing runtime fails with spawn, settled exactly once', async () => {
    let settled = 0;
    const outcome = await runBw({ runtime: `${bw.root}/no-such-node`, prefix: [], bw: 'bw', real: 'bw' }, bw.env, { args: ['status'], deadline: soon() }).then((o: BwOutcome) => {
      settled++;
      return o;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(outcome, { kind: 'failed', reason: 'spawn' });
    assert.equal(settled, 1);
  });
});

describe('parseEnvelope', () => {
  test('a success with data, a failure with a message, anything else undefined', () => {
    assert.deepEqual(parseEnvelope('{"success":true,"data":{"object":"string","data":"x"}}'), { success: true, data: { object: 'string', data: 'x' } });
    assert.deepEqual(parseEnvelope('{"success":false,"message":"Not found."}'), { success: false, message: 'Not found.' });
    for (const text of ['', 'not json', 'null', '[]', '"x"', '{"success":false}', '{"success":"true","data":1}']) assert.equal(parseEnvelope(text), undefined, text);
  });
});

describe('failureFor', () => {
  const hints = { login: 'LOGIN COMMAND' };
  const samples: readonly [string, string][] = [
    ['Not found.', 'not_found'],
    ['More than one result was found. Try getting a specific object by `id` instead. The following objects were found:\n0000\n1111', 'ambiguous'],
    ['You are not logged in.', 'not_logged_in'],
    ['Vault is locked.', 'locked'],
    ['Premium status is required to use this feature.', 'no_permission'],
    ['No TOTP available for this login.', 'not_found'],
    ["Couldn't generate TOTP code.", 'internal'],
    ['Access to this item type is restricted by organizational policy.', 'no_permission'],
  ];

  test('every known bw message maps to its code and a fixed text', () => {
    assert.equal(samples.length, BW_MESSAGES.length);
    for (const [message, code] of samples) {
      const err = failureFor(message, hints);
      assert.ok(err instanceof BackendError);
      assert.equal(err.code, code, message);
      assert.ok(!err.message.includes('0000'), message);
    }
    assert.equal(failureFor('You are not logged in.', hints).message, 'LOGIN COMMAND');
  });

  test('an unknown message is internal with a fixed text that does not repeat it', () => {
    const err = failureFor('Something about user@example.test went wrong', hints);
    assert.equal(err.code, 'internal');
    assert.ok(!err.message.includes('example.test'));
    assert.equal(err.message, failureFor('another', hints).message);
  });
});

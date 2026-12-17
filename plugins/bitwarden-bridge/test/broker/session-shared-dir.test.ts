/**
 * One broker serves every session of the user, and a session's hooks can compute another shared
 * directory than the broker's own environment gives (another XDG_STATE_HOME or HOME). The broker
 * therefore writes and removes a session's marker in the shared directory the session's
 * SessionStart recorded in session.json, its own only as a fallback, and removes each marker from
 * the directory it was written in.
 */

import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markTicket, readMarker } from '../../src/coexist/markers.ts';
import { markerPath, sharedDir } from '../../src/coexist/paths.ts';
import { brokerSocketPath } from '../../src/mcp/broker-client.ts';
import { BRIDGE_NAME as BRIDGE, resolveStateDir, sessionInfoPath, TICKET_PREFIX } from '../../src/paths.ts';
import { encodeAck, parseResponse } from '../../src/protocol.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';
import type { BrokerOptions } from '../../src/broker/service.ts';
import { TOKEN_VALUE } from './fixtures.ts';
import { call, harness, issue, redeemOpen, running, scriptedDialog, SESSION, waitFor, type Harness } from './harness.ts';

const v = PROTOCOL_VERSION;
const PLUGIN = fileURLToPath(new URL('../../', import.meta.url));
const HOOK = join(PLUGIN, 'dist', 'hook.js');
const TRAP = join(PLUGIN, 'bin', 'exit-trap.sh');

let h: Harness | undefined;

afterEach(() => h?.cleanup());

async function setup(over: Partial<BrokerOptions> = {}) {
  const w = scriptedDialog();
  h = harness({ dialog: w.dialog, attributionWaitMs: 200, recheckMs: 20, ...over });
  await h.start();
  return { h, w, path: h.options.socketPath };
}

/** Writes the session's session.json as given, as a SessionStart of some version would have. */
function record(stateDir: string, info: unknown): void {
  const file = sessionInfoPath(stateDir, SESSION);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(info));
}

/** Redeems `id` through an approved window and acknowledges the delivery. */
async function deliver(w: ReturnType<typeof scriptedDialog>, path: string, id: string): Promise<void> {
  const before = w.shown.length;
  const { socket, lines } = await redeemOpen(path, id);
  await waitFor('the window', () => w.shown.length === before + 1);
  w.shown[before]?.answer('approve');
  assert.deepEqual(parseResponse((await lines.next()) ?? '', 'redeem'), { ok: true, op: 'redeem', value: TOKEN_VALUE });
  socket.write(encodeAck('received'));
  socket.end(encodeAck('delivered'));
  await once(socket, 'close');
}

describe("the broker marks in the session's shared directory", () => {
  test("an approve marks in the directory the session recorded, not in the broker's own", async () => {
    const { h, w, path } = await setup();
    const recorded = join(h.stateDir, 'session-shared');
    record(h.stateDir, { cwd: '/work/site', sharedDir: recorded });
    const [id = ''] = await issue(path);
    running(h.stateDir, 'make deploy');
    await deliver(w, path, id);
    assert.deepEqual(readMarker(recorded, SESSION, BRIDGE), [id]);
    assert.equal(existsSync(markerPath(h.sharedDir, SESSION, BRIDGE)), false, "nothing in the broker's own directory");
    assert.deepEqual(await call(path, { v, op: 'release', session: SESSION, tickets: [id] }), {
      ok: true,
      op: 'release',
      results: [{ ticket: id, result: 'unmasked' }],
    });
    assert.equal(existsSync(markerPath(recorded, SESSION, BRIDGE)), false, 'release removes it there');
  });

  const FALLBACKS: [string, (stateDir: string) => unknown][] = [
    ['no session.json', () => undefined],
    ['no shared directory recorded (a session started before the update)', () => ({ cwd: '/work/site' })],
    ['a relative path', () => ({ cwd: '/work/site', sharedDir: 'session-shared' })],
    ['a path that is not normalized', (stateDir) => ({ cwd: '/work/site', sharedDir: `${stateDir}/x/../session-shared` })],
    ['a path with a trailing slash', (stateDir) => ({ cwd: '/work/site', sharedDir: `${join(stateDir, 'session-shared')}/` })],
    ['a value that is not a string', () => ({ cwd: '/work/site', sharedDir: 7 })],
  ];
  for (const [what, info] of FALLBACKS) {
    test(`${what}: the broker marks and unmarks in its own shared directory`, async () => {
      const { h, w, path } = await setup();
      const given = info(h.stateDir);
      if (given !== undefined) record(h.stateDir, given);
      const [id = ''] = await issue(path);
      running(h.stateDir, 'make deploy');
      await deliver(w, path, id);
      assert.deepEqual(readMarker(h.sharedDir, SESSION, BRIDGE), [id]);
      assert.equal(existsSync(markerPath(join(h.stateDir, 'session-shared'), SESSION, BRIDGE)), false);
      await call(path, { v, op: 'release', session: SESSION, tickets: [id] });
      assert.equal(existsSync(markerPath(h.sharedDir, SESSION, BRIDGE)), false);
    });
  }

  test('a marker written before the recorded directory changed is removed from its own directory at release', async () => {
    const { h, w, path } = await setup();
    const first = join(h.stateDir, 'shared-first');
    const second = join(h.stateDir, 'shared-second');
    record(h.stateDir, { cwd: '/work/site', sharedDir: first });
    const [a = '', b = ''] = await issue(path, { count: 2 });
    running(h.stateDir, 'make deploy');
    await deliver(w, path, a);
    // The session resumes in another environment: its SessionStart records another directory.
    record(h.stateDir, { cwd: '/work/site', sharedDir: second });
    await deliver(w, path, b);
    assert.deepEqual(readMarker(first, SESSION, BRIDGE), [a]);
    assert.deepEqual(readMarker(second, SESSION, BRIDGE), [b], 'the next marker goes to the new directory');
    await call(path, { v, op: 'release', session: SESSION, tickets: [a] });
    assert.equal(existsSync(markerPath(first, SESSION, BRIDGE)), false, 'removed from the directory it was written in');
    assert.deepEqual(readMarker(second, SESSION, BRIDGE), [b]);
    await call(path, { v, op: 'release', session: SESSION, tickets: [b] });
    assert.equal(existsSync(markerPath(second, SESSION, BRIDGE)), false);
  });

  test('end_session removes the markers from every directory the session recorded', async () => {
    const { h, w, path } = await setup();
    const first = join(h.stateDir, 'shared-first');
    const second = join(h.stateDir, 'shared-second');
    record(h.stateDir, { cwd: '/work/site', sharedDir: first });
    const [a = '', b = ''] = await issue(path, { count: 2 });
    running(h.stateDir, 'make deploy');
    await deliver(w, path, a);
    record(h.stateDir, { cwd: '/work/site', sharedDir: second });
    await deliver(w, path, b);
    assert.deepEqual([readMarker(first, SESSION, BRIDGE), readMarker(second, SESSION, BRIDGE)], [[a], [b]]);
    assert.deepEqual(await call(path, { v, op: 'end_session', session: SESSION }), { ok: true, op: 'end_session' });
    assert.equal(existsSync(markerPath(first, SESSION, BRIDGE)), false, 'the earlier directory');
    assert.equal(existsSync(markerPath(second, SESSION, BRIDGE)), false, 'the current directory');
  });

  test('release of ids the broker never knew (a restart) unmarks in the recorded directory', async () => {
    const { h, path } = await setup();
    const recorded = join(h.stateDir, 'session-shared');
    record(h.stateDir, { cwd: '/work/site', sharedDir: recorded });
    markTicket(recorded, SESSION, BRIDGE, `${TICKET_PREFIX}zzzzzzzzzzzzzzzz`);
    assert.deepEqual(await call(path, { v, op: 'release', session: SESSION, tickets: [`${TICKET_PREFIX}zzzzzzzzzzzzzzzz`] }), {
      ok: true,
      op: 'release',
      results: [{ ticket: `${TICKET_PREFIX}zzzzzzzzzzzzzzzz`, result: 'unknown' }],
    });
    assert.equal(existsSync(markerPath(recorded, SESSION, BRIDGE)), false);
  });
});

interface Run {
  status: number | null;
  stdout: string;
}

/** Runs dist/hook.js without blocking this process, which hosts the broker the hook asks. */
function hook(env: Record<string, string>, input: object): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: { PATH: process.env['PATH'] ?? '', TMPDIR: tmpdir(), ...env } });
    let stdout = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.on('close', (status: number | null) => resolve({ status, stdout }));
    child.stdin.end(JSON.stringify(input));
  });
}

describe('one broker, sessions with different shared directories', () => {
  test("a session whose XDG_STATE_HOME differs from the broker's gets its output masked and [exit N]", async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'bw-shared-env-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const xdgBroker = join(root, 'xdg-broker');
    const xdgSession = join(root, 'xdg-session');
    const { h, w, path } = await setup({ sharedDir: sharedDir({ XDG_STATE_HOME: xdgBroker, HOME: root }) });
    const env = { CLAUDE_PLUGIN_DATA: h.stateDir, XDG_STATE_HOME: xdgSession, HOME: root };
    // The session reaches the same broker: the socket depends on the state directory only.
    assert.equal(brokerSocketPath(resolveStateDir(env), env), path);
    assert.notEqual(sharedDir(env), h.sharedDir);

    const started = await hook(env, { hook_event_name: 'SessionStart', session_id: SESSION, source: 'startup', cwd: '/work/site' });
    assert.equal(started.status, 0);
    const [id = ''] = await issue(path);
    running(h.stateDir, `T="$(bw-bridge redeem ${id})" && cat config`);
    await deliver(w, path, id);

    const masked = await hook(env, {
      hook_event_name: 'PostToolUse',
      session_id: SESSION,
      tool_name: 'Bash',
      tool_input: { command: 'cat config' },
      tool_response: { stdout: `token=${TOKEN_VALUE}`, stderr: '', interrupted: false, isImage: false },
    });
    const trap = spawnSync('sh', ['-c', '. "$1"; echo out; exit 3', 'exit-trap', TRAP], {
      env: { PATH: process.env['PATH'] ?? '', CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_SECRET_BRIDGES_DIR: sharedDir(env) },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.deepEqual(
      {
        hook: masked.stdout.includes(`token=<masked ticket=${id}>`) && !masked.stdout.includes(TOKEN_VALUE),
        trap: { status: trap.status, stdout: trap.stdout },
      },
      { hook: true, trap: { status: 0, stdout: 'out\n\n[exit 3]\n' } },
      "the session's hook masks and its trap reports the failure",
    );
    assert.deepEqual(readMarker(sharedDir(env), SESSION, BRIDGE), [id]);
    assert.equal(existsSync(markerPath(h.sharedDir, SESSION, BRIDGE)), false);
  });
});

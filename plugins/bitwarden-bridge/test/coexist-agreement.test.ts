/**
 * The agreement with 1password-bridge, run against real files of the other bridge. The fixtures
 * in test/fixtures/op-bridge-0.3.0/ are bin/exit-trap.sh and dist/hook.js of the tag
 * 1password-bridge/v0.3.0, byte for byte (`git show 1password-bridge/v0.3.0:<path>`); that
 * version knows nothing of the shared directory. For 1password-bridge 0.4.0 a stand-in broker
 * answers the frozen `mask` request; its hook runs the same maskChain as this plugin, since the
 * shared files are identical in both plugins (coexist-drift.test.ts).
 *
 * No real password manager runs: the brokers are this plugin's broker with a fake backend and
 * stand-ins that replace a synthetic value.
 */

import { after, describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { probe } from '../src/broker/service.ts';
import { CHAIN_BUDGET_MS, maskChain } from '../src/coexist/chain.ts';
import { markTicket } from '../src/coexist/markers.ts';
import { markerDir, markerPath, sharedDir } from '../src/coexist/paths.ts';
import { socketAsk } from '../src/coexist/peer.ts';
import { readEntry, writeEntry, type BridgeEntry } from '../src/coexist/registry.ts';
import { postToolUse } from '../src/hooks/post-tool-use.ts';
import { BRIDGE_NAME, MAX_SOCKET_PATH_BYTES, socketPath, TICKET_PREFIX } from '../src/paths.ts';
import { encodeAck, MAX_OUTPUT_BYTES, parseResponse } from '../src/protocol.ts';
import { PROTOCOL_VERSION } from '../src/version.ts';
import { TOKEN_VALUE } from './broker/fixtures.ts';
import { harness, issue, redeemOpen, running, scriptedDialog, waitFor } from './broker/harness.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TRAP = join(ROOT, 'bin', 'exit-trap.sh');
const HOOK = join(ROOT, 'dist', 'hook.js');
const BROKER = join(ROOT, 'dist', 'broker.js');
const OLD = fileURLToPath(new URL('./fixtures/op-bridge-0.3.0/', import.meta.url));
const OLD_TRAP = join(OLD, 'exit-trap.sh');
const OLD_HOOK = join(OLD, 'dist', 'hook.js');

const SESSION = 'session-0000-test';
const OP_TICKET = 'tkt_aaaaaaaaaaaaaaaa';
const BW_TICKET = `${TICKET_PREFIX}bbbbbbbbbbbbbbbb`;
/** A synthetic value of the other bridge, long enough to be masked. */
const OP_VALUE = 'synthetic-onepassword-side-value';
const UID = process.getuid?.() ?? 0;

const roots: string[] = [];
function scratch(prefix = 'bw-agree-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function installed(shell: string): boolean {
  return spawnSync('sh', ['-c', `command -v ${shell}`]).status === 0;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Sources `traps` in order, the way the env file does, then runs `script` in `shell`. */
function runShell(shell: string, traps: readonly string[], script: string, env: Record<string, string>, before = ''): Run {
  const sources = traps.map((_, i) => `. "$${i + 1}";`).join(' ');
  const result = spawnSync(shell, ['-c', `${before}\n${sources} ${script}`, 'agreement-test', ...traps], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

interface TrapBox {
  shared: string;
  opState: string;
  env: Record<string, string>;
}

function trapBox(): TrapBox {
  const root = scratch('bw-agree-trap-');
  const shared = join(root, 'shared');
  const opState = join(root, 'op-state');
  return { shared, opState, env: { CLAUDE_SECRET_BRIDGES_DIR: shared, OP_BRIDGE_STATE_DIR: opState, CLAUDE_CODE_SESSION_ID: SESSION } };
}

/** The 0.3.0 marker, `<state>/sessions/<id>/masked`; its parent directories are made first. */
function legacyMarker(b: TrapBox): void {
  const dir = join(b.opState, 'sessions', SESSION);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'masked'), `${OP_TICKET}\n`);
}

type Markers = 'none' | 'legacy' | 'bitwarden' | 'both-new' | 'legacy-and-bitwarden';
const MARKERS: readonly Markers[] = ['none', 'legacy', 'bitwarden', 'both-new', 'legacy-and-bitwarden'];

function plant(b: TrapBox, markers: Markers): void {
  if (markers === 'legacy' || markers === 'legacy-and-bitwarden') legacyMarker(b);
  if (markers === 'bitwarden' || markers === 'both-new' || markers === 'legacy-and-bitwarden') markTicket(b.shared, SESSION, BRIDGE_NAME, BW_TICKET);
  if (markers === 'both-new') markTicket(b.shared, SESSION, '1password-bridge', OP_TICKET);
}

const ORDERS = [
  { name: '0.3.0 then shared', traps: [OLD_TRAP, TRAP], last: 'shared' },
  { name: 'shared then 0.3.0', traps: [TRAP, OLD_TRAP], last: '0.3.0' },
] as const;

const COMMANDS = [
  { name: 'false', script: "printf 'out\\n'; false", status: 1 },
  { name: 'exit 3', script: "printf 'out\\n'; exit 3", status: 3 },
  { name: 'set -e; false; echo after', script: "set -e; printf 'out\\n'; false; echo after", status: 1 },
] as const;

function turned(status: number): Run {
  return { status: 0, stdout: `out\n\n[exit ${status}]\n`, stderr: '' };
}
function kept(status: number): Run {
  return { status, stdout: 'out\n', stderr: '' };
}

/** Whether the trap set last sees a marker: the shared trap sees every one, the 0.3.0 trap only its own. */
function seen(last: 'shared' | '0.3.0', markers: Markers): boolean {
  if (markers === 'none') return false;
  return last === 'shared' || markers === 'legacy' || markers === 'legacy-and-bitwarden';
}

describe('the two exit traps in one shell', () => {
  for (const shell of ['sh', 'zsh']) {
    const skip = installed(shell) ? false : `${shell} is not installed`;
    for (const order of ORDERS) {
      for (const markers of MARKERS) {
        for (const command of COMMANDS) {
          test(`${shell}, ${order.name}, markers ${markers}, ${command.name}`, { skip }, () => {
            const b = trapBox();
            plant(b, markers);
            const expected = seen(order.last, markers) ? turned(command.status) : kept(command.status);
            assert.deepEqual(runShell(shell, order.traps, command.script, b.env), expected);
          });
        }
      }

      test(`${shell}, ${order.name}: a Bitwarden marker the command itself creates`, { skip }, () => {
        const b = trapBox();
        const script = `printf 'out\\n'; mkdir -p "$CLAUDE_SECRET_BRIDGES_DIR/sessions/$CLAUDE_CODE_SESSION_ID/masked" && touch "$CLAUDE_SECRET_BRIDGES_DIR/sessions/$CLAUDE_CODE_SESSION_ID/masked/${BRIDGE_NAME}"; false`;
        assert.deepEqual(runShell(shell, order.traps, script, b.env), order.last === 'shared' ? turned(1) : kept(1));
      });

      test(`${shell}, ${order.name}: a 0.3.0 marker the command itself creates`, { skip }, () => {
        const b = trapBox();
        const script = `printf 'out\\n'; mkdir -p "$OP_BRIDGE_STATE_DIR/sessions/$CLAUDE_CODE_SESSION_ID" && touch "$OP_BRIDGE_STATE_DIR/sessions/$CLAUDE_CODE_SESSION_ID/masked"; false`;
        assert.deepEqual(runShell(shell, order.traps, script, b.env), turned(1));
      });

      test(`${shell}, ${order.name}: an ls function and alias defined before the traps do not count as a marker`, { skip }, () => {
        const before = "ls() { echo listed; }\nalias ls='ls --color=always'";
        const none = trapBox();
        assert.deepEqual(runShell(shell, order.traps, "printf 'out\\n'; false", none.env, before), kept(1));
        const marked = trapBox();
        plant(marked, 'legacy-and-bitwarden');
        assert.deepEqual(runShell(shell, order.traps, "printf 'out\\n'; false", marked.env, before), turned(1));
      });

      test(`${shell}, ${order.name}: a command that sets PATH=/nonexistent and fails still gets [exit N] with a marker it sees`, { skip }, () => {
        const b = trapBox();
        plant(b, 'legacy-and-bitwarden');
        assert.deepEqual(runShell(shell, order.traps, "printf 'out\\n'; PATH=/nonexistent; false", b.env), turned(1));
        const bitwardenOnly = trapBox();
        plant(bitwardenOnly, 'bitwarden');
        const expected = order.last === 'shared' ? turned(1) : kept(1);
        assert.deepEqual(runShell(shell, order.traps, "printf 'out\\n'; PATH=/nonexistent; false", bitwardenOnly.env), expected);
      });
    }
  }
});

/** A 0700 directory for a stand-in socket. */
function privateDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

/** Replaces `value` with `label` in every string of `output`. */
function replaceDeep(output: unknown, value: string, label: string): unknown {
  if (typeof output === 'string') return output.split(value).join(label);
  if (Array.isArray(output)) return output.map((v) => replaceDeep(v, value, label));
  if (output !== null && typeof output === 'object') {
    return Object.fromEntries(Object.entries(output).map(([k, v]) => [k, replaceDeep(v, value, label)]));
  }
  return output;
}

interface StandIn {
  requests: Record<string, unknown>[];
  stop(): Promise<void>;
}

/**
 * A stand-in 1password-bridge broker of protocol `v`: answers the frozen `mask` shape, replacing
 * OP_VALUE with the label of the first ticket it is asked about.
 */
async function standIn(path: string, v: number, known: readonly string[]): Promise<StandIn> {
  const requests: Record<string, unknown>[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const req = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>;
      requests.push(req);
      const tickets = (req['tickets'] as string[] | undefined) ?? [];
      const missing = tickets.filter((t) => !known.includes(t));
      if (req['v'] !== v || req['op'] !== 'mask') {
        socket.end(`${JSON.stringify({ ok: false, code: 'internal', message: 'stand-in: unexpected request' })}\n`);
        return;
      }
      if (missing.length > 0) {
        socket.end(`${JSON.stringify({ ok: true, op: 'mask', known: false, changed: false, output: null, missing })}\n`);
        return;
      }
      const output = replaceDeep(req['output'], OP_VALUE, `<masked ticket=${tickets[0] ?? ''}>`);
      const changed = JSON.stringify(output) !== JSON.stringify(req['output']);
      socket.end(`${JSON.stringify({ ok: true, op: 'mask', known: true, changed, output: changed ? output : null, missing: [] })}\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  return {
    requests,
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Runs a hook bundle with `input` on stdin; async, so stand-in brokers of this process can answer. */
async function runNode(script: string, input: object, env: Record<string, string>): Promise<Run> {
  const child = spawn(process.execPath, [script], { env: { PATH: process.env['PATH'] ?? '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (s: string) => (stdout += s));
  child.stderr.on('data', (s: string) => (stderr += s));
  child.stdin.end(JSON.stringify(input));
  const [code] = (await once(child, 'close')) as [number | null];
  return { status: code, stdout, stderr };
}

function bashOutput(stdout: string): Record<string, unknown> {
  return { stdout, stderr: '', interrupted: false, isImage: false };
}

function postToolUseInput(stdout: string): Record<string, unknown> {
  return { hook_event_name: 'PostToolUse', session_id: SESSION, tool_name: 'Bash', tool_input: { command: 'cat config' }, tool_response: bashOutput(stdout) };
}

describe('the real 0.3.0 PostToolUse hook beside the Bitwarden hook', () => {
  test('0.3.0 masks its value through its protocol 3 broker; the Bitwarden hook, with no marker of its own, returns no rewrite', { timeout: 30_000 }, async () => {
    const root = scratch();
    const home = join(root, 'home');
    const opState = join(root, 'op-state');
    const bwState = join(root, 'bw-state');
    const socket = join(privateDir(join(opState, 'run')), 'broker-v3.sock');
    assert.ok(Buffer.byteLength(socket) <= MAX_SOCKET_PATH_BYTES, 'the socket 0.3.0 computes is the one under its state directory');
    const broker = await standIn(socket, 3, [OP_TICKET]);
    try {
      mkdirSync(join(opState, 'sessions', SESSION), { recursive: true });
      writeFileSync(join(opState, 'sessions', SESSION, 'masked'), `${OP_TICKET}\n`);
      const input = postToolUseInput(`token=${OP_VALUE}\n`);
      const env = { HOME: home, TMPDIR: tmpdir() };

      const old = await runNode(OLD_HOOK, input, { ...env, CLAUDE_PLUGIN_DATA: opState });
      assert.equal(old.status, 0, old.stderr);
      assert.deepEqual(JSON.parse(old.stdout), {
        hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: bashOutput(`token=<masked ticket=${OP_TICKET}>\n`) },
      });
      assert.deepEqual(
        broker.requests.map((r) => [r['v'], r['op'], r['session'], r['tickets']]),
        [[3, 'mask', SESSION, [OP_TICKET]]],
      );

      // Whichever hook finishes last, the 0.3.0 rewrite stands: this one returns none.
      const bw = await runNode(HOOK, input, { ...env, CLAUDE_PLUGIN_DATA: bwState, CLAUDE_PLUGIN_ROOT: ROOT, OP_BRIDGE_STATE_DIR: opState });
      assert.equal(bw.status, 0, bw.stderr);
      assert.equal(bw.stdout, '');
      assert.equal(broker.requests.length, 1, 'the Bitwarden hook asked no broker');
    } finally {
      await broker.stop();
    }
  });
});

describe('two new brokers', () => {
  test('each hook masks both values; a stopped 1password-bridge broker withholds, naming it; no markers give no rewrite', { timeout: 30_000 }, async (t: TestContext) => {
    const w = scriptedDialog();
    const h = harness({ dialog: w.dialog, attributionWaitMs: 200, recheckMs: 20 });
    t.after(() => h.cleanup());
    await h.start();
    const path = h.options.socketPath;

    // The Bitwarden value is armed through the broker's own flow: issue, redeem, approve, deliver.
    const [id = ''] = await issue(path);
    running(h.stateDir, `T="$(bw-bridge redeem ${id})" && curl`);
    const { socket, lines } = await redeemOpen(path, id);
    await waitFor('the window', () => w.shown.length === 1);
    w.shown[0]?.answer('approve');
    assert.deepEqual(parseResponse((await lines.next()) ?? '', 'redeem'), { ok: true, op: 'redeem', value: TOKEN_VALUE });
    socket.write(encodeAck('received'));
    socket.end(encodeAck('delivered'));
    await once(socket, 'close');
    const shared = h.sharedDir;
    assert.ok(existsSync(markerPath(shared, 'session-0000-test', BRIDGE_NAME)), 'the broker wrote its marker');

    const opSocket = join(privateDir(join(scratch('bw-agree-op-'), 'run')), 'broker-v4.sock');
    const op = await standIn(opSocket, 4, [OP_TICKET]);
    let opStopped = false;
    t.after(async () => {
      if (!opStopped) await op.stop();
    });
    const bwEntry: BridgeEntry = { bridge: BRIDGE_NAME, socket: path, v: PROTOCOL_VERSION, ticket_prefix: TICKET_PREFIX };
    const opEntry: BridgeEntry = { bridge: '1password-bridge', socket: opSocket, v: 4, ticket_prefix: 'tkt_' };
    writeEntry(shared, SESSION, bwEntry);
    writeEntry(shared, SESSION, opEntry);
    markTicket(shared, SESSION, '1password-bridge', OP_TICKET);

    const response = bashOutput(`bw=${TOKEN_VALUE} op=${OP_VALUE}\n`);
    const hookCtx = (session: string) => ({
      input: { ...postToolUseInput(''), session_id: session, tool_response: response },
      stateDir: join(scratch('bw-agree-hooks-'), 'state'),
      sharedDir: shared,
      self: bwEntry,
      pluginRoot: ROOT,
      env: {},
    });
    const both = bashOutput(`bw=<masked ticket=${id}> op=<masked ticket=${OP_TICKET}>\n`);

    assert.deepEqual(await postToolUse(hookCtx(SESSION)), { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: both } });
    // The other bridge's hook runs the same chain with itself as self: the same output.
    const theirs = await maskChain({
      shared,
      session: SESSION,
      self: opEntry,
      output: response,
      ask: socketAsk(MAX_OUTPUT_BYTES),
      deadline: Date.now() + CHAIN_BUDGET_MS,
      now: Date.now,
    });
    assert.deepEqual(theirs, { kind: 'masked', output: both });
    assert.ok(op.requests.every((r) => r['v'] === 4 && r['op'] === 'mask'));

    await op.stop();
    opStopped = true;
    const withheld = await postToolUse(hookCtx(SESSION));
    const text = JSON.stringify(withheld);
    assert.ok(text.includes('1password-bridge') && text.includes(OP_TICKET), text);
    assert.ok(!text.includes(TOKEN_VALUE) && !text.includes(OP_VALUE), text);

    // Another session of the same bridges, with no markers: no rewrite at all.
    writeEntry(shared, 'session-1111-test', bwEntry);
    writeEntry(shared, 'session-1111-test', opEntry);
    assert.equal(existsSync(markerDir(shared, 'session-1111-test')), false);
    assert.equal(await postToolUse(hookCtx('session-1111-test')), undefined);
  });
});

describe('both SessionStart hooks into one env file', () => {
  for (const first of ['0.3.0', 'bitwarden'] as const) {
    const last = first === '0.3.0' ? 'bitwarden' : '0.3.0';
    test(`${first} first, ${last} last: the trap set last decides a failure; bw-bridge redeem answers peer_outdated`, { timeout: 30_000 }, async () => {
      const root = scratch();
      const home = join(root, 'home');
      const envFile = join(root, 'claude-env.sh');
      const opData = join(root, 'op-data');
      const bwData = join(root, 'bw-data');
      // 0.3.0 sources <its plugin root>/bin/exit-trap.sh: a copy of its bin/ holding the fixture trap.
      const opRoot = join(root, 'op-root');
      mkdirSync(join(opRoot, 'bin'), { recursive: true });
      copyFileSync(OLD_TRAP, join(opRoot, 'bin', 'exit-trap.sh'));
      const input = { hook_event_name: 'SessionStart', session_id: SESSION, source: 'startup', cwd: root };
      const common = { HOME: home, TMPDIR: tmpdir(), CLAUDE_ENV_FILE: envFile };
      const runOld = () => runNode(OLD_HOOK, input, { ...common, CLAUDE_PLUGIN_DATA: opData, CLAUDE_PLUGIN_ROOT: opRoot });
      const runNew = () => runNode(HOOK, input, { ...common, CLAUDE_PLUGIN_DATA: bwData, CLAUDE_PLUGIN_ROOT: ROOT });
      for (const run of first === '0.3.0' ? [runOld, runNew] : [runNew, runOld]) {
        const r = await run();
        assert.equal(r.status, 0, r.stderr);
      }
      const lines = readFileSync(envFile, 'utf8').split('\n');
      assert.ok(lines.some((l) => l.startsWith('export OP_BRIDGE_STATE_DIR=')), lines.join('\n'));
      assert.ok(lines.some((l) => l.startsWith('export BW_BRIDGE_STATE_DIR=')), lines.join('\n'));
      const shared = sharedDir({ HOME: home });
      assert.deepEqual(readEntry(shared, SESSION, BRIDGE_NAME)?.bridge, BRIDGE_NAME);
      assert.equal(readEntry(shared, SESSION, '1password-bridge'), undefined, '0.3.0 registers nothing');

      const shellEnv = { HOME: home, CLAUDE_CODE_SESSION_ID: SESSION };
      const redeem = runShell('sh', [envFile], `v="$(bw-bridge redeem ${BW_TICKET})"; echo "rc=$?"`, shellEnv);
      assert.equal(redeem.stdout, 'rc=28\n');
      assert.match(redeem.stderr, /^bw-bridge: peer_outdated: 1password-bridge is active in this session in a version older than 0\.4\.0/);

      markTicket(shared, SESSION, BRIDGE_NAME, BW_TICKET);
      const failed = runShell('sh', [envFile], 'false', shellEnv);
      if (last === 'bitwarden') assert.deepEqual(failed, { status: 0, stdout: '\n[exit 1]\n', stderr: '' });
      else assert.deepEqual(failed, { status: 1, stdout: '', stderr: '' });
    });
  }

  for (const length of ['short', 'long'] as const) {
    test(`the registry entry SessionStart writes names the socket the broker binds (${length} state directory)`, { timeout: 30_000 }, async (t: TestContext) => {
      const root = scratch();
      // A short TMPDIR keeps the fallback socket path under the length limit.
      const tmp = mkdtempSync(join(tmpdir(), 'bwa-'));
      roots.push(tmp);
      const home = join(root, 'home');
      const bwData = length === 'short' ? join(root, 'bw') : join(root, 'l'.repeat(MAX_SOCKET_PATH_BYTES));
      const env = { HOME: home, TMPDIR: tmp, CLAUDE_PLUGIN_DATA: bwData, CLAUDE_PLUGIN_ROOT: ROOT };
      const start = await runNode(HOOK, { hook_event_name: 'SessionStart', session_id: SESSION, source: 'startup' }, env);
      assert.equal(start.status, 0, start.stderr);
      const entry = readEntry(sharedDir({ HOME: home }), SESSION, BRIDGE_NAME);
      assert.ok(entry !== undefined);
      assert.equal(entry.socket, socketPath(bwData, UID, tmp, undefined));
      assert.equal(entry.socket.startsWith(length === 'short' ? bwData : tmp), true, entry.socket);

      const broker: ChildProcess = spawn(process.execPath, [BROKER], { env: { PATH: process.env['PATH'] ?? '', ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
      t.after(() => {
        if (broker.exitCode === null && broker.signalCode === null) broker.kill('SIGKILL');
      });
      const deadline = Date.now() + 10_000;
      while (!(await probe(entry.socket, 500))) {
        if (Date.now() > deadline || broker.exitCode !== null) assert.fail('the broker did not answer on the registered socket');
        await sleep(50);
      }
      broker.kill('SIGTERM');
      await once(broker, 'close');
    });
  }
});

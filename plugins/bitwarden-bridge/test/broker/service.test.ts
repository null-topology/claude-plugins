import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Answer, Approval, Dialog } from '../../src/broker/dialog.ts';
import { BackendError, type FieldTarget } from '../../src/broker/backend.ts';
import {
  brokerLogPath,
  failureOf,
  idleWindowMs,
  MAX_BROKER_LOG_BYTES,
  openBrokerLog,
  startBroker,
  type Broker,
  type BrokerOptions,
} from '../../src/broker/service.ts';
import { encodeAck, encodeLine, MAX_LINE_BYTES, parseResponse, readLine, type FailureCode, type Request, type Response } from '../../src/protocol.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';
import { ACCOUNT, ACCOUNT_LABEL, fakeBackend, ITEM_REF, TOKEN_REF, TOKEN_VALUE } from './fixtures.ts';
import { call, harness, issue, redeemOpen, redeemRequest, running, scriptedDialog, SESSION, waitFor, type Harness } from './harness.ts';

const STATUS: Request = { v: PROTOCOL_VERSION, op: 'status' };
const FIELDS: Request = { v: PROTOCOL_VERSION, op: 'fields', ref: ITEM_REF };

let dir: string;
let path: string;
let servers: Server[];
let clients: Socket[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'op-svc-'));
  path = join(dir, 'run', `broker-v${PROTOCOL_VERSION}.sock`);
  servers = [];
  clients = [];
});

afterEach(async () => {
  // A request left unanswered by a failing test would keep its server from closing.
  for (const client of clients) client.destroy();
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  rmSync(dir, { recursive: true, force: true });
});

function fakeDialog(answers: Answer[], onAsk: () => void = () => {}): Dialog & { asked: Approval[] } {
  const asked: Approval[] = [];
  return {
    asked,
    async ask(a) {
      asked.push(a);
      onAsk();
      return answers.shift() ?? 'deny';
    },
    close() {},
  };
}

function setup(over: Partial<BrokerOptions> = {}) {
  const backend = fakeBackend();
  const events: string[] = [];
  const dialog = fakeDialog(['approve'], () => events.push(`window after ${backend.calls.length} calls`));
  const exits: number[] = [];
  let exited!: (code: number) => void;
  const exitedOnce = new Promise<number>((resolve) => (exited = resolve));
  const logs: unknown[] = [];
  const options: BrokerOptions = {
    socketPath: path,
    stateDir: dirname(dirname(path)),
    sharedDir: join(dirname(dirname(path)), 'shared'),
    backend,
    dialog,
    idleMs: 60_000,
    exit: (code) => {
      exits.push(code);
      exited(code);
    },
    log: (event, detail) => logs.push({ event, ...detail }),
    watchMs: 20,
    probeTimeoutMs: 200,
    ...over,
  };
  return { backend, dialog, events, exits, exitedOnce, logs, options };
}

async function start(options: BrokerOptions): Promise<Broker | null> {
  const broker = await startBroker(options);
  if (broker !== null) servers.push(broker.server);
  return broker;
}

function send(req: Request, socketPath = path, maxBytes = MAX_LINE_BYTES): Promise<Response | null> {
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(socketPath, () => {
      socket.write(encodeLine(req));
      readLine(socket, maxBytes).then((line) => {
        socket.destroy();
        resolve(line === null ? null : parseResponse(line, req.op));
      }, reject);
    });
    clients.push(socket);
    socket.on('error', reject);
  });
}

function failure(res: Response | null): string {
  assert.ok(res !== null && !res.ok, `expected a failure, got ${JSON.stringify(res)}`);
  return res.code;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('backend failures', () => {
  test('a backend error answers its own code and fixed text; any other error answers internal with a fixed text', () => {
    assert.deepEqual(failureOf(new BackendError('locked', 'The vault is locked.')), { code: 'locked', message: 'The vault is locked.' });
    const leaky = new Error('synthetic-api-token-value at /secret/path');
    const answer = failureOf(leaky);
    assert.equal(answer.code, 'internal');
    assert.ok(!answer.message.includes('synthetic') && !answer.message.includes('/secret'), answer.message);
  });
});

describe('fields and status', () => {
  test('fields lists metadata without values or a window', async () => {
    const s = setup();
    await start(s.options);
    const res = await send(FIELDS);
    assert.ok(res?.ok === true && res.op === 'fields');
    assert.equal(res.vault.name, 'My vault');
    assert.ok(res.fields.some((f) => f.label === 'api token'));
    assert.ok(!JSON.stringify(res).includes(TOKEN_VALUE));
    assert.equal(s.dialog.asked.length, 0);
    assert.deepEqual(s.backend.calls, [`describe ${ITEM_REF}`]);
  });

  test('status answers the account and the idle exit time; null while the backend holds none', async () => {
    const s = setup();
    await start(s.options);
    const before = await send(STATUS);
    assert.ok(before?.ok === true && before.op === 'status');
    assert.equal(before.account, null);
    await send(FIELDS);
    const after = await send(STATUS);
    assert.ok(after?.ok === true && after.op === 'status');
    assert.deepEqual(after.account, ACCOUNT);
    assert.ok(Date.parse(after.exitsAt) > Date.now() + 50_000);
  });

  test('search passes its query, vault, fields flag and an absolute deadline to the backend', async () => {
    const s = setup({ searchDeadlineMs: 1234 });
    await start(s.options);
    s.backend.searchResult = { results: [{ ref: ITEM_REF, vault: { id: null, name: 'My vault' }, item: { id: 'i', name: 'Deploy server', type: 'Login' } }], truncated: false };
    const before = Date.now();
    const res = await send({ v: PROTOCOL_VERSION, op: 'search', query: 'deploy', vault: '~', fields: true });
    assert.ok(res?.ok === true && res.op === 'search');
    assert.deepEqual(res.results, s.backend.searchResult.results);
    const p = s.backend.searches[0];
    assert.ok(p !== undefined);
    assert.equal(p.query, 'deploy');
    assert.equal(p.vault, '~');
    assert.equal(p.fields, true);
    assert.ok(p.deadline >= before + 1234 && p.deadline <= Date.now() + 1234, String(p.deadline));
  });

  test('a search answer over the line limit drops its last hits and is marked truncated', async () => {
    const s = setup();
    await start(s.options);
    const long = 'x'.repeat(190_000);
    s.backend.searchResult = {
      results: Array.from({ length: 8 }, (_, n) => ({
        ref: `bw://~/item-${n}`,
        vault: { id: null, name: 'My vault' },
        item: { id: `item-${n}`, name: `${long} ${n}`, type: 'Login' },
      })),
      truncated: false,
    };
    // Read past the limit, so an answer that outgrew it reaches the assertions below.
    const res = await send({ v: PROTOCOL_VERSION, op: 'search', query: 'xx' }, path, 4 * MAX_LINE_BYTES);
    assert.ok(res?.ok === true && res.op === 'search', JSON.stringify(res)?.slice(0, 200));
    assert.ok(res.results.length > 0 && res.results.length < 8, String(res.results.length));
    assert.deepEqual(
      res.results.map((hit) => hit.ref),
      s.backend.searchResult.results.slice(0, res.results.length).map((hit) => hit.ref),
      'the first hits are kept, the last ones dropped',
    );
    assert.equal(res.truncated, true);
    assert.ok(Buffer.byteLength(encodeLine(res)) <= MAX_LINE_BYTES);
  });

  test('the search log line has op, result, ms and hits, never the query', async () => {
    const s = setup();
    await start(s.options);
    s.backend.searchResult = { results: [{ ref: ITEM_REF, vault: { id: null, name: 'My vault' }, item: { id: 'i', name: 'Deploy server', type: 'Login' } }], truncated: false };
    const query = 'quokka-query';
    const res = await send({ v: PROTOCOL_VERSION, op: 'search', query, fields: true });
    assert.equal(res?.ok, true);
    const line = s.logs.find((l) => (l as { event?: string; op?: string }).event === 'request' && (l as { op?: string }).op === 'search') as
      | Record<string, unknown>
      | undefined;
    assert.ok(line !== undefined, JSON.stringify(s.logs));
    assert.equal(line['result'], 'ok');
    assert.equal(line['hits'], 1);
    assert.equal(typeof line['ms'], 'number');
    assert.ok(!JSON.stringify(s.logs).toLowerCase().includes('quokka'), JSON.stringify(s.logs));
  });
});

describe('single instance', () => {
  test('a second broker exits while the first serves', async () => {
    const first = setup();
    assert.ok(await start(first.options));
    const second = setup();
    assert.equal(await start(second.options), null);
    assert.deepEqual(second.exits, [0]);
    assert.equal((await send(STATUS))?.ok, true);
    assert.deepEqual(first.exits, []);
  });

  test('three brokers started at once on a stale socket leave exactly one serving', async () => {
    mkdirSync(dirname(path), { recursive: true });
    const script = `require('net').createServer().listen(${JSON.stringify(path)}, () => process.exit(0))`;
    assert.equal(spawnSync(process.execPath, ['-e', script]).status, 0);
    assert.ok(existsSync(path), 'a stale socket file nobody listens on');
    const setups = [setup(), setup(), setup()];
    const brokers = await Promise.all(setups.map((s) => start(s.options)));
    const answers = await Promise.all([send(STATUS), send(FIELDS), send(STATUS)]);
    assert.ok(answers.every((a) => a !== null), 'every request answered');
    await wait(200);
    const serving = brokers.filter((b, i) => b !== null && setups[i]?.exits.length === 0);
    assert.equal(serving.length, 1);
    assert.equal(serving[0]?.owns(), true);
    assert.equal((await send(STATUS))?.ok, true);
  });
});

describe('displacement', () => {
  test('a replaced socket path answers displaced, asks the backend nothing and exits without unlinking the new socket', async () => {
    const s = setup();
    const broker = await start(s.options);
    assert.ok(broker);
    const socket = connect(path);
    await new Promise((resolve) => socket.once('connect', resolve));
    unlinkSync(path);
    const replacement = createServer();
    servers.push(replacement);
    await new Promise<void>((resolve) => replacement.listen(path, resolve));
    const ino = statSync(path).ino;
    socket.write(encodeLine(FIELDS));
    const line = await readLine(socket);
    socket.destroy();
    assert.equal(failure(parseResponse(line as string, 'fields')), 'displaced');
    assert.equal(await s.exitedOnce, 0);
    assert.deepEqual(s.backend.calls.filter((c) => !c.startsWith('abort ')), [], 'no backend operation, no forget');
    assert.ok(s.backend.calls.includes('abort displaced'), 'the running bw child is stopped');
    assert.equal(broker.owns(), false);
    assert.ok(existsSync(path) && statSync(path).ino === ino, 'the new socket is left in place');
  });
});

describe('configuration and log', () => {
  test('idle window from BW_BRIDGE_IDLE_MINUTES, 60 minutes by default', () => {
    assert.equal(idleWindowMs('5'), 5 * 60_000);
    assert.equal(idleWindowMs('0.5'), 30_000);
    for (const bad of [undefined, '', ' ', '0', '-3', 'soon']) assert.equal(idleWindowMs(bad), 60 * 60_000, String(bad));
  });

  test('the log appends JSON lines 0600 and is cut back once over 1 MB at start', () => {
    const stateDir = join(dir, 'state');
    const log = openBrokerLog(stateDir);
    log('start', { result: 'listening' });
    const path = brokerLogPath(stateDir);
    const first = JSON.parse(readFileSync(path, 'utf8').trim()) as Record<string, unknown>;
    assert.equal(first['event'], 'start');
    assert.equal(first['result'], 'listening');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    writeFileSync(path, 'x'.repeat(MAX_BROKER_LOG_BYTES + 1));
    openBrokerLog(stateDir)('exit');
    assert.equal(readFileSync(path, 'utf8').split('\n').filter(Boolean).length, 1);
  });
});

describe('the Bitwarden backend behind the broker', () => {
  let h: Harness | undefined;
  afterEach(() => {
    h?.cleanup();
    h = undefined;
  });

  async function brokerWithWindow(over: Partial<BrokerOptions> = {}) {
    const w = scriptedDialog();
    h = harness({ dialog: w.dialog, attributionWaitMs: 200, recheckMs: 20, ...over });
    await h.start();
    return { h, w, path: h.options.socketPath };
  }

  function shownRows(approval: Approval): Record<string, string> {
    return Object.fromEntries(approval.rows.map(([label, value]) => [label, value]));
  }

  /** Opens a redeem of `id`, approves its window and returns the first answer, leaving the connection to the caller. */
  async function approved(b: Awaited<ReturnType<typeof brokerWithWindow>>, id: string) {
    running(b.h.stateDir, 'make deploy');
    const windows = b.w.shown.length;
    const c = await redeemOpen(b.path, id);
    await waitFor('the window', () => b.w.shown.length === windows + 1);
    b.w.shown.at(-1)?.answer('approve');
    const line = await c.lines.next();
    return { ...c, response: line === null ? null : parseResponse(line, 'redeem') };
  }

  test('issue fills the window details from the target, the account row from the issue-time snapshot', async () => {
    const b = await brokerWithWindow();
    const field = b.h.backend.fields.get(TOKEN_REF);
    assert.ok(field !== undefined);
    b.h.backend.fields.set(TOKEN_REF, {
      ...field,
      target: { ...field.target, vault: 'Acme (organization)', organizationId: 'org-1', folder: undefined, collections: ['Ops', 'Staging'], reprompt: true, itemType: 'Login' },
    });
    const [id = ''] = await issue(b.path);
    // Forgetting the key at the idle window between issue and redeem forgets the account; the window still shows the snapshot.
    b.h.backend.unlockedAs = undefined;
    running(b.h.stateDir, 'make deploy');
    const { socket } = await redeemOpen(b.path, id);
    await waitFor('the window', () => b.w.shown.length === 1);
    const shown = b.w.shown[0];
    assert.ok(shown !== undefined);
    assert.equal(shown.approval.title, 'Bitwarden Bridge');
    const rows = shownRows(shown.approval);
    assert.equal(rows['Account'], ACCOUNT_LABEL);
    assert.equal(rows['Vault'], 'Acme (organization)');
    assert.equal(rows['Folder'], undefined);
    assert.equal(rows['Collections'], 'Ops, Staging');
    assert.equal(rows['Item'], 'Deploy server · Login');
    assert.equal(rows['Master password re-prompt'], 'on');
    assert.equal(rows['Field'], 'fields/api token');
    assert.equal(rows['Type'], 'secret, masked in Bash output');
    assert.equal(rows['Ticket'], id);
    assert.equal(shown.approval.reason, 'deploy the staging site');
    assert.ok(!JSON.stringify(shown.approval).includes(TOKEN_VALUE));
    socket.destroy();
  });

  test('approve calls fetch with the issue-time target', async () => {
    const b = await brokerWithWindow();
    const issued = await call(b.path, { v: PROTOCOL_VERSION, op: 'issue_tickets', ref: TOKEN_REF, reason: 'deploy', count: 1, session: { id: SESSION }, agent: { id: 'main' } });
    assert.ok(issued !== null && issued.ok && issued.op === 'issue_tickets');
    const atIssue = structuredClone(b.h.backend.fields.get(TOKEN_REF)?.target);
    // The vault changes after issue: the approve still reads the field fixed at issue.
    const field = b.h.backend.fields.get(TOKEN_REF);
    assert.ok(field !== undefined && atIssue !== undefined);
    b.h.backend.fields.set(TOKEN_REF, { ...field, target: { ...field.target, item: 'Renamed server' } });
    const fetched: FieldTarget[] = [];
    b.h.backend.onFetch = (t) => void fetched.push(structuredClone(t));
    const { socket, response } = await approved(b, issued.tickets[0] ?? '');
    assert.deepEqual(response, { ok: true, op: 'redeem', value: TOKEN_VALUE });
    assert.deepEqual(fetched, [atIssue]);
    assert.deepEqual(b.h.backend.calls.filter((c) => c.startsWith('fetch ') || c.startsWith('resolve ')), [`resolve ${TOKEN_REF}`, `fetch ${TOKEN_REF}`]);
    socket.write(encodeAck('received'));
    socket.end(encodeAck('delivered'));
  });

  for (const code of ['locked', 'timeout', 'not_logged_in', 'bw_missing', 'bw_too_old', 'busy'] as const satisfies readonly FailureCode[]) {
    test(`${code} at approve gives the ticket back: the answer is ${code} and a later redeem opens the window again`, async () => {
      const b = await brokerWithWindow();
      const [id = ''] = await issue(b.path);
      b.h.backend.onFetch = () => {
        throw new BackendError(code, `synthetic ${code} text.`);
      };
      const first = await approved(b, id);
      assert.deepEqual(first.response, { ok: false, code, message: `synthetic ${code} text.` });
      first.socket.destroy();
      b.h.backend.onFetch = undefined;
      const second = await approved(b, id);
      assert.deepEqual(second.response, { ok: true, op: 'redeem', value: TOKEN_VALUE });
      assert.equal(b.w.shown.length, 2);
      second.socket.destroy();
    });
  }

  for (const [code, answered] of [
    ['field_gone', 'field_gone'],
    ['not_found', 'field_gone'],
    ['no_permission', 'no_permission'],
  ] as const) {
    test(`${code} at approve voids the ticket and answers ${answered}`, async () => {
      const b = await brokerWithWindow();
      const [id = ''] = await issue(b.path);
      b.h.backend.onFetch = () => {
        throw new BackendError(code, `Synthetic ${code} text.`);
      };
      const first = await approved(b, id);
      assert.deepEqual(first.response, { ok: false, code: answered, message: `Synthetic ${code} text; the ticket is voided` });
      first.socket.destroy();
      const again = await call(b.path, redeemRequest(id));
      assert.ok(again !== null && !again.ok);
      assert.equal(again.code, 'voided');
      assert.equal(b.w.shown.length, 1, 'no second window');
      assert.deepEqual(await call(b.path, { v: PROTOCOL_VERSION, op: 'mask', session: SESSION, tickets: [], output: TOKEN_VALUE }), {
        ok: true,
        op: 'mask',
        known: false,
        changed: false,
        output: null,
        missing: [],
      });
    });
  }

  test('status returns the account, and null with none', async () => {
    const b = await brokerWithWindow();
    const none = await call(b.path, STATUS);
    assert.ok(none !== null && none.ok && none.op === 'status');
    assert.equal(none.account, null);
    b.h.backend.unlockedAs = { ...ACCOUNT };
    const some = await call(b.path, STATUS);
    assert.ok(some !== null && some.ok && some.op === 'status');
    assert.deepEqual(some.account, ACCOUNT);
  });

  test('idle with a live ticket: the key is forgotten once at the idle window, no shutdown, the broker keeps serving', { timeout: 2000 }, async () => {
    h = harness({ idleMs: 50 });
    const backend = h.backend;
    let idleLocked!: () => void;
    const firstIdle = new Promise<void>((resolve) => (idleLocked = resolve));
    backend.onForget = async (reason) => {
      if (reason === 'idle') idleLocked();
    };
    await h.start();
    await issue(h.options.socketPath);
    await firstIdle;
    assert.deepEqual(backend.calls.filter((c) => c.startsWith('forget ')), ['forget idle']);
    assert.deepEqual(h.exits, []);
    const res = await call(h.options.socketPath, STATUS);
    assert.ok(res !== null && res.ok && res.op === 'status');
    assert.equal(backend.calls.includes('forget shutdown'), false);
  });

  test('idle with no live work: the broker exits after one shutdown forget and never an idle forget', { timeout: 2000 }, async () => {
    h = harness({ idleMs: 50 });
    const backend = h.backend;
    let shutdownStarted!: () => void;
    const started = new Promise<void>((resolve) => (shutdownStarted = resolve));
    let finishLock!: () => void;
    const lockDone = new Promise<void>((resolve) => (finishLock = resolve));
    backend.onForget = (reason) => {
      if (reason === 'shutdown') shutdownStarted();
      return reason === 'shutdown' ? lockDone : Promise.resolve();
    };
    await h.start();
    await started;
    assert.deepEqual(h.exits, [], 'the exit waits for the shutdown forget');
    finishLock();
    await waitFor('the exit', () => h?.exits.length === 1, 1500);
    assert.deepEqual(h.exits, [0]);
    assert.deepEqual(backend.calls.filter((c) => c.startsWith('forget ')), ['forget shutdown']);
  });
});

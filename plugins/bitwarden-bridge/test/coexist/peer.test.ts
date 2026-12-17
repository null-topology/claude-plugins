import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMaskAnswer, socketAsk } from '../../src/coexist/peer.ts';
import type { BridgeEntry } from '../../src/coexist/registry.ts';
import { readLine } from '../../src/protocol.ts';

const SESSION = 'session-0000-test';
const TICKET = 'bwt_aaaaaaaaaaaaaaaa';
const ANSWER = { ok: true, op: 'mask', known: true, changed: false, output: {}, missing: [] };

const roots: string[] = [];
const servers: Server[] = [];
after(async () => {
  for (const s of servers) await new Promise<void>((resolve) => s.close(() => resolve()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface Peer {
  readonly entry: BridgeEntry;
  readonly dir: string;
  /** Every line the server received, and how many connections it saw open and close. */
  readonly received: string[];
  readonly stats: { connections: number; closed: number };
}

/** A Unix socket server in a fresh 0700 directory; `onLine` decides what it does with the request line. */
async function peer(onLine: (line: string, socket: Socket) => void, v = 7): Promise<Peer> {
  const dir = mkdtempSync(join(tmpdir(), 'coexist-peer-'));
  roots.push(dir);
  const path = join(dir, 'b.sock');
  const received: string[] = [];
  const stats = { connections: 0, closed: 0 };
  const server = createServer((socket) => {
    stats.connections++;
    socket.on('close', () => stats.closed++);
    socket.on('error', () => {});
    void readLine(socket, 1024 * 1024).then((line) => {
      if (line === null) return;
      received.push(line);
      onLine(line, socket);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  return { entry: { bridge: 'bitwarden-bridge', socket: path, v, ticket_prefix: 'bwt_' }, dir, received, stats };
}

async function waitFor(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

describe('parseMaskAnswer', () => {
  test('accepts a mask answer, also with extra keys', () => {
    assert.deepEqual(parseMaskAnswer(JSON.stringify(ANSWER)), { known: true, changed: false, output: {}, missing: [] });
    assert.deepEqual(parseMaskAnswer(JSON.stringify({ ...ANSWER, known: false, missing: [TICKET], extra: 1 })), {
      known: false,
      changed: false,
      output: {},
      missing: [TICKET],
    });
  });

  test('throws for a failure, another op, a wrong shape or invalid JSON', () => {
    const bad: unknown[] = [
      { ok: false, code: 'internal', message: 'x' },
      { ok: false, code: 'some_code_this_bridge_does_not_know', message: 'x' },
      { ...ANSWER, op: 'release' },
      { ok: true, op: 'mask', known: true, changed: false, missing: [] },
      { ...ANSWER, known: 'yes' },
      { ...ANSWER, changed: 1 },
      { ...ANSWER, missing: [1] },
      { ...ANSWER, missing: 'tkt' },
      [ANSWER],
      null,
    ];
    for (const value of bad) assert.throws(() => parseMaskAnswer(JSON.stringify(value)), Error, JSON.stringify(value));
    assert.throws(() => parseMaskAnswer('{"ok":'), SyntaxError);
  });
});

describe('socketAsk', () => {
  test('sends one mask request with the entry version and returns the parsed answer', async () => {
    const p = await peer((_line, socket) => socket.end(`${JSON.stringify({ ...ANSWER, changed: true, output: { stdout: 'm' } })}\n`));
    const answer = await socketAsk(1024 * 1024)(p.entry, SESSION, [TICKET], { stdout: 'x' }, 2000);
    assert.deepEqual(answer, { known: true, changed: true, output: { stdout: 'm' }, missing: [] });
    assert.deepEqual(
      p.received.map((line) => JSON.parse(line) as unknown),
      [{ v: 7, op: 'mask', session: SESSION, tickets: [TICKET], output: { stdout: 'x' } }],
    );
  });

  test('rejects when the server closes without a line', async () => {
    const p = await peer((_line, socket) => socket.end());
    await assert.rejects(socketAsk(1024 * 1024)(p.entry, SESSION, [TICKET], 'x', 2000), /closed the connection without an answer/);
  });

  test('rejects after the timeout when the server never answers, and closes the connection', async () => {
    const p = await peer(() => {});
    const started = Date.now();
    await assert.rejects(socketAsk(1024 * 1024)(p.entry, SESSION, [TICKET], 'x', 200), /did not answer within 200 ms/);
    assert.ok(Date.now() - started >= 190);
    await waitFor('the server to see the close', () => p.stats.closed === 1);
  });

  test('refuses a socket whose directory is open to others, without connecting', async () => {
    const p = await peer((_line, socket) => socket.end(`${JSON.stringify(ANSWER)}\n`));
    chmodSync(p.dir, 0o755);
    try {
      await assert.rejects(socketAsk(1024 * 1024)(p.entry, SESSION, [TICKET], 'x', 2000), /open to other users/);
      assert.equal(p.stats.connections, 0);
    } finally {
      chmodSync(p.dir, 0o700);
    }
  });

  test('a connect that completes after the timeout is rejected at the timeout and its socket destroyed', async () => {
    const p = await peer((_line, socket) => socket.end(`${JSON.stringify(ANSWER)}\n`));
    let late: Promise<Socket> | undefined;
    const slowConnect = (path: string): Promise<Socket> => {
      late = new Promise((resolve) => {
        setTimeout(() => {
          const s = connect(path);
          s.once('connect', () => resolve(s));
        }, 300);
      });
      return late;
    };
    const started = Date.now();
    await assert.rejects(socketAsk(1024 * 1024, slowConnect)(p.entry, SESSION, [TICKET], 'x', 100), /did not answer within 100 ms/);
    assert.ok(Date.now() - started < 290, 'rejected at the timeout, not at the connect');
    assert.ok(late !== undefined);
    await late;
    await waitFor('the server to see the late socket close', () => p.stats.connections === 1 && p.stats.closed === 1);
    assert.deepEqual(p.received, [], 'nothing written on the late socket');
  });

  test('a timeout of 0 rejects without connecting or writing', async () => {
    const p = await peer((_line, socket) => socket.end(`${JSON.stringify(ANSWER)}\n`));
    await assert.rejects(socketAsk(1024 * 1024)(p.entry, SESSION, [TICKET], 'x', 0), /did not answer within 0 ms/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(p.stats.connections, 0);
    assert.deepEqual(p.received, []);
  });

  test('each rejection carries a code for the hook log, never the answer text', async () => {
    const code = (err: unknown): unknown => (err as { code?: unknown }).code;
    const failing = await peer((_line, socket) => socket.end(`${JSON.stringify({ ok: false, code: 'displaced', message: 'near a value' })}\n`));
    await assert.rejects(socketAsk(1024 * 1024)(failing.entry, SESSION, [TICKET], 'x', 2000), (err) => code(err) === 'displaced' && !String(err).includes('near a value'));
    const shapeless = await peer((_line, socket) => socket.end('{"ok":true,"op":"mask"}\n'));
    await assert.rejects(socketAsk(1024 * 1024)(shapeless.entry, SESSION, [TICKET], 'x', 2000), (err) => code(err) === 'protocol');
    const garbled = await peer((_line, socket) => socket.end('not json\n'));
    await assert.rejects(socketAsk(1024 * 1024)(garbled.entry, SESSION, [TICKET], 'x', 2000), (err) => code(err) === 'protocol');
    const closing = await peer((_line, socket) => socket.end());
    await assert.rejects(socketAsk(1024 * 1024)(closing.entry, SESSION, [TICKET], 'x', 2000), (err) => code(err) === 'closed');
    const silent = await peer(() => {});
    await assert.rejects(socketAsk(1024 * 1024)(silent.entry, SESSION, [TICKET], 'x', 100), (err) => code(err) === 'timeout');
    await assert.rejects(socketAsk(1024 * 1024)(silent.entry, SESSION, [TICKET], 'x', 0), (err) => code(err) === 'timeout');
  });
});

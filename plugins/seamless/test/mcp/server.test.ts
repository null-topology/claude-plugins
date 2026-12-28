/** `dist/server.js` as Claude Code runs it: over stdio, with the SDK's own client. */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { DATABASE_FILE } from '../../src/store/schema.ts';
import { hollowModel, isAlive, workerLog } from '../model/helpers.ts';
import { all, openDatabase, put } from '../store/support.ts';
import { STILL_READING } from '../../src/mcp/answers.ts';
import { INSTRUCTIONS, TOOL_LIST } from '../../src/mcp/tools.ts';
import { buildServer, connect, networkAttempts, processesWith, serverEnvironment, until, type Session } from './built.ts';
import { HANDOFFS, Home, names } from './support.ts';

const APP = 'work/app';
const CALLS: readonly [string, Record<string, unknown>][] = [
  ['similar', { need: ['refund'] }],
  ['search', { query: 'refund' }],
  ['search', { status: 'active' }],
  ['history', { path: '/none.md' }],
  ['unfinished', {}],
];

const dist = await buildServer();

/** The rows of a query, on a connection of its own. */
function rows(home: Home, sql: string): Record<string, unknown>[] {
  const db = openDatabase(home.settings());
  try {
    return all(db, sql);
  } finally {
    db.close();
  }
}

/** Waits until the server has taken in what was there when it started. */
async function untilCaughtUp({ ask }: Session): Promise<void> {
  for (const end = Date.now() + 10_000; (await ask('unfinished')).includes(STILL_READING); ) {
    assert.ok(Date.now() < end, 'the server catches up');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Handoffs of the session's directory, each with two sentences, not stored. */
function many(home: Home, count: number, word = ''): void {
  for (let i = 0; i < count; i++) {
    home.write(APP, `2026-01-01-n${1000 + i}.md`, { task: `n${i}`, need: [`Refund ${i} ${word}.`], decision: [`Decided ${i} ${word}.`], body: 'Some text.\n'.repeat(60) });
  }
}

describe('the server', () => {
  test('offers its tools with the instructions, takes in what is new and answers', async () => {
    const home = new Home();
    home.write(APP, '2026-01-01-refund.md', { task: 'refund', status: 'active', need: ['Refund once.'] });
    const session = await connect(dist, home, serverEnvironment(home));
    assert.equal(session.client.getInstructions(), INSTRUCTIONS);
    assert.deepEqual((await session.client.listTools()).tools, TOOL_LIST);
    assert.equal(session.client.getServerVersion()?.name, 'seamless');
    await until(() => existsSync(join(home.path, 'data', DATABASE_FILE)) && rows(home, 'SELECT 1 FROM handoff').length === 1, 'the file is stored');
    assert.deepEqual(names((await session.ask('unfinished')).split('\n')), ['refund']);
    assert.match(await session.ask('search', {}), /^Wrong arguments: give at least one of/);
    await assert.rejects(session.client.callTool({ name: 'other' }), /Unknown tool other/);
    // The model was asked for, and no network was reached for it.
    await until(() => networkAttempts(home) !== '', 'the download is tried');
    assert.equal(networkAttempts(home), 'fetch\n');
    await until(() => rows(home, "SELECT 1 FROM meta WHERE key = 'model_attempt'").length === 1, 'the failure is noted');
    assert.match(await session.ask('similar', { need: ['Refund.'] }), /Compared by words only/);
    await session.close();
    assert.equal(statSync(join(home.path, 'data', DATABASE_FILE)).mode & 0o077, 0);
  });

  test('takes its settings from the environment of .mcp.json, where an empty variable counts as unset', async () => {
    const { mcpServers } = JSON.parse(readFileSync(new URL('../../.mcp.json', import.meta.url), 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    assert.deepEqual(Object.keys(mcpServers), ['seamless']);
    const { command, args, env } = mcpServers['seamless']!;
    assert.deepEqual([command, args], ['node', ['${CLAUDE_PLUGIN_ROOT}/dist/server.js']]);
    const variables = readFileSync(new URL('../../src/settings.ts', import.meta.url), 'utf8').matchAll(/env\['(\w+)'\]/g);
    const names = new Set([...variables].map(([, name]) => name!));
    // Claude Code sets CLAUDE_PROJECT_DIR for the server, but does not know it when it fills in these.
    assert.deepEqual(Object.keys(env).sort(), [...names].sort());
    for (const [name, value] of Object.entries(env)) assert.equal(value, `\${${name}:-}`);

    const home = new Home();
    home.write(APP, 'a.md', { task: 'a', status: 'active' });
    home.store([APP]);
    const empty = Object.fromEntries(['CLAUDE_PROJECT_DIR', ...names].map((name) => [name, '']));
    const session = await connect(dist, home, { ...serverEnvironment(home), ...empty, HOME: home.path, SEAMLESS_DATA_DIR: join(home.path, 'data') });
    // Without CLAUDE_PROJECT_DIR it is the current directory, here the home.
    assert.match(await session.ask('unfinished'), /^1 unfinished task: 1 own\./);
    await session.close();
  });

  test('starts in CLAUDE_PROJECT_DIR, takes in what a walk finds there, and says until then that it is at it', async () => {
    const home = new Home();
    home.write('work', 'a.md', { task: 'a', status: 'active' });
    home.store(['work']);
    home.write(`${APP}/deep/down`, 'b.md', { task: 'b', status: 'active' });
    const writer = openDatabase(home.settings());
    writer.exec('BEGIN IMMEDIATE');
    const waiting = await connect(dist, home, serverEnvironment(home));
    for (const [tool, args] of CALLS) assert.ok((await waiting.ask(tool, args)).endsWith(`\n${STILL_READING}`), tool);
    await waiting.close();
    writer.exec('COMMIT');
    writer.close();

    const session = await connect(dist, home, serverEnvironment(home));
    await untilCaughtUp(session);
    assert.match(await session.ask('unfinished'), /^2 unfinished tasks: 1 own, 1 above\./);
    for (const [tool, args] of CALLS) assert.ok(!(await session.ask(tool, args)).includes(STILL_READING), tool);
    await session.close();
  });

  test('compares a question by meaning when there is a model', async () => {
    const home = new Home();
    home.write(APP, 'a.md', { task: 'a', need: ['Refund once.'] });
    hollowModel(home.settings());
    const session = await connect(dist, home, serverEnvironment(home));
    await until(() => existsSync(join(home.path, 'data', DATABASE_FILE)) && rows(home, 'SELECT 1 FROM vector').length === 1, 'the vector is there');
    for (const [tool, args] of [['similar', { need: ['Refund once.'] }], ['search', { query: 'Refund once.' }]] as const) {
      assert.match(await session.ask(tool, args), /^- a, no date, no status, closeness 1\.00: /m, tool);
    }
    await session.close();
  });

  test('offers nothing and makes nothing when the memory is off or this Node cannot keep it', async () => {
    const without = {
      off: [{ SEAMLESS_MEMORY: 'off' }, ''],
      sqlite: [{}, 'process.getBuiltinModule = () => undefined;'],
      fts5: [{}, 'process.getBuiltinModule = () => ({ DatabaseSync: class { prepare() { return { get() {} } } close() {} } });'],
    } as const;
    for (const [name, [env, preload]] of Object.entries(without)) {
      const home = new Home();
      home.write(APP, 'a.md', {});
      const session = await connect(dist, home, serverEnvironment(home, env, preload));
      assert.deepEqual((await session.client.listTools()).tools, [], name);
      assert.equal(session.client.getInstructions(), undefined);
      assert.match(await session.ask('unfinished'), name === 'off' ? /SEAMLESS_MEMORY=off switches it off/ : /needs Node 22\.16 or later/);
      await session.close();
      assert.ok(!existsSync(join(home.path, 'data')) && networkAttempts(home) === '', name);
    }
  });

  test('says in every tool why it cannot answer, and touches nothing', async () => {
    const states: Record<string, [(home: Home, dataDir: string) => void, RegExp]> = {
      'another system': [(_home, dataDir) => writeFileSync(join(dataDir, 'system'), 'Plan9\n'), /belongs to another operating system/],
      rebuilding: [(_home, dataDir) => writeFileSync(join(dataDir, 'rebuilding'), `${process.pid}\n`), /it is being rebuilt/],
      damaged: [(_home, dataDir) => writeFileSync(join(dataDir, 'damaged'), ''), /its database is damaged; .*cli\.js" rebuild/],
      'not writable': [(_home, dataDir) => chmodSync(dataDir, 0o500), /cannot be made or written/],
    };
    for (const [name, [make, expected]] of Object.entries(states)) {
      const home = new Home();
      home.write(APP, 'a.md', { status: 'active', task: 'refund' });
      home.store([APP]);
      const dataDir = join(home.path, 'data');
      hollowModel(home.settings());
      make(home, dataDir);
      const look = () => readdirSync(dataDir).map((file) => [file, statSync(join(dataDir, file)).mtimeMs, statSync(join(dataDir, file)).size]);
      const before = look();
      const session = await connect(dist, home, serverEnvironment(home));
      for (const [tool, args] of CALLS) assert.match(await session.ask(tool, args), expected, `${name}: ${tool}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await session.close();
      assert.deepEqual(look(), before, name);
      assert.deepEqual([workerLog(join(dataDir, 'model')).pids, networkAttempts(home)], [[], ''], name);
      chmodSync(dataDir, 0o700);
    }
  });

  test('a database found damaged is named as such, and a data directory without a place is, too', async () => {
    const home = new Home();
    put(join(home.path, 'data', DATABASE_FILE), 'This is no database. '.repeat(400));
    const session = await connect(dist, home, serverEnvironment(home));
    for (const [tool, args] of CALLS) assert.match(await session.ask(tool, args), /its database is damaged/, tool);
    await session.close();

    const nowhere = await connect(dist, home, serverEnvironment(home, { HOME: '', SEAMLESS_DATA_DIR: '' }));
    assert.equal((await nowhere.client.listTools()).tools.length, 4);
    assert.match(await nowhere.ask('unfinished'), /neither HOME nor SEAMLESS_DATA_DIR says where/);
    await nowhere.close();
  });

  test('answers from a database another process writes to, and says so when it is locked whole', async () => {
    const home = new Home();
    home.write(APP, 'a.md', { status: 'active', task: 'refund' });
    home.store([APP]);
    const other = openDatabase(home.settings());
    const session = await connect(dist, home, serverEnvironment(home));
    other.exec('BEGIN IMMEDIATE');
    assert.deepEqual(names((await session.ask('unfinished')).split('\n')), ['refund']);
    other.exec('COMMIT');
    other.exec('BEGIN EXCLUSIVE');
    // Two of them, since each waits a second for the lock.
    for (const [tool, args] of [CALLS[0]!, CALLS[4]!]) assert.match(await session.ask(tool, args), /keeps the database locked; try again/, tool);
    other.exec('COMMIT');
    other.close();
    assert.deepEqual(names((await session.ask('unfinished')).split('\n')), ['refund']);
    await session.close();
  });
});

describe('the background work of the server', () => {
  test('keeps no tool call waiting for long', async () => {
    const home = new Home();
    many(home, 1000);
    const session = await connect(dist, home, serverEnvironment(home));
    let longest = 0;
    let calls = 0;
    do {
      const start = performance.now();
      await session.ask('history', { path: '/none.md' });
      longest = Math.max(longest, performance.now() - start);
      calls++;
    } while (rows(home, 'SELECT 1 FROM handoff').length < 1000);
    await session.close();
    assert.ok(calls > 3, `${calls} calls`);
    assert.ok(longest < 1000, `${Math.round(longest)} ms`);
  });

  test('fills the vectors, and a second server does not repeat what is under way', async () => {
    const home = new Home();
    many(home, 60, 'slow');
    hollowModel(home.settings());
    const [first, second] = await Promise.all([1, 2].map(() => connect(dist, home, serverEnvironment(home))));
    await until(() => rows(home, 'SELECT 1 FROM vector').length === 120, 'all vectors are there', 20_000);
    await Promise.all([first!.close(), second!.close()]);
    const { texts } = workerLog(join(home.path, 'data/model'));
    assert.equal(new Set(texts).size, 120);
    assert.equal(texts.length, 120);
    // A model somebody put there needs no download.
    assert.equal(networkAttempts(home), '');
  });

  test('starts no worker with a model of the right size and other content', async () => {
    const home = new Home();
    many(home, 1);
    const model = hollowModel(home.settings());
    const file = openSync(join(model, 'tokenizer.json'), 'r+');
    writeSync(file, 'x');
    closeSync(file);
    const session = await connect(dist, home, serverEnvironment(home));
    await until(() => existsSync(join(home.path, 'data', DATABASE_FILE)) && rows(home, "SELECT 1 FROM meta WHERE key = 'model_attempt'").length === 1, 'the download has failed');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await session.close();
    assert.equal(networkAttempts(home), 'fetch\n');
    assert.deepEqual(workerLog(model).pids, []);
  });

  test('leaves nothing behind, however the server ends', async () => {
    const ends = {
      stdin: (child: ReturnType<typeof start>) => child.stdin.end(),
      'stdin while a worker gives no answer': (child: ReturnType<typeof start>) => child.stdin.end(),
      SIGTERM: (child: ReturnType<typeof start>) => child.kill('SIGTERM'),
      SIGKILL: (child: ReturnType<typeof start>) => child.kill('SIGKILL'),
    };
    const start = (home: Home) => spawn(process.execPath, [join(dist, 'server.js')], { env: serverEnvironment(home), cwd: home.path, stdio: ['pipe', 'pipe', 'ignore'] });
    // All are waited for: one that goes on after the test would start a server that nobody ends.
    const results = await Promise.allSettled(Object.entries(ends).map(async ([name, end]) => {
      const home = new Home();
      const hangs = name.includes('no answer');
      many(home, 40, hangs ? 'hang' : 'slow');
      mkdirSync(join(home.path, 'data'), { recursive: true });
      const model = hollowModel(home.settings());
      const server = start(home);
      let gone = false;
      server.on('exit', () => (gone = true));
      const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      try {
        send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
        await new Promise((resolve) => server.stdout.once('data', resolve));
        // Nothing starts before the client has said that it is ready.
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.ok(!existsSync(join(home.path, 'data', DATABASE_FILE)));
        send({ method: 'notifications/initialized' });
        // Not by workerLog, which cannot read a log that is only just being made.
        const log = join(model, 'worker.log');
        await until(() => existsSync(log) && readFileSync(log, 'utf8').includes('"text"'), 'a worker is at it');
        end(server);
        await until(() => gone, `${name}: the server is gone`);
      } finally {
        server.kill('SIGKILL');
      }
      const { pids } = workerLog(model);
      await until(() => pids.every((pid) => !isAlive(pid)), `${name}: the worker is gone`, 5000);
      assert.equal(processesWith(home.path).length, 0, name);
      for (const { until } of rows(home, 'SELECT until FROM lease')) assert.ok((until as number) <= Date.now() + 60_000, name);
      if (hangs) return;
      // The next server goes on once the lease is over.
      const db = openDatabase(home.settings());
      db.exec('UPDATE lease SET until = 0');
      db.close();
      const next = await connect(dist, home, serverEnvironment(home));
      await until(() => rows(home, 'SELECT 1 FROM vector').length === 80, `${name}: the rest is filled`, 20_000);
      await next.close();
    }));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  });
});

test('no tool shows a handoff outside the groups of the session, or that there is one', { timeout: 60_000 }, async () => {
  /** Projects around the session's, two of them with names that begin alike. */
  const layout = {
    own: 'work/app', below: 'work/app/sub', above: 'work', alike: 'work/app-two', other: 'else/where',
    agent: 'agent/workspace', override: 'notes/deep', beside: 'notes/beside', root: 'notes',
  };
  const place = (home: Home, name: string, project: string): string =>
    name === 'agent' ? join(home.path, project, 'handoffs') : join(home.path, project, HANDOFFS);
  const write = (home: Home, name: string, project: string): string =>
    put(join(place(home, name, project), `2026-01-01-${name}.md`), `---\ntask: ${name}\nstatus: active\nneed:\n  - "Refund for ${name}."\n---\n# Refund\n`);

  const near = { own: 'own', below: 'own', above: 'above' };
  const variants: { env: (home: Home) => Record<string, string>; near: Record<string, string> }[] = [
    { env: () => ({}), near },
    { env: (home) => ({ SEAMLESS_HANDOFF_DIR: place(home, 'override', layout.override) }), near: { override: 'own' } },
    { env: (home) => ({ AGENT_WORKING_DIR: join(home.path, 'agent') }), near: { ...near, agent: 'own' } },
    ...['notes', `notes/deep/${HANDOFFS}`, 'notes/beside'].map((root, index) => ({
      env: (home: Home) => ({ SEAMLESS_HANDOFF_DIR: place(home, 'override', layout.override), SEAMLESS_SEARCH_ROOT: join(home.path, root) }),
      near: (index === 0 ? { override: 'own', beside: 'own', root: 'own' } : { override: 'own' }) as Record<string, string>,
    })),
  ];

  const home = new Home();
  const paths = Object.fromEntries(Object.entries(layout).map(([name, project]) => [name, write(home, name, project)]));
  const db = openDatabase(home.settings());
  const { catchUp } = await import('../../src/store/sync.ts');
  catchUp(db, Object.entries(layout).map(([name, project]) => place(home, name, project)), Infinity);
  db.close();

  await Promise.all(variants.flatMap(({ env, near }) => ([undefined, '', '1', '0'] as const).map(async (ancestors) => {
    const more = { ...env(home), ...(ancestors === undefined ? {} : { SEAMLESS_ANCESTORS: ancestors }) };
    const label = JSON.stringify(more);
    const expected: Record<string, string> = {};
    for (const name of Object.keys(layout)) {
      const group = near[name] ?? 'other';
      if (ancestors !== '0' || group === 'own') expected[name] = group;
    }
    const answersOf = (from: Home) => async (tool: string, args: object) => (await from.call(tool, args, { ...env(from), ...(ancestors === undefined ? {} : { SEAMLESS_ANCESTORS: ancestors }) })).text;
    const ask = answersOf(home);
    /** The tasks of an answer with the group each stands in. */
    const shown = (text: string): Record<string, string> => {
      let group = '';
      const found: Record<string, string> = {};
      for (const line of text.split('\n').slice(1)) {
        if (line === 'own' || line === 'above') group = line;
        else if (line.startsWith('another project: ')) group = 'other';
        else if (line.startsWith('- ')) found[names([line])[0]!] = group;
      }
      return found;
    };
    const lists: [string, object][] = [['similar', { need: ['refund'], limit: 20 }], ['search', { query: 'refund', limit: 20 }], ['search', { status: 'active', limit: 20 }], ['unfinished', { limit: 20 }]];
    for (const [tool, args] of lists) assert.deepEqual(shown(await ask(tool, args)), expected, `${tool} ${label}`);

    // With the hidden files gone from the database and the disk every answer is the same.
    const clean = new Home();
    const kept = Object.keys(layout).filter((name) => name in expected) as (keyof typeof layout)[];
    for (const name of kept) write(clean, name, layout[name]);
    const store = openDatabase(clean.settings());
    catchUp(store, kept.map((name) => place(clean, name, layout[name])), Infinity);
    store.close();
    const askClean = answersOf(clean);
    const relative = (text: string, from: Home): string => text.replaceAll(from.path, '~');
    // Those that show less than there is: what they say about the rest counts the visible only.
    const pages: [string, object][] = [
      ['similar', { need: ['refund'], limit: 1 }], ['search', { query: 'refund', limit: 1 }], ['search', { status: 'active', limit: 1 }],
      ...[0, 1, 2, 9].map((skip): [string, object] => ['unfinished', { limit: 1, skip }]),
    ];
    const calls: [string, (from: Home) => object][] = [
      ...[...lists, ...pages].map(([tool, args]): [string, () => object] => [tool, () => args]),
      ...Object.keys(layout).flatMap((name): [string, (from: Home) => object][] => [
        ['history', (from) => ({ path: paths[name]!.replace(home.path, from.path) })],
        ['similar', (from) => ({ need: ['refund'], limit: 20, path: paths[name]!.replace(home.path, from.path) })],
      ]),
    ];
    for (const [tool, args] of calls) {
      assert.equal(relative(await ask(tool, args(home)), home), relative(await askClean(tool, args(clean)), clean), `${tool} ${JSON.stringify(args(home))} ${label}`);
    }
    for (const name of Object.keys(layout)) {
      const text = await ask('history', { path: paths[name]! });
      assert.equal(text.startsWith('History of'), name in expected, `history of ${name} ${label}`);
    }
  })));
});

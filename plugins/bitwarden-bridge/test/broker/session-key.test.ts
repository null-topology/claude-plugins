import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BackendError } from '../../src/broker/backend.ts';
import { launchFor } from '../../src/broker/bw-binary.ts';
import { LOCKED_HINT } from '../../src/broker/bw-commands.ts';
import { systemClock } from '../../src/broker/clock.ts';
import { buildNameIndex, createSession, loginCommand, OFFICIAL_SERVERS, SHUTDOWN_LOCK_MS, UNLOCK_TIMEOUT_MS, type Session, type SessionOptions } from '../../src/broker/session-key.ts';
import type { FailureCode } from '../../src/protocol.ts';
import { failureEnvelope, listEnvelope, loginItem, messageEnvelope, statusEnvelope } from '../fixtures/bw-envelopes.ts';
import { FakeClock } from './clock.ts';
import { alive, FAKE_BW, FAKE_KEY, fakeBw, type CallRecord, type FakeBw, type Scenario } from './fake-bw-helpers.ts';

const EMAIL = 'user@example.test';
const SERVER = 'https://vault.example.test';
const ORG = '5d1c9a77-1111-4c2e-8a0b-3f6e2d7c9b00';
const PERSONAL_ID = '0b6f3c1e-8f0a-4a57-9d43-2f1f0c9a7e11';
const ORG_ITEM_ID = '7e2d4b10-2222-4f3a-9c1d-6a5b4c3d2e1f';
const ITEMS = [loginItem({ id: PERSONAL_ID, name: 'Deploy Server', password: 'invented-password-one' }), loginItem({ id: ORG_ITEM_ID, name: 'Shared DB', organizationId: ORG, password: 'invented-password-two' })];

const LOCKED = statusEnvelope({ status: 'locked', userEmail: EMAIL, serverUrl: SERVER });
const UNLOCKED = statusEnvelope({ status: 'unlocked', userEmail: EMAIL, serverUrl: SERVER });

function base(over: Scenario = {}): Scenario {
  return {
    '--version': { stdout: '2026.11.2\n' },
    status: { stdout: LOCKED },
    'unlock --raw': { stdout: `${FAKE_KEY}\n` },
    sync: { stdout: messageEnvelope('Syncing complete.'), requireKey: FAKE_KEY },
    lock: { stdout: messageEnvelope('Your vault is locked.'), requireKey: FAKE_KEY },
    'list items': { stdout: listEnvelope(ITEMS), requireKey: FAKE_KEY },
    [`list items --organizationid ${ORG}`]: { stdout: listEnvelope([ITEMS[1]]), requireKey: FAKE_KEY },
    'list organizations': { stdout: listEnvelope([{ object: 'organization', id: ORG, name: 'Example Org' }]), requireKey: FAKE_KEY },
    'list folders': { stdout: listEnvelope([{ object: 'folder', id: null, name: 'No Folder' }, { object: 'folder', id: 'f-1', name: 'Work' }]), requireKey: FAKE_KEY },
    'list collections': { stdout: listEnvelope([{ object: 'collection', id: 'c-1', organizationId: ORG, name: 'Ops' }]), requireKey: FAKE_KEY },
    ...over,
  };
}

let bw: FakeBw;
let clock: FakeClock;
let logs: string[];
/** Every error message and log line of the file, scanned for the key in the last test. */
const messages: string[] = [];
const allLogs: string[] = [];
let sessions: Session[];

beforeEach(() => {
  bw = fakeBw('session-key-');
  clock = new FakeClock();
  logs = [];
  sessions = [];
});

afterEach(async () => {
  for (const s of sessions) await s.forget('shutdown').catch(() => {});
  bw.cleanup();
});

function session(over: Partial<SessionOptions> = {}): Session {
  const s = createSession({
    env: bw.env,
    bwPath: FAKE_BW,
    node: process.execPath,
    clock,
    log: (event, detail) => {
      const line = JSON.stringify({ event, detail });
      logs.push(line);
      allLogs.push(line);
    },
    ...over,
  });
  sessions.push(s);
  return s;
}

/** The command keys of the fake's runs, in order, `--response` dropped. */
function commandsRun(): string[] {
  return bw.starts().map((r) => (r.argv ?? []).filter((a) => a !== '--response').join(' '));
}

async function fails(code: FailureCode, p: Promise<unknown>): Promise<BackendError> {
  let caught: unknown;
  try {
    await p;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BackendError, `expected ${code}, got ${String(caught)}`);
  messages.push(caught.message);
  assert.equal(caught.code, code, caught.message);
  return caught;
}

const noop = async (): Promise<string> => 'ok';

describe('setup inside withVault', () => {
  test('the first job checks the version once, then reads the status, unlocks and syncs; the broker creates and changes no directory', async () => {
    chmodSync(bw.dataDir, 0o755);
    bw.scenario(base());
    const before = readdirSync(bw.root).sort();
    const s = session();
    assert.equal(await s.withVault(noop), 'ok');
    await s.withVault(noop);
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync']);
    assert.equal(statSync(bw.dataDir).mode & 0o777, 0o755, "the user's bw directory is left as it is");
    assert.deepEqual(readdirSync(bw.root).sort(), before);
    assert.deepEqual(readdirSync(bw.env['HOME'] ?? ''), []);
  });

  test('a bw older than 2026.11.2 fails every job until the check passes; a passed check is kept', async () => {
    bw.scenario(base({ '--version': [{ stdout: '2026.10.0\n' }, { stdout: '2026.10.0\n' }, { stdout: '2026.11.2\n' }] }));
    const s = session();
    const old = await fails('bw_too_old', s.withVault(noop));
    assert.match(old.message, /2026\.10\.0/);
    await fails('bw_too_old', s.withVault(noop));
    assert.equal(await s.withVault(noop), 'ok');
    await s.withVault(noop);
    assert.deepEqual(commandsRun(), ['--version', '--version', '--version', 'status', 'unlock --raw', 'sync']);
  });

  test("a bw-data directory beside the runtime or beside the script is no error: it is the user's own bw directory", async () => {
    bw.scenario(base());
    const runtimeDir = join(bw.root, 'runtime');
    mkdirSync(join(runtimeDir, 'bw-data'), { recursive: true });
    symlinkSync(process.execPath, join(runtimeDir, 'node'));
    assert.equal(await session({ node: join(runtimeDir, 'node') }).withVault(noop), 'ok');
    const scriptDir = join(bw.root, 'script');
    mkdirSync(join(scriptDir, 'bw-data'), { recursive: true });
    copyFileSync(FAKE_BW, join(scriptDir, 'bw.mjs'));
    chmodSync(join(scriptDir, 'bw.mjs'), 0o755);
    bw.scenario(base());
    assert.equal(await session({ bwPath: join(scriptDir, 'bw.mjs') }).withVault(noop), 'ok');
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync', '--version', 'status', 'unlock --raw', 'sync']);
  });

  test('unauthenticated is not_logged_in naming the login command with the bw found, without an unlock', async () => {
    bw.scenario(base({ status: { stdout: statusEnvelope({ status: 'unauthenticated', serverUrl: SERVER }) } }));
    const linked = join(bw.root, 'bin', 'bw');
    mkdirSync(join(bw.root, 'bin'));
    symlinkSync(FAKE_BW, linked);
    const err = await fails('not_logged_in', session({ bwPath: linked }).withVault(noop));
    const launch = launchFor({ path: linked, real: realpathSync(FAKE_BW) }, process.execPath);
    assert.equal(err.message, loginCommand(launch, SERVER));
    assert.ok(err.message.endsWith(`: '${linked}' config server '${SERVER}' && '${linked}' login`), err.message);
    assert.doesNotMatch(err.message, /BITWARDENCLI_APPDATA_DIR|=/);
    assert.deepEqual(commandsRun(), ['--version', 'status']);
  });

  const INTRO = 'bw is not logged in. Ask the user to run this in a terminal (bw asks for the email, the master password and the two-step code itself):';
  const LAUNCH = { runtime: '/opt/bw/bw', prefix: [], bw: '/opt/bw/bw', real: '/opt/bw/bw' };

  test('the login command for an official server is bw login with the bw found, quoted for sh', () => {
    for (const server of [...OFFICIAL_SERVERS, `${OFFICIAL_SERVERS[0] ?? ''}/`]) {
      assert.equal(loginCommand(LAUNCH, server), `${INTRO} '/opt/bw/bw' login`, String(server));
    }
    const quoted = { ...LAUNCH, bw: "/opt/it's/bw" };
    assert.equal(loginCommand(quoted, OFFICIAL_SERVERS[0]), `${INTRO} '/opt/it'\\''s/bw' login`);
  });

  test('the login command for a known self-hosted server sets that server first', () => {
    assert.equal(loginCommand(LAUNCH, SERVER), `${INTRO} '/opt/bw/bw' config server '${SERVER}' && '/opt/bw/bw' login`);
    assert.equal(loginCommand(LAUNCH, `${SERVER}/`), `${INTRO} '/opt/bw/bw' config server '${SERVER}' && '/opt/bw/bw' login`);
  });

  test('with no server known, the login command names bw login first and a self-hosted server as the exception', () => {
    for (const server of [undefined, '']) {
      assert.equal(loginCommand(LAUNCH, server), `${INTRO} '/opt/bw/bw' login; for a self-hosted server, first '/opt/bw/bw' config server <url> with its URL`);
    }
  });

  test('unauthenticated with no server known answers that text with the bw found', async () => {
    bw.scenario(base({ status: { stdout: statusEnvelope({ status: 'unauthenticated' }) } }));
    const err = await fails('not_logged_in', session().withVault(noop));
    assert.equal(err.message, `${INTRO} '${FAKE_BW}' login; for a self-hosted server, first '${FAKE_BW}' config server <url> with its URL`);
  });

  test('locked: unlock --raw runs interactively without --response, the key is kept, sync runs once right after, the job carries the key', async () => {
    bw.scenario(base());
    const s = session();
    assert.equal(s.account(), undefined);
    await s.withVault(({ bw: c, ctx }) => c.listItems(ctx));
    const starts = bw.starts();
    const unlock = starts.find((r) => r.argv?.[0] === 'unlock');
    assert.deepEqual(unlock?.argv, ['unlock', '--raw']);
    assert.equal(unlock?.envNames?.includes('BW_NOINTERACTION'), false);
    assert.equal(unlock?.hasKey, false);
    assert.equal(unlock?.stdinNull, true);
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync', 'list items']);
    for (const r of starts.slice(3)) assert.equal(r.hasKey, true, r.argv?.join(' '));
    assert.deepEqual(s.account(), { email: EMAIL, server: SERVER });
    assert.ok(logs.some((l) => l.includes('"unlock"') && l.includes('"ok"')));
  });

  test('an unlock without a key is locked with the desktop hint, and no key is kept', async () => {
    for (const step of [{ stdout: '', exit: 0 }, { stdout: failureEnvelope('Vault is locked.'), exit: 1 }, { stdout: 'Unlocking with biometrics...\n' }]) {
      bw.scenario(base({ 'unlock --raw': step }));
      const unlocks = (): number => commandsRun().filter((c) => c === 'unlock --raw').length;
      const before = unlocks();
      const s = session();
      const err = await fails('locked', s.withVault(noop));
      assert.equal(err.message, LOCKED_HINT);
      assert.equal(s.account(), undefined);
      await fails('locked', s.withVault(noop));
      assert.equal(unlocks() - before, 2, 'no key kept: the next job unlocks again');
    }
  });

  test('an unlock still running at its deadline is timeout, the child is reaped, and the next job works', async () => {
    bw.scenario(base({ 'unlock --raw': [{ sleepMs: 10_000, stdout: FAKE_KEY }, { stdout: FAKE_KEY }] }));
    const s = session({ unlockTimeoutMs: 300, runner: { killGraceMs: 200 } });
    await fails('timeout', s.withVault(noop));
    const first = bw.starts().find((r) => r.argv?.[0] === 'unlock');
    assert.equal(alive(first?.pid ?? 0), false);
    assert.equal(await s.withVault(noop), 'ok');
    assert.ok(logs.some((l) => l.includes('"unlock"') && l.includes('"timeout"')));
    assert.equal(UNLOCK_TIMEOUT_MS, 75_000);
  });

  test('unlocked without a held key: no bw lock, the broker unlocks as for locked', async () => {
    bw.scenario(base({ status: [{ stdout: UNLOCKED }, { stdout: LOCKED }], lock: { stdout: messageEnvelope('Your vault is locked.') } }));
    const s = session();
    await s.withVault(noop);
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync']);
    assert.deepEqual(s.account(), { email: EMAIL, server: SERVER });
  });

  test('a keyed call answered "Vault is locked." right after the job\'s own unlock is not retried: the key is dropped and the next job unlocks again', async () => {
    bw.scenario(base({ 'list items': [{ stdout: failureEnvelope('Vault is locked.'), exit: 1 }, { stdout: listEnvelope(ITEMS) }] }));
    const s = session();
    await fails('locked', s.withVault(({ bw: c, ctx }) => c.listItems(ctx)));
    assert.equal(s.account(), undefined);
    assert.equal((await s.withVault(({ bw: c, ctx }) => c.listItems(ctx))).length, 2);
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync', 'list items', 'status', 'unlock --raw', 'sync', 'list items']);
  });

  test('a key held from an earlier job that bw no longer takes (an unlock elsewhere replaced it): the job unlocks once more and reruns', async () => {
    bw.scenario(base({ 'list items': [{ stdout: failureEnvelope('Vault is locked.'), exit: 1 }, { stdout: listEnvelope(ITEMS) }] }));
    const s = session();
    await s.withVault(noop);
    assert.equal((await s.withVault(({ bw: c, ctx }) => c.listItems(ctx))).length, 2);
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync', 'list items', 'status', 'unlock --raw', 'sync', 'list items']);
    assert.deepEqual(s.account(), { email: EMAIL, server: SERVER });
    assert.ok(logs.some((l) => l.includes('"forget"') && l.includes('"stale"')));
  });

  test('a stale key is retried once: an unlock that fails then answers locked after one prompt, and no key is kept', async () => {
    bw.scenario(base({ 'unlock --raw': [{ stdout: `${FAKE_KEY}\n` }, { stdout: '', exit: 0 }], 'list items': { stdout: failureEnvelope('Vault is locked.'), exit: 1 } }));
    const s = session();
    await s.withVault(noop);
    const before = commandsRun().length;
    const err = await fails('locked', s.withVault(({ bw: c, ctx }) => c.listItems(ctx)));
    assert.equal(err.message, LOCKED_HINT);
    assert.deepEqual(commandsRun().slice(before), ['list items', 'status', 'unlock --raw']);
    assert.equal(s.account(), undefined);
  });

  test('a stale key is retried once: a rerun still answered "Vault is locked." answers locked without a second unlock', async () => {
    bw.scenario(base({ 'list items': { stdout: failureEnvelope('Vault is locked.'), exit: 1 } }));
    const s = session();
    await s.withVault(noop);
    const before = commandsRun().length;
    await fails('locked', s.withVault(({ bw: c, ctx }) => c.listItems(ctx)));
    assert.deepEqual(commandsRun().slice(before), ['list items', 'status', 'unlock --raw', 'sync', 'list items']);
    assert.equal(s.account(), undefined);
  });

  test('a keyed call answered "You are not logged in." forgets the session; the next job reads the status again without a key', async () => {
    bw.scenario(
      base({
        status: [{ stdout: LOCKED }, { stdout: statusEnvelope({ status: 'unauthenticated' }) }],
        'list items': { stdout: failureEnvelope('You are not logged in.'), exit: 1 },
      }),
    );
    const s = session();
    await s.withVault(noop);
    assert.deepEqual(s.account(), { email: EMAIL, server: SERVER });
    await fails('not_logged_in', s.withVault(({ bw: c, ctx }) => c.listItems(ctx)));
    assert.equal(s.account(), undefined);
    const before = bw.starts().length;
    await fails('not_logged_in', s.withVault(({ bw: c, ctx }) => c.listItems(ctx)));
    const next = bw.starts().slice(before);
    assert.deepEqual(
      next.map((r) => [(r.argv ?? []).filter((a) => a !== '--response').join(' '), r.hasKey]),
      [['status', false]],
    );
  });
});

describe('sync and the name caches', () => {
  test('syncIfOlder syncs only past the age and says so; each sync and each forget clears the caches', async () => {
    bw.scenario(base());
    const s = session();
    await s.withVault(async (job) => {
      assert.equal(await s.syncIfOlder(job, 300_000), false, 'the sync after unlock is fresh');
      const names = await s.names(job);
      assert.equal(names.organizations.get(ORG), 'Example Org');
      assert.equal(names.folders.get('f-1'), 'Work');
      assert.equal(names.folders.size, 1, 'the No Folder entry has no id');
      assert.deepEqual(names.collections.get('c-1'), { name: 'Ops', organizationId: ORG });
      assert.deepEqual((await s.nameIndex(job, null)).get('deploy server'), [PERSONAL_ID]);
      assert.equal((await s.nameIndex(job, null)).has('shared db'), false, 'the personal vault holds no organization item');
      assert.deepEqual((await s.nameIndex(job, ORG)).get('shared db'), [ORG_ITEM_ID]);
      await s.names(job);
      await s.nameIndex(job, null);
    });
    const listed = (): number => commandsRun().filter((c) => c.startsWith('list ')).length;
    assert.equal(listed(), 5, 'cached: three name lists and one item list per vault');
    await clock.advance(300_001);
    await s.withVault(async (job) => {
      assert.equal(await s.syncIfOlder(job, 300_000), true);
      await s.names(job);
      await s.nameIndex(job, null);
    });
    assert.equal(listed(), 9, 'the sync cleared both caches');
    await s.forget('idle');
    await s.withVault(async (job) => {
      await s.names(job);
      await s.nameIndex(job, ORG, ITEMS);
    });
    assert.equal(listed(), 12, 'forgetting the key cleared them; a seeded index lists nothing');
    assert.ok(logs.some((l) => l.includes('"sync"') && l.includes('"ok"')));
  });

  test('buildNameIndex reads ids and names only, lower-cased, several ids per name', () => {
    const index = buildNameIndex([
      { id: 'a', name: 'Deploy' },
      { id: 'b', name: 'deploy' },
      { id: 'c', name: 'Other', login: { password: 'invented' } },
      { id: 1, name: 'bad' },
      'junk',
    ]);
    assert.deepEqual([...index.entries()], [
      ['deploy', ['a', 'b']],
      ['other', ['c']],
    ]);
  });
});

describe('forget', () => {
  test('idle: waits for the running job, then forgets the key, the account and the caches without any bw call; the next job unlocks again', async () => {
    bw.scenario(base({ 'list items': { stdout: listEnvelope(ITEMS), sleepMs: 300, requireKey: FAKE_KEY } }));
    const s = session();
    const job = s.withVault(({ bw: c, ctx }) => c.listItems(ctx));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await s.forget('idle');
    const runs = bw.records();
    const listPid = runs.find((r) => r.event === 'start' && r.argv?.[0] === 'list')?.pid;
    assert.ok(runs.some((r) => r.event === 'end' && r.pid === listPid), 'the running job ended first');
    assert.equal((await job).length, 2);
    assert.equal(s.account(), undefined);
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync', 'list items'], 'no bw lock');
    await s.forget('idle');
    assert.equal(bw.starts().length, 5, 'no key, still no bw call');
    assert.ok(logs.some((l) => l.includes('"forget"') && l.includes('"idle"')));
    await s.withVault(noop);
    assert.deepEqual(commandsRun().slice(5), ['status', 'unlock --raw', 'sync'], 'the next job unlocks again');
  });

  interface ShutdownRun {
    elapsed: number;
    t0: number;
    runs: CallRecord[];
  }

  /** forget('shutdown') with the real clock, the key held, and optionally a job running with one waiting behind it. */
  async function shutdownCase(scenario: Scenario, job?: (s: Session) => Promise<unknown>): Promise<ShutdownRun> {
    bw.scenario(scenario);
    const s = session({ clock: systemClock });
    await s.withVault(noop);
    const running = job === undefined ? undefined : job(s).catch((err: unknown) => err);
    const waiting = job === undefined ? undefined : s.withVault(noop).catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const t0 = Date.now();
    const p = s.forget('shutdown');
    assert.equal(s.forget('shutdown'), p, 'a second shutdown is the first one');
    if (waiting !== undefined) {
      const waited = await Promise.race([waiting, new Promise((resolve) => setTimeout(() => resolve('still waiting'), 50))]);
      assert.ok(waited instanceof BackendError, 'waiting jobs reject at once');
    }
    await p;
    const elapsed = Date.now() - t0;
    const outcome = await running;
    if (running !== undefined) assert.ok(outcome instanceof BackendError, 'the running job was stopped');
    assert.equal(s.account(), undefined);
    await fails('displaced', s.withVault(noop));
    return { elapsed, t0, runs: bw.records() };
  }

  /** Within the budget, no bw started after it, no bw lock at all, and the job's child reaped. */
  function checkShutdown(r: ShutdownRun): void {
    assert.ok(r.elapsed <= SHUTDOWN_LOCK_MS + 250, `took ${r.elapsed} ms`);
    for (const start of r.runs.filter((x) => x.event === 'start')) assert.ok(start.at <= r.t0 + SHUTDOWN_LOCK_MS, `${start.argv?.join(' ')} started after the budget`);
    assert.equal(r.runs.some((x) => x.event === 'start' && x.argv?.[0] === 'lock'), false, 'no bw lock');
    const listStart = r.runs.find((x) => x.event === 'start' && x.argv?.[0] === 'list');
    if (listStart !== undefined) assert.equal(alive(listStart.pid), false);
  }

  test('shutdown with the key held and no job runs no bw and forgets the key', { timeout: 20_000 }, async () => {
    const r = await shutdownCase(base());
    checkShutdown(r);
    assert.deepEqual(commandsRun(), ['--version', 'status', 'unlock --raw', 'sync']);
    assert.ok(r.elapsed < 1000, `took ${r.elapsed} ms`);
    assert.ok(logs.some((l) => l.includes('"forget"') && l.includes('"shutdown"')));
  });

  test('shutdown: a running child sleeping 10 s is stopped within the budget, and no bw lock follows', { timeout: 20_000 }, async () => {
    const r = await shutdownCase(base({ 'list items': { sleepMs: 10_000, requireKey: FAKE_KEY } }), (s) => s.withVault(({ bw: c, ctx }) => c.listItems(ctx)));
    checkShutdown(r);
  });

  test('shutdown: a running child that ignores SIGTERM is killed after the grace, within the budget, and no bw lock follows', { timeout: 20_000 }, async () => {
    const r = await shutdownCase(base({ 'list items': { sleepMs: 10_000, ignoreTerm: true, requireKey: FAKE_KEY } }), (s) => s.withVault(({ bw: c, ctx }) => c.listItems(ctx)));
    checkShutdown(r);
  });

  test('shutdown: a job slow outside bw does not hold the shutdown past its budget, and no bw starts after it', { timeout: 10_000 }, async () => {
    bw.scenario(base());
    const s = session({ clock: systemClock, shutdownLockMs: 800 });
    await s.withVault(noop);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = s.withVault(async ({ bw: c, ctx }) => {
      await held;
      return c.listItems(ctx);
    }).catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const t0 = Date.now();
    // Bounded here too, so a shutdown that waits for the job fails on the elapsed time below.
    await Promise.race([s.forget('shutdown'), new Promise((resolve) => setTimeout(resolve, 3000))]);
    const elapsed = Date.now() - t0;
    try {
      assert.ok(elapsed <= 800 + 250, `took ${elapsed} ms`);
      assert.equal(s.account(), undefined);
    } finally {
      release();
    }
    assert.ok((await slow) instanceof BackendError, 'the job is refused once it calls bw');
    assert.deepEqual(commandsRun().filter((c) => c === 'lock' || c === 'list items'), [], 'no bw lock raced the job, and the job ran no bw');
  });
});

describe('one bw at a time', () => {
  test('the second job spawns its child only after the first child settled', async () => {
    bw.scenario(base({ 'list items': [{ stdout: listEnvelope(ITEMS), sleepMs: 300, requireKey: FAKE_KEY }, { stdout: listEnvelope(ITEMS), requireKey: FAKE_KEY }] }));
    const s = session();
    await s.withVault(noop);
    let settled = 0;
    const first = s.withVault(async ({ bw: c, ctx }) => {
      await c.listItems(ctx);
      settled = Date.now();
    });
    const second = s.withVault(({ bw: c, ctx }) => c.listItems(ctx));
    await Promise.all([first, second]);
    const lists = bw.starts().filter((r) => r.argv?.[0] === 'list');
    assert.equal(lists.length, 2);
    assert.ok((lists[1]?.at ?? 0) >= settled, 'spawned after the first settled');
  });

  test('also when the first child is killed at its deadline', async () => {
    bw.scenario(base({ 'list items': [{ sleepMs: 10_000, ignoreTerm: true }, { stdout: listEnvelope(ITEMS), requireKey: FAKE_KEY }] }));
    const s = session({ operationTimeoutMs: 1000, runner: { killGraceMs: 200 } });
    await s.withVault(noop);
    let settled = 0;
    const first = s.withVault(async ({ bw: c, ctx }) => {
      try {
        await c.listItems(ctx);
      } finally {
        settled = Date.now();
      }
    });
    const second = s.withVault(({ bw: c, ctx }) => c.listItems(ctx));
    await fails('timeout', first);
    assert.equal((await second).length, 2);
    const lists = bw.starts().filter((r) => r.argv?.[0] === 'list');
    assert.ok((lists[1]?.at ?? 0) >= settled);
  });
});

describe('the key stays in the broker', () => {
  test('no log line or error message holds the key', () => {
    assert.ok(messages.length > 5);
    for (const text of [...messages, ...allLogs]) assert.ok(!text.includes(FAKE_KEY), text);
  });
});

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BackendError } from '../../src/broker/backend.ts';
import { createBwCommands, KEY_PATTERN, type BwCommands, type CallContext } from '../../src/broker/bw-commands.ts';
import type { BwCall, BwOutcome } from '../../src/broker/bw-runner.ts';
import type { FailureCode } from '../../src/protocol.ts';
import { failureEnvelope, itemEnvelope, listEnvelope, loginItem, messageEnvelope, statusEnvelope, stringEnvelope } from '../fixtures/bw-envelopes.ts';
import { FakeClock } from './clock.ts';
import { FAKE_KEY, fakeBw, waitForStarts, type FakeBw } from './fake-bw-helpers.ts';

const HINTS = { login: 'Log in first: run the login command in a terminal.' };
const EMAIL = 'user@example.test';
const SERVER = 'https://vault.example.test';
const ITEM_ID = '0b6f3c1e-8f0a-4a57-9d43-2f1f0c9a7e11';
const ORG_ID = '5d1c9a77-1111-4c2e-8a0b-3f6e2d7c9b00';
const PASSWORD = 'invented-password-value-1';
const ITEM = loginItem({ id: ITEM_ID, name: 'Deploy server', username: 'deploy', password: PASSWORD });
const OUTPUT_WORDS = [FAKE_KEY, PASSWORD, EMAIL, SERVER, 'Deploy server', 'unexpected-output-word'];

let bw: FakeBw;
let key: string | undefined;
/** Every error message a test saw, scanned for keys and values in the last test. */
const seen: string[] = [];

beforeEach(() => {
  bw = fakeBw('bw-commands-');
  key = FAKE_KEY;
});

afterEach(() => {
  bw.cleanup();
});

function commands(over: Partial<Parameters<typeof createBwCommands>[0]> = {}): BwCommands {
  return createBwCommands({
    launch: bw.launch,
    env: bw.env,
    key: () => key,
    hints: HINTS,
    now: Date.now,
    operationTimeoutMs: 10_000,
    unlockTimeoutMs: 10_000,
    ...over,
  });
}

const C: CallContext = {};

async function rejects(code: FailureCode, p: Promise<unknown>, message?: string | RegExp): Promise<BackendError> {
  let caught: unknown;
  try {
    await p;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BackendError, `expected BackendError ${code}, got ${String(caught)}`);
  seen.push(caught.message);
  assert.equal(caught.code, code, caught.message);
  if (typeof message === 'string') assert.equal(caught.message, message);
  else if (message !== undefined) assert.match(caught.message, message);
  for (const word of OUTPUT_WORDS) assert.ok(!caught.message.includes(word), `${word} in ${caught.message}`);
  return caught;
}

describe('commands that decode their own envelope', () => {
  test('version prints plain text, without --response and without the key', async () => {
    bw.scenario({ '--version': { stdout: '2026.11.2\n' } });
    assert.equal(await commands().version(C), '2026.11.2');
    const [start] = bw.starts();
    assert.deepEqual(start?.argv, ['--version']);
    assert.equal(start?.hasKey, false);
  });

  test('status reads the template, without the key', async () => {
    bw.scenario({ status: { stdout: statusEnvelope({ status: 'locked', userEmail: EMAIL, serverUrl: SERVER, userId: 'u-1', lastSync: '2026-12-16T10:00:00.000Z' }) } });
    assert.deepEqual(await commands().status(C), { status: 'locked', userEmail: EMAIL, serverUrl: SERVER });
    bw.scenario({ status: { stdout: statusEnvelope({ status: 'unauthenticated' }) } });
    assert.deepEqual(await commands().status(C), { status: 'unauthenticated' });
    const starts = bw.starts();
    assert.deepEqual(starts[0]?.argv, ['status', '--response']);
    assert.equal(starts[0]?.hasKey, false);
    assert.ok(starts[0]?.envNames?.includes('BW_NOINTERACTION'));
  });

  test('unlock runs unlock --raw interactively without a key and returns a key-shaped stdout only', async () => {
    key = undefined;
    bw.scenario({ 'unlock --raw': { stdout: `${FAKE_KEY}\n` } });
    assert.ok(KEY_PATTERN.test(FAKE_KEY));
    assert.equal(await commands().unlock(C), FAKE_KEY);
    const [start] = bw.starts();
    assert.deepEqual(start?.argv, ['unlock', '--raw']);
    assert.equal(start?.hasKey, false);
    assert.equal(start?.envNames?.includes('BW_NOINTERACTION'), false);
    assert.equal(start?.stdinNull, true);
    for (const step of [{ stdout: '' }, { stdout: 'Unlocking with biometrics...\nunexpected-output-word\n' }, { stdout: FAKE_KEY, exit: 1 }, { stdout: failureEnvelope('Vault is locked.'), exit: 1 }]) {
      bw.scenario({ 'unlock --raw': step });
      await rejects('locked', commands().unlock(C), /Bitwarden Desktop/);
    }
  });

  test('the keyed reads decode their envelope and carry the key', async () => {
    bw.scenario({
      'list items': { stdout: listEnvelope([ITEM]), requireKey: FAKE_KEY },
      [`list items --organizationid ${ORG_ID}`]: { stdout: listEnvelope([]), requireKey: FAKE_KEY },
      [`get item ${ITEM_ID}`]: { stdout: itemEnvelope(ITEM), requireKey: FAKE_KEY },
      [`get totp ${ITEM_ID}`]: [{ stdout: stringEnvelope('123456'), requireKey: FAKE_KEY }, { stdout: stringEnvelope('AB12C'), requireKey: FAKE_KEY }],
      'list organizations': { stdout: listEnvelope([{ object: 'organization', id: ORG_ID, name: 'Example Org' }]), requireKey: FAKE_KEY },
      'list folders': { stdout: listEnvelope([{ object: 'folder', id: null, name: 'No Folder' }]), requireKey: FAKE_KEY },
      'list collections': { stdout: listEnvelope([]), requireKey: FAKE_KEY },
      sync: { stdout: messageEnvelope('Syncing complete.'), requireKey: FAKE_KEY },
    });
    const c = commands();
    assert.deepEqual(await c.listItems(C), [ITEM]);
    assert.deepEqual(await c.listItems(C, ORG_ID), []);
    assert.deepEqual(await c.getItem(C, ITEM_ID), { ...ITEM, object: 'item' });
    assert.equal(await c.getTotp(C, ITEM_ID), '123456');
    assert.equal(await c.getTotp(C, ITEM_ID), 'AB12C');
    assert.equal((await c.listOrganizations(C)).length, 1);
    assert.equal((await c.listFolders(C)).length, 1);
    assert.deepEqual(await c.listCollections(C), []);
    assert.equal(await c.sync(C), undefined);
    const starts = bw.starts();
    assert.equal(starts.length, 9);
    for (const s of starts) {
      assert.equal(s.hasKey, true, s.argv?.join(' '));
      assert.ok(s.argv?.includes('--response'), s.argv?.join(' '));
      assert.ok(!(s.argv ?? []).some((a) => a.includes(FAKE_KEY)));
    }
    assert.deepEqual(starts[1]?.argv, ['list', 'items', '--organizationid', ORG_ID, '--response']);
  });

  test('a keyed call while no key is held is internal and starts no child', async () => {
    key = undefined;
    bw.scenario({ 'list items': { stdout: listEnvelope([]) }, sync: { stdout: messageEnvelope('Syncing complete.') } });
    await rejects('internal', commands().listItems(C));
    await rejects('internal', commands().sync(C));
    assert.deepEqual(bw.records(), []);
  });

  test('an empty id, or one bw would read as an option, is internal and starts no child', async () => {
    const BAD_IDS = ['', '-', '--session'];
    // Answers that would succeed, so only the refusal can make these calls fail.
    const scenario: Record<string, object> = {};
    for (const id of BAD_IDS) {
      scenario[`get item ${id}`] = { stdout: itemEnvelope(ITEM), requireKey: FAKE_KEY };
      scenario[`get totp ${id}`] = { stdout: stringEnvelope('123456'), requireKey: FAKE_KEY };
      scenario[`list items --organizationid ${id}`] = { stdout: listEnvelope([]), requireKey: FAKE_KEY };
    }
    bw.scenario(scenario);
    const c = commands();
    for (const id of BAD_IDS) {
      await rejects('internal', c.getItem(C, id));
      await rejects('internal', c.getTotp(C, id));
      // listItems refuses before it returns a promise; callers always run it inside an async job.
      await rejects('internal', (async () => c.listItems(C, id))());
    }
    assert.deepEqual(bw.records(), []);
  });

  test('there is no lock command: the bridge never runs bw lock', () => {
    assert.equal('lock' in commands(), false);
  });
});

describe('answers of the wrong shape', () => {
  const WRONG = 'unexpected-output-word';

  test('a success envelope of another kind, a list that is no array, an unknown status: internal with a fixed text', async () => {
    bw.scenario({
      status: [{ stdout: listEnvelope([WRONG]) }, { stdout: statusEnvelope({ status: WRONG as 'locked' }) }, { stdout: { success: true, data: { object: 'template' } } }],
      'list items': [{ stdout: { success: true, data: { object: 'list', data: WRONG } } }, { stdout: itemEnvelope({ id: WRONG }) }],
      [`get item ${ITEM_ID}`]: { stdout: listEnvelope([WRONG]) },
      sync: { stdout: stringEnvelope(WRONG) },
      'list folders': { stdout: { success: true, data: WRONG } },
    });
    const c = commands();
    const texts = new Set<string>();
    for (const call of [() => c.status(C), () => c.status(C), () => c.status(C), () => c.listItems(C), () => c.listItems(C), () => c.getItem(C, ITEM_ID), () => c.sync(C), () => c.listFolders(C)]) {
      texts.add((await rejects('internal', call())).message);
    }
    assert.ok(texts.size <= 2, [...texts].join(' | '));
  });

  test('a TOTP that is empty, longer than 32 characters or holds other characters is internal', async () => {
    bw.scenario({ [`get totp ${ITEM_ID}`]: [{ stdout: stringEnvelope('') }, { stdout: stringEnvelope('1'.repeat(33)) }, { stdout: stringEnvelope('12 34') }, { stdout: stringEnvelope('12-34') }] });
    const c = commands();
    for (let i = 0; i < 4; i++) await rejects('internal', c.getTotp(C, ITEM_ID));
  });

  test('a failure envelope maps through the bw messages, with exit 1 or exit 0', async () => {
    bw.scenario({ [`get item ${ITEM_ID}`]: [{ stdout: failureEnvelope('Not found.'), exit: 1 }, { stdout: failureEnvelope('Not found.'), exit: 0 }, { stdout: failureEnvelope('Vault is locked.'), exit: 1 }, { stdout: failureEnvelope(`odd ${WRONG}`), exit: 1 }] });
    const c = commands();
    await rejects('not_found', c.getItem(C, ITEM_ID));
    await rejects('not_found', c.getItem(C, ITEM_ID));
    await rejects('locked', c.getItem(C, ITEM_ID));
    await rejects('internal', c.getItem(C, ITEM_ID));
  });

  test('stdout that is not JSON is internal', async () => {
    bw.scenario({ status: [{ stdout: `${WRONG}\n` }, { stdout: '', stderr: `${WRONG}`, exit: 1 }] });
    await rejects('internal', commands().status(C));
    await rejects('internal', commands().status(C));
  });
});

describe('runner outcomes', () => {
  test('a child past its deadline is timeout', async () => {
    bw.scenario({ status: { sleepMs: 5000 } });
    await rejects('timeout', commands({ operationTimeoutMs: 200 }).status(C));
  });

  test('an aborted call rejects with the abort error it was given', async () => {
    bw.scenario({ sync: { sleepMs: 5000 } });
    const controller = new AbortController();
    const queueError = new BackendError('displaced', 'The queue was closed.');
    const p = commands().sync({ signal: controller.signal, abortError: () => queueError });
    await waitForStarts(bw);
    controller.abort();
    await assert.rejects(p, (err) => err === queueError);
  });

  test('output over the cap and a runtime that does not start are internal', async () => {
    bw.scenario({ 'list items': { stdout: listEnvelope(['x'.repeat(4096)]) } });
    await rejects('internal', commands({ runner: { maxStdoutBytes: 1024 } }).listItems(C));
    await rejects('internal', commands({ launch: { runtime: `${bw.root}/no-such-node`, prefix: [], bw: 'bw', real: 'bw' } }).status(C));
  });
});

describe('per-child deadlines', () => {
  function recording(clock: FakeClock) {
    const calls: BwCall[] = [];
    const run = async (_l: unknown, _e: unknown, call: BwCall): Promise<BwOutcome> => {
      calls.push(call);
      if (call.deadline <= clock.now()) return { kind: 'timeout' };
      const unlock = call.args[0] === 'unlock';
      return { kind: 'exit', code: 0, stdout: unlock ? FAKE_KEY : JSON.stringify(messageEnvelope('Syncing complete.')), stderr: '' };
    };
    return { calls, run };
  }

  test('each child gets now plus its own timeout, computed when it is spawned, lowered to the cap', async () => {
    const clock = new FakeClock();
    const r = recording(clock);
    const c = commands({ now: () => clock.now(), operationTimeoutMs: 1000, unlockTimeoutMs: 5000, run: r.run });
    await c.sync(C);
    await clock.advance(300);
    await c.sync(C);
    await c.unlock(C);
    await c.sync({ cap: 800 });
    await c.unlock({ cap: 10_000 });
    assert.deepEqual(
      r.calls.map((call) => call.deadline),
      [1000, 1300, 5300, 800, 5300],
    );
    assert.deepEqual(r.calls[2]?.interactive, true);
    await rejects('timeout', c.sync({ cap: 300 }));
    await rejects('timeout', c.unlock({ cap: 100 }));
    assert.equal(r.calls.length, 5, 'a cap already past starts no child');
  });

  test('the clock passed in is the one the real runner reads', async () => {
    const clock = new FakeClock();
    bw.scenario({ sync: { stdout: messageEnvelope('Syncing complete.'), requireKey: FAKE_KEY } });
    // A FakeClock at 0: deadlines near 0 mean nothing to Date.now(), so a runner reading Date.now() would time out at once.
    assert.equal(await commands({ now: () => clock.now() }).sync(C), undefined);
  });
});

describe('no key or value in any message', () => {
  test('the messages the tests saw hold no key and no fixture value', () => {
    assert.ok(seen.length > 10);
    for (const text of seen) for (const word of OUTPUT_WORDS) assert.ok(!text.includes(word), text);
  });
});

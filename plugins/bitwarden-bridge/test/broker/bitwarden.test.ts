import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { BackendError, type Backend, type SearchResult } from '../../src/broker/backend.ts';
import { createBitwardenBackend } from '../../src/broker/bitwarden.ts';
import { formatPath, parseFieldRef, parseItemRef } from '../../src/bw-ref.ts';
import { encodeAck, parseResponse, type FailureCode } from '../../src/protocol.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';
import {
  bankAccountItem,
  cardItem,
  failureEnvelope,
  itemEnvelope,
  listEnvelope,
  loginItem,
  messageEnvelope,
  passportItem,
  statusEnvelope,
  stringEnvelope,
} from '../fixtures/bw-envelopes.ts';
import { FakeClock } from './clock.ts';
import { FAKE_BW, FAKE_KEY, fakeBw, type FakeBw, type Scenario } from './fake-bw-helpers.ts';
import { call, harness, issue, redeemOpen, running, scriptedDialog, SESSION, waitFor, type Harness } from './harness.ts';

const EMAIL = 'user@example.test';
const SERVER = 'https://vault.example.test';
const ORG = '5d1c9a77-1111-4c2e-8a0b-3f6e2d7c9b00';
const LOGIN = 'a0000000-0000-4000-8000-000000000001';
const CARD = 'b0000000-0000-4000-8000-000000000001';
const BANK = 'a0000000-0000-4000-8000-000000000002';
const PASSPORT = 'a0000000-0000-4000-8000-000000000003';
const LATE = 'a0000000-0000-4000-8000-000000000004';
const R1 = '2026-12-01T10:00:00.000Z';
const R2 = '2026-12-07T10:00:00.000Z';

const SECRETS = [
  'invented-bw-password',
  'INVENTEDBWTOTPKEY',
  'invented-api-key-bw',
  'invented-token-a',
  'invented-token-b',
  'invented-card-number-4111',
  '987',
  'invented-bank-account-77',
  'invented-iban-bw',
  '4321',
  'invented-passport-no-5',
  'invented-login-notes',
];

function login(over: { revisionDate?: string; apiKeyName?: string } = {}): Record<string, unknown> {
  return loginItem({
    id: LOGIN,
    name: 'Deploy server',
    username: 'deploy',
    password: 'invented-bw-password',
    totp: 'INVENTEDBWTOTPKEY',
    uris: ['https://deploy.example.test', 'https://deploy-two.example.test'],
    notes: 'invented-login-notes',
    revisionDate: over.revisionDate ?? R1,
    fields: [
      { name: over.apiKeyName ?? 'API key', value: 'invented-api-key-bw', type: 1 },
      { name: 'token', value: 'invented-token-a', type: 0 },
      { name: 'Token', value: 'invented-token-b', type: 1 },
    ],
  });
}

const CARD_ITEM = cardItem({ id: CARD, name: 'Company card', organizationId: ORG, collectionIds: ['c-1'], card: { cardholderName: 'Invented Holder', number: 'invented-card-number-4111', code: '987' } });
const BANK_ITEM = bankAccountItem({ id: BANK, name: 'Payroll', bankAccount: { bankName: 'Invented Bank', accountNumber: 'invented-bank-account-77', iban: 'invented-iban-bw', pin: '4321' } });
const PASSPORT_ITEM = passportItem({ id: PASSPORT, name: 'Passport', passport: { surname: 'Example', givenName: 'Ada', passportNumber: 'invented-passport-no-5' } });

function scenario(o: { login?: Record<string, unknown> | 'gone'; extra?: Record<string, unknown>[] } = {}): Scenario {
  const loginNow = o.login ?? login();
  const items = [...(loginNow === 'gone' ? [] : [loginNow]), CARD_ITEM, BANK_ITEM, PASSPORT_ITEM, ...(o.extra ?? [])];
  const s: Scenario = {
    '--version': { stdout: '2026.11.2\n' },
    status: { stdout: statusEnvelope({ status: 'locked', userEmail: EMAIL, serverUrl: SERVER }) },
    'unlock --raw': { stdout: `${FAKE_KEY}\n` },
    sync: { stdout: messageEnvelope('Syncing complete.'), requireKey: FAKE_KEY },
    lock: { stdout: messageEnvelope('Your vault is locked.'), requireKey: FAKE_KEY },
    'list items': { stdout: listEnvelope(items), requireKey: FAKE_KEY },
    [`list items --organizationid ${ORG}`]: { stdout: listEnvelope([CARD_ITEM]), requireKey: FAKE_KEY },
    'list organizations': { stdout: listEnvelope([{ object: 'organization', id: ORG, name: 'Acme' }]), requireKey: FAKE_KEY },
    'list folders': { stdout: listEnvelope([{ object: 'folder', id: null, name: 'No Folder' }]), requireKey: FAKE_KEY },
    'list collections': { stdout: listEnvelope([{ object: 'collection', id: 'c-1', organizationId: ORG, name: 'Ops' }]), requireKey: FAKE_KEY },
    [`get item ${LOGIN}`]: loginNow === 'gone' ? { stdout: failureEnvelope('Not found.'), exit: 1 } : { stdout: itemEnvelope(loginNow), requireKey: FAKE_KEY },
    [`get totp ${LOGIN}`]: { stdout: stringEnvelope('492039'), requireKey: FAKE_KEY },
  };
  for (const item of items) {
    if (item !== loginNow) s[`get item ${String(item['id'])}`] = { stdout: itemEnvelope(item), requireKey: FAKE_KEY };
  }
  return s;
}

let bw: FakeBw;
let clock: FakeClock;
let backends: Backend[];

beforeEach(() => {
  bw = fakeBw('bitwarden-');
  clock = new FakeClock();
  clock.t = 1_000_000;
  backends = [];
});

afterEach(async () => {
  for (const b of backends) await b.forget('shutdown').catch(() => {});
  bw.cleanup();
});

function backend(): Backend {
  const b = createBitwardenBackend({ env: bw.env, bwPath: FAKE_BW, node: process.execPath, clock, log: () => {} });
  backends.push(b);
  return b;
}

function commandsRun(): string[] {
  return bw.starts().map((r) => (r.argv ?? []).filter((a) => a !== '--response').join(' '));
}

async function rejects(p: Promise<unknown>, code: FailureCode): Promise<BackendError> {
  let caught: unknown;
  try {
    await p;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BackendError, `expected ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.message);
  return caught;
}

function noSecret(value: unknown, what: string): void {
  const text = JSON.stringify(value);
  for (const s of SECRETS) assert.ok(!text.includes(s), `${what} holds ${s}`);
}

function roundTrips(ref: string, path?: string): void {
  if (path === undefined) {
    const p = parseItemRef(ref);
    assert.equal(`bw://${p.vault}/${p.item}`, ref);
    return;
  }
  const p = parseFieldRef(ref);
  assert.equal(formatPath(p.path), path);
  assert.equal(`bw://${p.vault}/${p.item}/${path}`, ref);
}

describe('the Bitwarden backend against the fake bw', () => {
  test('search by name and with fields; no value in the result', async () => {
    bw.scenario(scenario());
    const b = backend();
    const byName = await b.search({ query: 'deploy', deadline: clock.now() + 60_000 });
    assert.deepEqual(byName, {
      results: [{ ref: 'bw://~/Deploy server', vault: { id: null, name: 'My vault' }, item: { id: LOGIN, name: 'Deploy server', type: 'Login' } }],
      truncated: false,
    });
    const withFields = await b.search({ query: 'TOKEN', fields: true, deadline: clock.now() + 60_000 });
    assert.deepEqual(
      withFields.results.map((h) => h.field),
      [
        { path: 'fields/#2', ref: 'bw://~/Deploy server/fields/#2' },
        { path: 'fields/#3', ref: 'bw://~/Deploy server/fields/#3' },
      ],
    );
    const org = await b.search({ query: 'card', vault: 'Acme', deadline: clock.now() + 60_000 });
    assert.deepEqual(
      org.results.map((h) => [h.ref, h.collections]),
      [['bw://Acme/Company card', ['Ops']]],
    );
    const all: SearchResult[] = [byName, withFields, org];
    for (const r of all) {
      noSecret(r, 'search');
      for (const h of r.results) {
        roundTrips(h.ref);
        if (h.field !== undefined) roundTrips(h.field.ref, h.field.path);
      }
    }
    assert.deepEqual(commandsRun().slice(0, 4), ['--version', 'status', 'unlock --raw', 'sync']);
    assert.ok(commandsRun().includes(`list items --organizationid ${ORG}`));
  });

  test('describe of each item: paths, classes, canonical refs, no value', async () => {
    bw.scenario(scenario());
    const b = backend();
    const loginD = await b.describe(`bw://~/${LOGIN}`);
    assert.equal(loginD.ref, 'bw://~/Deploy server');
    assert.deepEqual(
      loginD.fields.map((f) => [f.path, f.cls]),
      [
        ['login/username', 'plain'],
        ['login/password', 'secret'],
        ['login/totp', 'plain'],
        ['login/uri/1', 'plain'],
        ['login/uri/2', 'plain'],
        ['notes', 'secret'],
        ['fields/API key', 'secret'],
        ['fields/#2', 'plain'],
        ['fields/#3', 'secret'],
      ],
    );
    const card = await b.describe('bw://acme/company card');
    assert.equal(card.ref, 'bw://Acme/Company card');
    assert.deepEqual(card.collections, ['Ops']);
    assert.deepEqual(
      card.fields.map((f) => [f.path, f.cls]),
      [
        ['card/holder', 'plain'],
        ['card/code', 'short'],
        ['card/number', 'secret'],
      ],
    );
    const bank = await b.describe('bw://~/Payroll');
    assert.deepEqual(
      bank.fields.map((f) => [f.path, f.cls]),
      [
        ['bank/bank-name', 'plain'],
        ['bank/account-number', 'secret'],
        ['bank/pin', 'short'],
        ['bank/iban', 'secret'],
      ],
    );
    const passport = await b.describe('bw://My vault/passport');
    assert.equal(passport.ref, 'bw://~/Passport');
    assert.deepEqual(
      passport.fields.map((f) => [f.path, f.cls]),
      [
        ['passport/surname', 'plain'],
        ['passport/given-name', 'plain'],
        ['passport/number', 'secret'],
      ],
    );
    for (const d of [loginD, card, bank, passport]) {
      noSecret(d, 'describe');
      roundTrips(d.ref);
      for (const f of d.fields) roundTrips(f.ref, f.path);
    }
    assert.ok(!commandsRun().some((c) => c.startsWith('get totp')), 'describe asks for no TOTP code');
  });

  test('resolve and fetch: a password, a TOTP code, a #n field, a card number, a bank account number', async () => {
    bw.scenario(scenario());
    const b = backend();
    const cases: [ref: string, value: string, path: string][] = [
      ['bw://~/Deploy server/login/password', 'invented-bw-password', 'login/password'],
      ['bw://~/Deploy server/login/totp', '492039', 'login/totp'],
      ['bw://~/Deploy server/fields/#3', 'invented-token-b', 'fields/#3'],
      [`bw://${ORG}/${CARD}/card/number`, 'invented-card-number-4111', 'card/number'],
      ['bw://~/Payroll/bank/account-number', 'invented-bank-account-77', 'bank/account-number'],
    ];
    for (const [ref, value, path] of cases) {
      const r = await b.resolve(ref);
      assert.equal(r.value, value, ref);
      assert.equal(r.target.path, path);
      assert.equal(r.target.account, `${EMAIL} · ${SERVER}`);
      roundTrips(r.target.ref, r.target.path);
      assert.equal(await b.fetch(r.target), value, ref);
    }
    assert.equal(commandsRun().filter((c) => c === `get totp ${LOGIN}`).length, 2, 'one code at issue, one at approve');
    assert.equal(b.account()?.email, EMAIL);
  });

  test('a revision change on a #n field, a renamed named field and a deleted item are field_gone', async () => {
    bw.scenario(scenario());
    const b = backend();
    const positional = (await b.resolve('bw://~/Deploy server/fields/#2')).target;
    assert.deepEqual(positional.binding, { kind: 'revision', revisionDate: R1 });
    const named = (await b.resolve('bw://~/Deploy server/fields/API key')).target;
    assert.deepEqual(named.binding, { kind: 'named', name: 'API key', type: 1 });
    const password = (await b.resolve('bw://~/Deploy server/login/password')).target;

    bw.scenario(scenario({ login: login({ revisionDate: R2 }) }));
    await rejects(b.fetch(positional), 'field_gone');
    assert.equal(await b.fetch(named), 'invented-api-key-bw');

    bw.scenario(scenario({ login: login({ revisionDate: R2, apiKeyName: 'API secret' }) }));
    await rejects(b.fetch(named), 'field_gone');

    bw.scenario(scenario({ login: 'gone' }));
    await rejects(b.fetch(password), 'field_gone');
  });

  test('a linked field pointed at a field of another class since issue is field_gone, without its value', async () => {
    const linked = (linkedId: number, revisionDate: string) =>
      loginItem({ id: LATE, name: 'Linked login', username: 'linked-user', password: 'invented-bw-password', revisionDate, fields: [{ name: 'login name', type: 3, linkedId }] });
    bw.scenario(scenario({ extra: [linked(100, R1)] }));
    const b = backend();
    const r = await b.resolve('bw://~/Linked login/fields/login name');
    assert.equal(r.value, 'linked-user');
    assert.equal(r.target.cls, 'plain');
    bw.scenario(scenario({ extra: [linked(101, R2)] }));
    const err = await rejects(b.fetch(r.target), 'field_gone');
    noSecret(err.message, 'the error');
  });

  test('an item moved to the trash is not_found by id at resolve and field_gone at approve, without its value', async () => {
    bw.scenario(scenario());
    const b = backend();
    const r = await b.resolve('bw://~/Deploy server/login/password');
    // bw get item <id> still returns an item in the trash, with deletedDate set; bw list items leaves it out.
    const trashedScenario = scenario({ login: { ...login({ revisionDate: R2 }), deletedDate: R2 } });
    trashedScenario['list items'] = { stdout: listEnvelope([CARD_ITEM, BANK_ITEM, PASSPORT_ITEM]), requireKey: FAKE_KEY };
    bw.scenario(trashedScenario);
    clock.t += 61_000;
    const gone = await rejects(b.fetch(r.target), 'field_gone');
    noSecret(gone.message, 'the error');
    assert.deepEqual(commandsRun().slice(-2), ['sync', `get item ${LOGIN}`]);
    const missing = await rejects(b.resolve(`bw://~/${LOGIN}/login/password`), 'not_found');
    noSecret(missing.message, 'the error');
  });

  test('resolve on a stale sync and an item added after it: one sync, then the hit', async () => {
    bw.scenario(scenario());
    const b = backend();
    await b.describe('bw://~/Deploy server');
    clock.t += 120_000;
    bw.scenario(scenario({ extra: [loginItem({ id: LATE, name: 'Late item', password: 'invented-bw-password' })] }));
    const before = bw.starts().length;
    const r = await b.resolve('bw://~/Late item/login/password');
    assert.equal(r.target.itemId, LATE);
    const after = commandsRun().slice(before);
    assert.equal(after.filter((c) => c === 'sync').length, 1, after.join(', '));
    assert.deepEqual(after, ['sync', 'list organizations', 'list folders', 'list collections', 'list items', `get item ${LATE}`]);
  });

  test('a RefError is bad_ref, and no bw starts', async () => {
    bw.scenario(scenario());
    const b = backend();
    await rejects(b.describe('op://~/Deploy server'), 'bad_ref');
    await rejects(b.describe('bw://~/Deploy server/login/password'), 'bad_ref');
    await rejects(b.resolve('bw://~/Deploy server'), 'bad_ref');
    await rejects(b.resolve('bw://~/Deploy server/card/pin'), 'bad_ref');
    assert.deepEqual(bw.starts(), []);
  });

  test('a search whose deadline has passed starts no bw and is timeout', async () => {
    bw.scenario(scenario());
    const b = backend();
    await rejects(b.search({ query: 'deploy', deadline: clock.now() }), 'timeout');
    await rejects(b.search({ query: 'deploy', deadline: clock.now() - 1 }), 'timeout');
    assert.deepEqual(bw.starts(), []);
  });

  test('account, busy and forget come from the session: forget runs no bw, and a later fetch unlocks again', async () => {
    bw.scenario(scenario());
    const b = backend();
    assert.equal(b.account(), undefined);
    assert.equal(b.busy(), false);
    const { target } = await b.resolve('bw://~/Deploy server/login/password');
    assert.deepEqual(b.account(), { email: EMAIL, server: SERVER });
    const before = commandsRun().length;
    await b.forget('idle');
    assert.equal(b.account(), undefined);
    assert.deepEqual(commandsRun().slice(before), [], 'no bw lock');
    assert.equal(await b.fetch(target), 'invented-bw-password');
    assert.deepEqual(commandsRun().slice(before), ['status', 'unlock --raw', 'sync', `get item ${LOGIN}`]);
    assert.deepEqual(b.account(), { email: EMAIL, server: SERVER });
  });

  test('abort refuses later work with the given code', async () => {
    bw.scenario(scenario());
    const b = backend();
    b.abort('displaced', 'Another broker took over.');
    await rejects(b.describe('bw://~/Payroll'), 'displaced');
    assert.deepEqual(bw.starts(), []);
  });
});

describe('the broker on this backend, with the fake bw', () => {
  let h: Harness | undefined;

  afterEach(() => {
    h?.cleanup();
    h = undefined;
  });

  const v = PROTOCOL_VERSION;
  const PASSWORD_REF = 'bw://~/Deploy server/login/password';

  async function account(path: string): Promise<unknown> {
    const res = await call(path, { v, op: 'status' });
    assert.ok(res !== null && res.ok && res.op === 'status');
    return res.account;
  }

  test('the idle window forgets the key with no bw lock and the broker stays; the approved fetch unlocks again; the idle exit runs no bw lock', { timeout: 15_000 }, async () => {
    bw.scenario(scenario());
    const w = scriptedDialog();
    h = harness({ backend: backend(), idleMs: 150, dialog: w.dialog, attributionWaitMs: 2000, recheckMs: 20 });
    await h.start();
    const path = h.options.socketPath;
    const [id = ''] = await issue(path, { ref: PASSWORD_REF });
    assert.deepEqual(await account(path), { email: EMAIL, server: SERVER });

    // A live ticket keeps the broker past the idle window; it forgets its key.
    let polls = 0;
    while ((await account(path)) !== null) {
      assert.ok(++polls < 200, 'the idle window forgot the key');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(h.exits, [], 'the broker stays');
    assert.equal(commandsRun().includes('lock'), false, 'no bw lock at the idle window');
    const before = commandsRun().length;

    running(h.stateDir, `T="$(bw-bridge redeem ${id})" && curl`);
    const { socket, lines } = await redeemOpen(path, id);
    await waitFor('the window', () => w.shown.length === 1);
    w.shown[0]?.answer('approve');
    assert.deepEqual(parseResponse((await lines.next()) ?? '', 'redeem'), { ok: true, op: 'redeem', value: 'invented-bw-password' });
    socket.write(encodeAck('received'));
    socket.end(encodeAck('delivered'));
    await once(socket, 'close');
    assert.deepEqual(commandsRun().slice(before), ['status', 'unlock --raw', 'sync', `get item ${LOGIN}`], 'the approved fetch unlocked again');

    // Released, nothing keeps the broker: the idle window ends it.
    await call(path, { v, op: 'release', session: SESSION, tickets: [id] });
    await waitFor('the idle exit', () => h?.exits.length === 1, 5000);
    assert.deepEqual(h.exits, [0]);
    assert.equal(commandsRun().includes('lock'), false, 'no bw lock at the idle exit');
  });
});

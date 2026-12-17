import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BackendError, type FieldTarget } from '../../src/broker/backend.ts';
import {
  canonicalItem,
  canonicalVault,
  describeItem,
  fetchField,
  nameable,
  resolveField,
  resolveItem,
  resolveVault,
  vaultLabel,
  withRetry,
} from '../../src/broker/bw-lookup.ts';
import { search } from '../../src/broker/bw-search.ts';
import type { Names } from '../../src/broker/session-key.ts';
import { formatPath, MAX_REF_LENGTH, parseFieldRef, parseItemRef } from '../../src/bw-ref.ts';
import type { FailureCode } from '../../src/protocol.ts';
import { bankAccountItem, cardItem, identityItem, loginItem, passportItem, secureNoteItem } from '../fixtures/bw-envelopes.ts';
import { emptyVault, fakeVault, type FakeVault, type VaultData } from './fake-vault.ts';

const ACME = '5d1c9a77-1111-4c2e-8a0b-3f6e2d7c9b00';
const TILDE_ORG = '6e2d0b88-2222-4d3f-9b1c-4a7f3e8d0c11';
const LONG_ORG = '7f3e1c99-3333-4e4a-8c2d-5b8a4f9e1d22';
const NEW_ORG = '8a4f2daa-4444-4f5b-9d3e-6c9b5a0f2e33';
const UUID_LIKE = '9b5a3ebb-5555-4a6c-8e4f-7d0c6b1a3f44';

const LOGIN = 'a0000000-0000-4000-8000-000000000001';
const MAIL_1 = 'a0000000-0000-4000-8000-000000000002';
const MAIL_2 = 'a0000000-0000-4000-8000-000000000003';
const BELL = 'a0000000-0000-4000-8000-000000000004';
const LONG = 'a0000000-0000-4000-8000-000000000005';
const UUID_NAMED = 'a0000000-0000-4000-8000-000000000006';
const SLASHED = 'a0000000-0000-4000-8000-000000000007';
const NOTE = 'a0000000-0000-4000-8000-000000000008';
const PLAIN = 'a0000000-0000-4000-8000-000000000009';
const CARD = 'b0000000-0000-4000-8000-000000000001';
const HIDDEN = 'b0000000-0000-4000-8000-000000000002';
const BANK = 'b0000000-0000-4000-8000-000000000003';
const TILDE_ITEM = 'c0000000-0000-4000-8000-000000000001';
const LONG_FIELD_ITEM = 'd0000000-0000-4000-8000-000000000001';
const LATE = 'e0000000-0000-4000-8000-000000000001';

const R1 = '2026-12-01T10:00:00.000Z';
const R2 = '2026-12-05T10:00:00.000Z';
const LONG_ORG_NAME = `Long ${'o'.repeat(115)}`;
const LONG_FIELD_NAME = 'f'.repeat(900);

/** Every value of the fixture; none may appear in a describe result. */
const VALUES = [
  'invented-password-1',
  'INVENTEDTOTPKEY',
  'invented note text',
  'invented-api-key-value',
  'eu-invented',
  'invented-token-one',
  'invented-token-two',
  'invented-slash',
  'invented-hash',
  'invented-uuid-name',
  'invented-empty-name',
  '1234',
  'invented-recovery-codes',
  '4111invented1111',
  '987',
  'invented-account-0042',
  'invented-iban-0099',
  'invented-long-field',
  'invented-org-secret',
  'invented-passport-777',
];

function loginFields() {
  return [
    { name: 'API key', value: 'invented-api-key-value', type: 1 as const },
    { name: 'region', value: 'eu-invented', type: 0 as const },
    { name: 'Token', value: 'invented-token-one', type: 1 as const },
    { name: 'token', value: 'invented-token-two', type: 0 as const },
    { name: 'a/b', value: 'invented-slash', type: 0 as const },
    { name: '#tag', value: 'invented-hash', type: 0 as const },
    { name: UUID_LIKE, value: 'invented-uuid-name', type: 0 as const },
    { name: '', value: 'invented-empty-name', type: 0 as const },
    { name: 'pin', value: '1234', type: 1 as const },
    { name: 'odd link', type: 3 as const, linkedId: 999 },
    { name: 'user link', type: 3 as const, linkedId: 100 },
    { name: 'flag', value: 'true', type: 2 as const },
    { name: 'empty', value: '', type: 0 as const },
  ];
}

function vaultData(): VaultData {
  return emptyVault({
    organizations: [
      { id: ACME, name: 'Acme' },
      { id: TILDE_ORG, name: '~' },
      { id: LONG_ORG, name: LONG_ORG_NAME },
    ],
    folders: [{ id: 'f-1', name: 'Work' }],
    collections: [{ id: 'c-1', name: 'Ops', organizationId: ACME }],
    items: [
      loginItem({
        id: LOGIN,
        name: 'Deploy server',
        folderId: 'f-1',
        username: 'deploy',
        password: 'invented-password-1',
        totp: 'INVENTEDTOTPKEY',
        uris: ['https://deploy.example.test', '', 'https://deploy3.example.test'],
        notes: 'invented note text',
        reprompt: 1,
        revisionDate: R1,
        fields: loginFields(),
      }),
      loginItem({ id: MAIL_1, name: 'Mail', username: 'mail-one' }),
      loginItem({ id: MAIL_2, name: 'mail', username: 'mail-two' }),
      loginItem({ id: BELL, name: 'a\u0007b', username: 'bell-user' }),
      loginItem({ id: LONG, name: 'x'.repeat(MAX_REF_LENGTH), username: 'long-user' }),
      loginItem({ id: UUID_NAMED, name: UUID_LIKE }),
      loginItem({ id: SLASHED, name: 'ops/db' }),
      loginItem({ id: PLAIN, name: 'Short pass', password: 'abc' }),
      secureNoteItem({ id: NOTE, name: 'Recovery codes', notes: 'invented-recovery-codes' }),
      cardItem({ id: CARD, name: 'Company card', organizationId: ACME, collectionIds: ['c-1', 'c-gone'], card: { cardholderName: 'Invented Holder', brand: 'Visa', number: '4111invented1111', code: '987' } }),
      loginItem({ id: HIDDEN, name: 'Shared admin', organizationId: ACME, username: 'admin', password: 'never', totp: 'never', hidePasswords: true, fields: [{ name: 'secret', value: 'invented-org-secret', type: 1 }] }),
      bankAccountItem({ id: BANK, name: 'Payroll account', organizationId: ACME, bankAccount: { bankName: 'Invented Bank', accountNumber: 'invented-account-0042', iban: 'invented-iban-0099' } }),
      loginItem({ id: TILDE_ITEM, name: 'Tilde item', organizationId: TILDE_ORG, password: 'invented-password-1' }),
      loginItem({ id: LONG_FIELD_ITEM, name: 'Long field', organizationId: LONG_ORG, revisionDate: R1, fields: [{ name: LONG_FIELD_NAME, value: 'invented-long-field', type: 0 }] }),
      passportItem({ id: 'b0000000-0000-4000-8000-000000000004', name: 'Passport', organizationId: ACME, passport: { surname: 'Example', passportNumber: 'invented-passport-777' } }),
    ],
    totp: { [LOGIN]: '492039' },
  });
}

function names(orgs: [string, string][]): Names {
  return { organizations: new Map(orgs), folders: new Map(), collections: new Map() };
}

async function rejects(p: Promise<unknown>, code: FailureCode, message?: RegExp): Promise<BackendError> {
  let caught: unknown;
  try {
    await p;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BackendError, `expected ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.message);
  if (message !== undefined) assert.match(caught.message, message);
  return caught;
}

function throwsCode(fn: () => unknown, code: FailureCode, message?: RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BackendError, `expected ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.message);
  if (message !== undefined) assert.match(caught.message, message);
}

/** A ref the lookup emitted parses back to the segments it was built from. */
function roundTripsItem(ref: string): void {
  const p = parseItemRef(ref);
  assert.equal(`bw://${p.vault}/${p.item}`, ref);
}

function roundTripsField(ref: string, path: string): void {
  const p = parseFieldRef(ref);
  assert.equal(formatPath(p.path), path);
  assert.equal(`bw://${p.vault}/${p.item}/${path}`, ref);
}

function setup(over: { lastSync?: number } = {}): FakeVault {
  const now = 10_000_000;
  return fakeVault(vaultData(), { now, lastSync: over.lastSync ?? now });
}

async function describeRef(v: FakeVault, ref: string) {
  return describeItem(v.job(), v.session, parseItemRef(ref));
}

async function resolveRef(v: FakeVault, ref: string) {
  return resolveField(v.job(), v.session, parseFieldRef(ref));
}

describe('vault segment', () => {
  const orgs = names([
    [ACME, 'Acme'],
    [TILDE_ORG, '~'],
    ['11111111-1111-4111-8111-111111111111', 'Twin'],
    ['22222222-2222-4222-8222-222222222222', 'twin'],
  ]);

  test('~ is the personal vault, even beside an organization named ~', () => {
    assert.deepEqual(resolveVault('~', orgs), { organizationId: null, name: 'My vault' });
  });

  test('a UUID is the organization with that id exactly, else not_found', () => {
    assert.deepEqual(resolveVault(ACME, orgs), { organizationId: ACME, name: 'Acme' });
    throwsCode(() => resolveVault(NEW_ORG, orgs), 'not_found');
  });

  test('my vault, personal and private are the personal vault when no organization has that name', () => {
    for (const alias of ['my vault', 'My Vault', 'personal', 'PERSONAL', 'Private']) {
      assert.deepEqual(resolveVault(alias, orgs), { organizationId: null, name: 'My vault' }, alias);
    }
  });

  test('an alias names the organization of that name when one exists; several are ambiguous', () => {
    const one = names([[ACME, 'Personal']]);
    assert.deepEqual(resolveVault('personal', one), { organizationId: ACME, name: 'Personal' });
    assert.deepEqual(resolveVault('private', one), { organizationId: null, name: 'My vault' });
    const two = names([
      [ACME, 'Private'],
      [NEW_ORG, 'private'],
    ]);
    const err = (() => {
      try {
        resolveVault('PRIVATE', two);
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    assert.ok(err instanceof BackendError && err.code === 'ambiguous');
    assert.ok(err.message.includes(ACME) && err.message.includes(NEW_ORG), err.message);
  });

  test('other text: one organization by case-insensitive name, several ambiguous listing ids, none not_found', () => {
    assert.deepEqual(resolveVault('ACME', orgs), { organizationId: ACME, name: 'Acme' });
    throwsCode(() => resolveVault('Twin', orgs), 'ambiguous', /11111111-1111-4111-8111-111111111111.*22222222-2222-4222-8222-222222222222/);
    throwsCode(() => resolveVault('Nobody', orgs), 'not_found');
  });

  test('canonicalVault: ~ for personal; a unique safe name; else the id', () => {
    const all = names([
      [ACME, 'Acme'],
      [TILDE_ORG, '~'],
      ['11111111-1111-4111-8111-111111111111', 'Twin'],
      ['22222222-2222-4222-8222-222222222222', 'TWIN'],
      ['33333333-3333-4333-8333-333333333333', 'a/b'],
      ['44444444-4444-4444-8444-444444444444', 'Personal'],
      ['55555555-5555-4555-8555-555555555555', UUID_LIKE],
      ['66666666-6666-4666-8666-666666666666', 'bell\u0007'],
      ['77777777-7777-4777-8777-777777777777', 'y'.repeat(MAX_REF_LENGTH)],
      ['88888888-8888-4888-8888-888888888888', 'my vault'],
    ]);
    assert.equal(canonicalVault(null, all), '~');
    assert.equal(canonicalVault(ACME, all), 'Acme');
    for (const id of [TILDE_ORG, '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888']) {
      assert.equal(canonicalVault(id, all), id);
    }
    assert.equal(canonicalVault(NEW_ORG, all), NEW_ORG, 'an organization missing from the names');
  });

  test('nameable: non-empty, no slash, no control character, not a UUID, short enough', () => {
    assert.equal(nameable('Deploy server'), true);
    for (const bad of ['', 'a/b', 'a\u0000b', 'a\u001fb', 'a\u007fb', UUID_LIKE, UUID_LIKE.toUpperCase(), 'z'.repeat(MAX_REF_LENGTH)]) {
      assert.equal(nameable(bad), false, JSON.stringify(bad.slice(0, 40)));
    }
  });

  test('nameable: a C1 control, U+2028 or U+2029 is refused, so the canonical ref falls back to the id; format characters are kept', () => {
    for (const bad of ['a\u0080b', 'a\u0085b', 'a\u009fb', 'a\u2028b', 'a\u2029b']) {
      assert.equal(nameable(bad), false, JSON.stringify(bad));
      assert.equal(canonicalItem({ id: LOGIN, name: bad }, new Map([[bad.toLowerCase(), [LOGIN]]])), LOGIN, JSON.stringify(bad));
      assert.equal(canonicalVault(ACME, names([[ACME, bad]])), ACME, JSON.stringify(bad));
    }
    for (const good of ['a\u200db', '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}', 'a\u200fb', 'a\u202eb']) {
      assert.equal(nameable(good), true, JSON.stringify(good));
      assert.equal(canonicalItem({ id: LOGIN, name: good }, new Map([[good.toLowerCase(), [LOGIN]]])), good, JSON.stringify(good));
    }
  });
});

describe('item segment', () => {
  test('a UUID reads the item by id; its organization must be the vault', async () => {
    const v = setup();
    const item = await resolveItem(v.job(), v.session, { organizationId: null, name: 'My vault' }, LOGIN);
    assert.equal(item.name, 'Deploy server');
    assert.deepEqual(v.commands(), [`get item ${LOGIN}`]);
    await rejects(resolveItem(v.job(), v.session, { organizationId: ACME, name: 'Acme' }, LOGIN), 'not_found');
    await rejects(resolveItem(v.job(), v.session, { organizationId: null, name: 'My vault' }, CARD), 'not_found');
    await rejects(resolveItem(v.job(), v.session, { organizationId: null, name: 'My vault' }, LATE), 'not_found');
  });

  test("a name goes through the vault's name index: one, several (ambiguous listing ids), none", async () => {
    const v = setup();
    const personal = { organizationId: null, name: 'My vault' };
    assert.equal((await resolveItem(v.job(), v.session, personal, 'deploy SERVER')).id, LOGIN);
    assert.deepEqual(v.commands(), ['list items', `get item ${LOGIN}`]);
    const err = await rejects(resolveItem(v.job(), v.session, personal, 'MAIL'), 'ambiguous');
    assert.ok(err.message.includes(MAIL_1) && err.message.includes(MAIL_2), err.message);
    await rejects(resolveItem(v.job(), v.session, personal, 'Company card'), 'not_found');
    assert.equal((await resolveItem(v.job(), v.session, { organizationId: ACME, name: 'Acme' }, 'company card')).id, CARD);
    assert.equal(v.commands().filter((c) => c === 'list items').length, 1, 'the index is cached');
  });

  test('canonicalItem: the name when it is safe and the index holds exactly this id under it; else the id', () => {
    const index = new Map([
      ['deploy server', [LOGIN]],
      ['mail', [MAIL_1, MAIL_2]],
    ]);
    assert.equal(canonicalItem({ id: LOGIN, name: 'Deploy server' }, index), 'Deploy server');
    assert.equal(canonicalItem({ id: MAIL_1, name: 'Mail' }, index), MAIL_1);
    assert.equal(canonicalItem({ id: LATE, name: 'Deploy server' }, index), LATE, 'an item reached by id that the index does not hold');
    assert.equal(canonicalItem({ id: LATE, name: 'Unlisted' }, index), LATE);
    assert.equal(canonicalItem({ id: SLASHED, name: 'ops/db' }, new Map([['ops/db', [SLASHED]]])), SLASHED);
    assert.equal(canonicalItem({ id: UUID_NAMED, name: UUID_LIKE }, new Map([[UUID_LIKE, [UUID_NAMED]]])), UUID_NAMED);
  });

  test('an item reached by id whose id is missing from the index comes out in the id form', async () => {
    const v = setup();
    // The item exists locally for `get item`, but the listing the index was built from lacks it.
    await v.session.nameIndex(v.job(), null);
    v.local.items.push(loginItem({ id: LATE, name: 'Late item' }));
    const d = await describeRef(v, `bw://~/${LATE}`);
    assert.equal(d.ref, `bw://~/${LATE}`);
  });

  test('a control character in a name, a name of MAX_REF_LENGTH characters and an organization named ~ come out in the id form and round-trip', async () => {
    const v = setup();
    const bell = await describeRef(v, `bw://~/${BELL}`);
    assert.equal(bell.ref, `bw://~/${BELL}`);
    const long = await describeRef(v, `bw://~/${LONG}`);
    assert.equal(long.ref, `bw://~/${LONG}`);
    const tilde = await describeRef(v, `bw://${TILDE_ORG}/Tilde item`);
    assert.equal(tilde.ref, `bw://${TILDE_ORG}/Tilde item`);
    assert.deepEqual(tilde.vault, { id: TILDE_ORG, name: '~' });
    for (const d of [bell, long, tilde]) {
      roundTripsItem(d.ref);
      for (const f of d.fields) roundTripsField(f.ref, f.path);
    }
    const r = await resolveRef(v, `bw://${TILDE_ORG}/${TILDE_ITEM}/login/password`);
    assert.equal(r.target.ref, `bw://${TILDE_ORG}/Tilde item/login/password`);
    roundTripsField(r.target.ref, r.target.path);
  });

  test('a C1 control, U+2028 or U+2029 in an item or field name gives the id form; a joiner or a bidi mark keeps the name', async () => {
    const v = setup();
    const breaking = ['\u0080', '\u0085', '\u009f', '\u2028', '\u2029'].map((ch, i) => ({ id: `e0000000-0000-4000-8000-00000000000${i + 1}`, name: `Deploy${ch}x` }));
    const kept = { id: 'e0000000-0000-4000-8000-000000000009', name: 'Team\u200dOps\u200f' };
    for (const { id, name } of [...breaking, kept]) v.local.items.push(loginItem({ id, name, fields: [{ name, value: 'invented-field-value', type: 1 }] }));
    for (const { id } of breaking) {
      const d = await describeRef(v, `bw://~/${id}`);
      assert.equal(d.ref, `bw://~/${id}`);
      const custom = d.fields.find((f) => f.path.startsWith('fields/'));
      assert.equal(custom?.path, 'fields/#1', id);
      assert.equal(custom?.ref, `bw://~/${id}/fields/#1`, id);
    }
    const d = await describeRef(v, `bw://~/${kept.id}`);
    assert.equal(d.ref, `bw://~/${kept.name}`);
    const custom = d.fields.find((f) => f.path.startsWith('fields/'));
    assert.equal(custom?.path, `fields/${kept.name}`);
    roundTripsItem(d.ref);
    for (const f of d.fields) roundTripsField(f.ref, f.path);
  });
});

describe('miss retry', () => {
  const STALE = 10_000_000 - 120_000;

  test('a vault miss on a stale sync syncs once, looks again, then hits', async () => {
    const v = setup({ lastSync: STALE });
    const server = vaultData();
    server.organizations.push({ id: NEW_ORG, name: 'Newco' });
    server.items.push(loginItem({ id: LATE, name: 'Fresh', organizationId: NEW_ORG, password: 'invented-password-1' }));
    v.server = server;
    const d = await withRetry(v.job(), v.session, () => describeRef(v, 'bw://Newco/Fresh'));
    assert.equal(d.ref, 'bw://Newco/Fresh');
    assert.deepEqual(
      v.commands().filter((c) => c === 'sync' || c === 'list organizations'),
      ['list organizations', 'sync', 'list organizations'],
    );
  });

  test('an item miss on a stale sync syncs once, looks again, then hits', async () => {
    const v = setup({ lastSync: STALE });
    const server = vaultData();
    server.items.push(loginItem({ id: LATE, name: 'Fresh', password: 'invented-password-1' }));
    v.server = server;
    const r = await withRetry(v.job(), v.session, () => resolveRef(v, 'bw://~/Fresh/login/password'));
    assert.equal(r.target.itemId, LATE);
    assert.equal(v.commands().filter((c) => c === 'sync').length, 1);
    assert.equal(v.commands().filter((c) => c === 'list items').length, 2, 'the index was listed again after the sync');
  });

  test('a field miss on a stale sync syncs once, looks again, then hits', async () => {
    const v = setup({ lastSync: STALE });
    const server = vaultData();
    const login = server.items.find((i) => i['id'] === LOGIN) as Record<string, unknown>;
    (login['fields'] as unknown[]).push({ name: 'new field', value: 'invented-new-field', type: 0, linkedId: null });
    v.server = server;
    const r = await withRetry(v.job(), v.session, () => resolveRef(v, 'bw://~/Deploy server/fields/new field'));
    assert.equal(r.value, 'invented-new-field');
    assert.equal(v.commands().filter((c) => c === 'sync').length, 1);
    assert.equal(v.commands().filter((c) => c === `get item ${LOGIN}`).length, 2);
  });

  test('a miss on a fresh sync does not sync and is not_found', async () => {
    const v = setup();
    v.server = vaultData();
    v.server.items.push(loginItem({ id: LATE, name: 'Fresh' }));
    await rejects(withRetry(v.job(), v.session, () => resolveRef(v, 'bw://~/Fresh/login/password')), 'not_found');
    await rejects(withRetry(v.job(), v.session, () => describeRef(v, 'bw://Newco/Fresh')), 'not_found');
    await rejects(withRetry(v.job(), v.session, () => resolveRef(v, 'bw://~/Deploy server/fields/new field')), 'not_found');
    assert.equal(v.commands().includes('sync'), false);
  });

  test('a failure other than not_found is not retried', async () => {
    const v = setup({ lastSync: STALE });
    await rejects(withRetry(v.job(), v.session, () => describeRef(v, 'bw://~/Mail')), 'ambiguous');
    assert.equal(v.commands().includes('sync'), false);
  });
});

describe('fields of an item (describe)', () => {
  test('a login: standard fields, TOTP, URIs, notes, then custom fields with canonical paths and refs', async () => {
    const v = setup();
    const d = await describeRef(v, `bw://~/${LOGIN}`);
    assert.equal(d.ref, 'bw://~/Deploy server');
    assert.deepEqual(d.vault, { id: null, name: 'My vault' });
    assert.deepEqual(d.item, { id: LOGIN, name: 'Deploy server', type: 'Login' });
    assert.equal(d.folder, 'Work');
    assert.deepEqual(d.collections, []);
    assert.equal(d.reprompt, true);
    assert.deepEqual(
      d.fields.map((f) => [f.path, f.cls, f.type]),
      [
        ['login/username', 'plain', 'Login'],
        ['login/password', 'secret', 'Login'],
        ['login/totp', 'plain', 'Login'],
        ['login/uri/1', 'plain', 'Login'],
        ['login/uri/3', 'plain', 'Login'],
        ['notes', 'secret', 'Login'],
        ['fields/API key', 'secret', 'Hidden field'],
        ['fields/region', 'plain', 'Text field'],
        ['fields/#3', 'secret', 'Hidden field'],
        ['fields/#4', 'plain', 'Text field'],
        ['fields/#5', 'plain', 'Text field'],
        ['fields/#6', 'plain', 'Text field'],
        ['fields/#7', 'plain', 'Text field'],
        ['fields/#8', 'plain', 'Text field'],
        ['fields/pin', 'short', 'Hidden field'],
        ['fields/user link', 'plain', 'Linked field'],
        ['fields/flag', 'plain', 'Boolean field'],
      ],
    );
    for (const f of d.fields) {
      assert.equal(f.ref, `bw://~/Deploy server/${f.path}`);
      roundTripsField(f.ref, f.path);
    }
    assert.deepEqual(
      d.fields.map((f) => f.label),
      ['Username', 'Password', 'TOTP', 'URI 1', 'URI 3', 'Notes', 'API key', 'region', 'Token', 'token', 'a/b', '#tag', UUID_LIKE, '#8', 'pin', 'user link', 'flag'],
    );
  });

  test('an organization card: vault by name, collections by name or id, short secrets', async () => {
    const v = setup();
    const d = await describeRef(v, 'bw://acme/company card');
    assert.equal(d.ref, 'bw://Acme/Company card');
    assert.deepEqual(d.vault, { id: ACME, name: 'Acme' });
    assert.equal(d.folder, undefined);
    assert.deepEqual(d.collections, ['Ops', 'c-gone']);
    assert.equal(d.reprompt, false);
    assert.deepEqual(
      d.fields.map((f) => [f.path, f.cls]),
      [
        ['card/holder', 'plain'],
        ['card/code', 'short'],
        ['card/brand', 'plain'],
        ['card/number', 'secret'],
      ],
    );
  });

  test('values the organization hides are listed with class hidden, TOTP included', async () => {
    const v = setup();
    const d = await describeRef(v, 'bw://Acme/Shared admin');
    assert.deepEqual(
      d.fields.map((f) => [f.path, f.cls]),
      [
        ['login/username', 'plain'],
        ['login/password', 'hidden'],
        ['login/totp', 'hidden'],
        ['fields/secret', 'hidden'],
      ],
    );
  });

  test('a secure note lists its notes; a bank account and a passport their rows', async () => {
    const v = setup();
    const note = await describeRef(v, 'bw://~/Recovery codes');
    assert.deepEqual(
      note.fields.map((f) => [f.path, f.cls, f.type]),
      [['notes', 'secret', 'Secure note']],
    );
    const bank = await describeRef(v, 'bw://Acme/Payroll account');
    assert.deepEqual(
      bank.fields.map((f) => [f.path, f.cls]),
      [
        ['bank/bank-name', 'plain'],
        ['bank/account-number', 'secret'],
        ['bank/iban', 'secret'],
      ],
    );
    const passport = await describeRef(v, 'bw://Acme/Passport');
    assert.deepEqual(
      passport.fields.map((f) => [f.path, f.cls]),
      [
        ['passport/surname', 'plain'],
        ['passport/number', 'secret'],
      ],
    );
  });

  test('no value leaves describe', async () => {
    const v = setup();
    const refs = [`bw://~/${LOGIN}`, 'bw://Acme/Company card', 'bw://Acme/Shared admin', 'bw://~/Recovery codes', 'bw://Acme/Payroll account', 'bw://Acme/Passport', `bw://${LONG_ORG}/Long field`, 'bw://~/Short pass'];
    const text = JSON.stringify(await Promise.all(refs.map((r) => describeRef(v, r))));
    for (const value of [...VALUES, 'abc', '492039']) assert.ok(!text.includes(value), `describe leaked ${value}`);
    assert.ok(!v.commands().some((c) => c.startsWith('get totp')), 'describe asks bw for no TOTP code');
  });

  test('the name of a vault or an item that is not safe gives the id form', async () => {
    const v = setup();
    assert.equal((await describeRef(v, `bw://~/${SLASHED}`)).ref, `bw://~/${SLASHED}`);
    assert.equal((await describeRef(v, `bw://~/${UUID_NAMED}`)).ref, `bw://~/${UUID_NAMED}`);
    assert.equal((await describeRef(v, `bw://~/${MAIL_1}`)).ref, `bw://~/${MAIL_1}`);
    assert.equal((await describeRef(v, `bw://Personal/Deploy server`)).ref, 'bw://~/Deploy server');
  });

  test('a field ref over the length limit with names comes out in the all-id form', async () => {
    const v = setup();
    const d = await describeRef(v, `bw://${LONG_ORG}/${LONG_FIELD_ITEM}`);
    assert.equal(d.ref, `bw://${LONG_ORG_NAME}/Long field`);
    assert.deepEqual(
      d.fields.map((f) => [f.path, f.ref]),
      [['fields/#1', `bw://${LONG_ORG}/${LONG_FIELD_ITEM}/fields/#1`]],
    );
    for (const f of d.fields) roundTripsField(f.ref, f.path);
  });
});

describe('field resolution (resolve)', () => {
  test('a standard field: value, canonical ref, fixed binding, the window details', async () => {
    const v = setup();
    const r = await resolveRef(v, `bw://my vault/${LOGIN}/login/password`);
    assert.equal(r.value, 'invented-password-1');
    assert.deepEqual(r.target, {
      ref: 'bw://~/Deploy server/login/password',
      itemId: LOGIN,
      organizationId: null,
      vault: 'My vault',
      folder: 'Work',
      collections: [],
      item: 'Deploy server',
      itemType: 'Login',
      reprompt: true,
      path: 'login/password',
      cls: 'secret',
      binding: { kind: 'fixed' },
      account: 'user@example.test · https://vault.example.test',
    } satisfies FieldTarget);
  });

  test('the vault row: My vault for the personal vault, "<name> (organization)" for an organization', async () => {
    const v = setup();
    assert.equal((await resolveRef(v, 'bw://~/Deploy server/login/password')).target.vault, 'My vault');
    assert.equal((await resolveRef(v, `bw://${ACME}/${CARD}/card/number`)).target.vault, 'Acme (organization)');
    assert.equal((await resolveRef(v, `bw://${TILDE_ORG}/Tilde item/login/password`)).target.vault, '~ (organization)');
  });

  test('an organization named My vault does not look like the personal vault; search and describe keep the plain name', async () => {
    const org = '0c1d2e3f-6666-4b7c-8d9e-0f1a2b3c4d55';
    const personal = 'a0000000-0000-4000-8000-00000000000b';
    const shared = 'a0000000-0000-4000-8000-00000000000c';
    const v = fakeVault(
      emptyVault({
        organizations: [{ id: org, name: 'My vault' }],
        items: [
          loginItem({ id: personal, name: 'GitHub', password: 'invented-personal-password' }),
          loginItem({ id: shared, name: 'GitHub', organizationId: org, password: 'invented-org-password' }),
        ],
      }),
      { now: 10_000_000 },
    );
    const mine = (await resolveRef(v, 'bw://~/GitHub/login/password')).target;
    const theirs = (await resolveRef(v, 'bw://My vault/GitHub/login/password')).target;
    assert.equal(theirs.organizationId, org);
    assert.equal(mine.vault, 'My vault');
    assert.equal(theirs.vault, 'My vault (organization)');
    const d = await describeRef(v, `bw://${org}/GitHub`);
    assert.deepEqual(d.vault, { id: org, name: 'My vault' });
    const hits = await search(v.job(10_060_000), v.session, { query: 'github', deadline: 10_060_000 }, () => v.now);
    assert.deepEqual(
      hits.results.map((h) => h.vault),
      [
        { id: null, name: 'My vault' },
        { id: org, name: 'My vault' },
      ],
    );
  });

  test('the vault row of an organization whose name is not known shows its id', () => {
    assert.equal(vaultLabel(null, names([])), 'My vault');
    assert.equal(vaultLabel(ACME, names([[ACME, 'Acme']])), 'Acme (organization)');
    assert.equal(vaultLabel(ACME, names([])), `${ACME} (organization)`);
  });

  test('the group must match the item type', async () => {
    const v = setup();
    await rejects(resolveRef(v, 'bw://~/Deploy server/card/number'), 'not_found', /this item is a Login/);
    await rejects(resolveRef(v, 'bw://~/Recovery codes/login/password'), 'not_found', /this item is a Secure note/);
  });

  test('a card number and a bank account number of an organization', async () => {
    const v = setup();
    const card = await resolveRef(v, `bw://${ACME}/${CARD}/card/number`);
    assert.equal(card.value, '4111invented1111');
    assert.equal(card.target.ref, 'bw://Acme/Company card/card/number');
    assert.deepEqual(card.target.collections, ['Ops', 'c-gone']);
    assert.equal(card.target.cls, 'secret');
    const bank = await resolveRef(v, 'bw://Acme/Payroll account/bank/account-number');
    assert.equal(bank.value, 'invented-account-0042');
    assert.equal(bank.target.itemType, 'Bank account');
  });

  test('a URI by position is bound to the revision; a missing one is not_found', async () => {
    const v = setup();
    const r = await resolveRef(v, 'bw://~/Deploy server/login/uri/3');
    assert.equal(r.value, 'https://deploy3.example.test');
    assert.equal(r.target.cls, 'plain');
    assert.deepEqual(r.target.binding, { kind: 'revision', revisionDate: R1 });
    await rejects(resolveRef(v, 'bw://~/Deploy server/login/uri/2'), 'not_found');
    await rejects(resolveRef(v, 'bw://~/Deploy server/login/uri/4'), 'not_found');
  });

  test('TOTP: a present key asks bw for the current code; hidden is no_permission; none is not_found', async () => {
    const v = setup();
    const r = await resolveRef(v, 'bw://~/Deploy server/login/totp');
    assert.equal(r.value, '492039');
    assert.equal(r.target.cls, 'plain');
    assert.deepEqual(r.target.binding, { kind: 'fixed' });
    assert.ok(v.commands().includes(`get totp ${LOGIN}`));
    v.calls.length = 0;
    await rejects(resolveRef(v, 'bw://Acme/Shared admin/login/totp'), 'no_permission');
    await rejects(resolveRef(v, 'bw://~/Short pass/login/totp'), 'not_found');
    assert.ok(!v.commands().some((c) => c.startsWith('get totp')), 'no code is asked for without a key');
  });

  test('TOTP failures of bw are passed on', async () => {
    const v = setup();
    delete v.local.totp[LOGIN];
    await rejects(resolveRef(v, 'bw://~/Deploy server/login/totp'), 'not_found');
  });

  test('notes', async () => {
    const v = setup();
    const r = await resolveRef(v, 'bw://~/Recovery codes/notes');
    assert.equal(r.value, 'invented-recovery-codes');
    assert.equal(r.target.cls, 'secret');
    await rejects(resolveRef(v, 'bw://~/Short pass/notes'), 'not_found');
  });

  test('a custom field by name: case-insensitive, named binding with its type', async () => {
    const v = setup();
    const r = await resolveRef(v, 'bw://~/Deploy server/fields/api KEY');
    assert.equal(r.value, 'invented-api-key-value');
    assert.equal(r.target.path, 'fields/API key');
    assert.equal(r.target.ref, 'bw://~/Deploy server/fields/API key');
    assert.equal(r.target.cls, 'secret');
    assert.deepEqual(r.target.binding, { kind: 'named', name: 'API key', type: 1 });
    const link = await resolveRef(v, 'bw://~/Deploy server/fields/user link');
    assert.equal(link.value, 'deploy');
    assert.deepEqual(link.target.binding, { kind: 'named', name: 'user link', type: 3 });
  });

  test('a custom field name shared by several is ambiguous naming their #n paths; none is not_found', async () => {
    const v = setup();
    const err = await rejects(resolveRef(v, 'bw://~/Deploy server/fields/token'), 'ambiguous');
    assert.ok(err.message.includes('fields/#3') && err.message.includes('fields/#4'), err.message);
    await rejects(resolveRef(v, 'bw://~/Deploy server/fields/nothing'), 'not_found');
  });

  test('a UUID-shaped custom field name is bad_ref', async () => {
    const v = setup();
    await rejects(resolveRef(v, `bw://~/Deploy server/fields/${UUID_LIKE}`), 'bad_ref', /fields\/#<n>/);
  });

  test('a custom field by position is bound to the revision, whatever form was written', async () => {
    const v = setup();
    const r = await resolveRef(v, 'bw://~/Deploy server/fields/#4');
    assert.equal(r.value, 'invented-token-two');
    assert.equal(r.target.path, 'fields/#4');
    assert.deepEqual(r.target.binding, { kind: 'revision', revisionDate: R1 });
    const byIndex = await resolveRef(v, 'bw://~/Deploy server/fields/#1');
    assert.equal(byIndex.target.path, 'fields/API key', 'a field that may be named comes out named');
    assert.deepEqual(byIndex.target.binding, { kind: 'named', name: 'API key', type: 1 });
    await rejects(resolveRef(v, 'bw://~/Deploy server/fields/#99'), 'not_found');
    await rejects(resolveRef(v, 'bw://~/Deploy server/fields/#10'), 'not_found', /links to a field the bridge does not read/);
    await rejects(resolveRef(v, 'bw://~/Deploy server/fields/#13'), 'not_found');
  });

  test('a field reached by name but shown as fields/#n is bound to the revision', async () => {
    const v = setup();
    const r = await resolveRef(v, `bw://${LONG_ORG}/${LONG_FIELD_ITEM}/fields/${LONG_FIELD_NAME}`);
    assert.equal(r.value, 'invented-long-field');
    assert.equal(r.target.path, 'fields/#1');
    assert.equal(r.target.ref, `bw://${LONG_ORG}/${LONG_FIELD_ITEM}/fields/#1`);
    assert.deepEqual(r.target.binding, { kind: 'revision', revisionDate: R1 });
    roundTripsField(r.target.ref, r.target.path);
  });

  test('a value the organization hides is no_permission; no value is not_found', async () => {
    const v = setup();
    await rejects(resolveRef(v, 'bw://Acme/Shared admin/login/password'), 'no_permission', /organization hides this field/);
    await rejects(resolveRef(v, 'bw://Acme/Shared admin/fields/secret'), 'no_permission');
    await rejects(resolveRef(v, 'bw://Acme/Company card/card/exp-month'), 'not_found');
    await rejects(resolveRef(v, 'bw://~/Deploy server/fields/#13'), 'not_found');
  });

  test('every ref resolve emits parses back to the same segments', async () => {
    const v = setup();
    const refs = [
      `bw://~/${LOGIN}/login/username`,
      `bw://~/${LOGIN}/login/uri/1`,
      `bw://~/${LOGIN}/fields/#2`,
      `bw://~/${BELL}/login/username`,
      `bw://~/${MAIL_2}/login/username`,
      'bw://Acme/Company card/card/holder',
      `bw://${TILDE_ORG}/Tilde item/login/password`,
    ];
    for (const ref of refs) {
      const { target } = await resolveRef(v, ref);
      roundTripsField(target.ref, target.path);
    }
    assert.equal((await resolveRef(v, `bw://~/${BELL}/login/username`)).target.ref, `bw://~/${BELL}/login/username`);
    assert.equal((await resolveRef(v, `bw://~/${LONG}/login/username`)).target.ref, `bw://~/${LONG}/login/username`);
    assert.equal((await resolveRef(v, `bw://~/${MAIL_2}/login/username`)).target.ref, `bw://~/${MAIL_2}/login/username`);
  });
});

describe('an item in the trash', () => {
  const TRASHED = 'e0000000-0000-4000-8000-000000000002';
  const TRASHED_VALUES = ['invented-trashed-password', 'invented-trashed-key'];

  function trashVault(): FakeVault {
    const trashed = loginItem({
      id: TRASHED,
      name: 'Old deploy',
      password: 'invented-trashed-password',
      fields: [{ name: 'API key', value: 'invented-trashed-key', type: 1 }],
      deletedDate: '2026-12-02T10:00:00.000Z',
    });
    return fakeVault(emptyVault({ items: [trashed] }), { now: 10_000_000 });
  }

  function noValue(err: BackendError): void {
    for (const value of TRASHED_VALUES) assert.ok(!err.message.includes(value), err.message);
  }

  test('named by id is not_found at resolve, saying it is in the trash, without a value', async () => {
    const v = trashVault();
    for (const path of ['login/password', 'fields/API key']) {
      const err = await rejects(resolveRef(v, `bw://~/${TRASHED}/${path}`), 'not_found', /in the trash/);
      assert.ok(err.message.includes(TRASHED), err.message);
      noValue(err);
    }
    assert.ok(!v.commands().some((c) => c.startsWith('get totp')));
  });

  test('named by id is not_found in describe, without a value', async () => {
    const v = trashVault();
    const err = await rejects(describeRef(v, `bw://~/${TRASHED}`), 'not_found', /in the trash/);
    noValue(err);
  });

  test('named by name it is not found either: bw list items leaves it out', async () => {
    const v = trashVault();
    noValue(await rejects(resolveRef(v, 'bw://~/Old deploy/login/password'), 'not_found'));
  });
});

describe('approve-time read (fetch)', () => {
  async function issue(v: FakeVault, ref: string): Promise<FieldTarget> {
    return (await resolveRef(v, ref)).target;
  }

  function revise(v: FakeVault, id: string, change: (item: Record<string, unknown>) => void): void {
    const item = v.local.items.find((i) => i['id'] === id) as Record<string, unknown>;
    change(item);
  }

  test('syncs when the last sync is older than 60 s, then reads the item by id', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/login/password');
    v.calls.length = 0;
    assert.equal(await fetchField(v.job(), v.session, target), 'invented-password-1');
    assert.deepEqual(v.commands(), [`get item ${LOGIN}`]);
    v.now += 61_000;
    v.calls.length = 0;
    assert.equal(await fetchField(v.job(), v.session, target), 'invented-password-1');
    assert.deepEqual(v.commands(), ['sync', `get item ${LOGIN}`]);
  });

  test('a fixed binding reads the current value after a revision change', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/login/password');
    revise(v, LOGIN, (i) => {
      i['revisionDate'] = R2;
      (i['login'] as Record<string, unknown>)['password'] = 'invented-password-2';
    });
    assert.equal(await fetchField(v.job(), v.session, target), 'invented-password-2');
  });

  test('a different organization is field_gone', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/login/password');
    revise(v, LOGIN, (i) => {
      i['organizationId'] = ACME;
    });
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
  });

  test('a revision binding with another revisionDate is field_gone', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/fields/#4');
    assert.equal(await fetchField(v.job(), v.session, target), 'invented-token-two');
    revise(v, LOGIN, (i) => {
      i['revisionDate'] = R2;
    });
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
    const uri = { ...(await issue(v, 'bw://~/Deploy server/login/uri/1')) };
    revise(v, LOGIN, (i) => {
      i['revisionDate'] = '2026-12-09T10:00:00.000Z';
    });
    await rejects(fetchField(v.job(), v.session, uri), 'field_gone');
  });

  test('a named binding: renamed, retyped or doubled is field_gone; moved keeps working', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/fields/API key');
    const fieldsOf = (i: Record<string, unknown>) => i['fields'] as Record<string, unknown>[];
    revise(v, LOGIN, (i) => {
      i['revisionDate'] = R2;
      fieldsOf(i).reverse();
    });
    assert.equal(await fetchField(v.job(), v.session, target), 'invented-api-key-value');
    revise(v, LOGIN, (i) => {
      fieldsOf(i).push({ name: 'api key', value: 'invented-api-key-copy', type: 1, linkedId: null });
    });
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
    revise(v, LOGIN, (i) => {
      i['fields'] = fieldsOf(i).filter((f) => f['value'] !== 'invented-api-key-copy');
      const f = fieldsOf(i).find((x) => x['name'] === 'API key') as Record<string, unknown>;
      f['type'] = 0;
    });
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
    revise(v, LOGIN, (i) => {
      const f = fieldsOf(i).find((x) => x['name'] === 'API key') as Record<string, unknown>;
      f['type'] = 1;
      f['name'] = 'API token';
    });
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
  });

  test('a linked field pointed at a field of another class since issue is field_gone, without its value', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/fields/user link');
    assert.equal(target.cls, 'plain');
    assert.deepEqual(target.binding, { kind: 'named', name: 'user link', type: 3 });
    // The link keeps its name and type; only its target moves from the username to the password.
    revise(v, LOGIN, (i) => {
      i['revisionDate'] = R2;
      const f = (i['fields'] as Record<string, unknown>[]).find((x) => x['name'] === 'user link') as Record<string, unknown>;
      f['linkedId'] = 101;
    });
    const err = await rejects(fetchField(v.job(), v.session, target), 'field_gone');
    assert.ok(!err.message.includes('invented-password-1'), err.message);
  });

  test('a linked field pointed at another field of the same class is still delivered', async () => {
    const me = 'a0000000-0000-4000-8000-00000000000a';
    const v = fakeVault(
      emptyVault({ items: [identityItem({ id: me, name: 'Me', identity: { firstName: 'Ada', lastName: 'Example' }, fields: [{ name: 'who', type: 3, linkedId: 416 }] })] }),
      { now: 10_000_000 },
    );
    const target = await issue(v, 'bw://~/Me/fields/who');
    assert.equal(target.cls, 'plain');
    revise(v, me, (i) => {
      const f = (i['fields'] as Record<string, unknown>[])[0] as Record<string, unknown>;
      f['linkedId'] = 417;
    });
    assert.equal(await fetchField(v.job(), v.session, target), 'Example');
  });

  test('hidden at approve is no_permission; no value is field_gone', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/login/password');
    revise(v, LOGIN, (i) => {
      (i['login'] as Record<string, unknown>)['password'] = null;
    });
    await rejects(fetchField(v.job(), v.session, target), 'no_permission');
    revise(v, LOGIN, (i) => {
      (i['login'] as Record<string, unknown>)['password'] = '';
    });
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
  });

  test('TOTP asks bw for the current code at approve', async () => {
    const v = setup();
    const target = await issue(v, 'bw://~/Deploy server/login/totp');
    v.local.totp[LOGIN] = '118220';
    v.calls.length = 0;
    assert.equal(await fetchField(v.job(), v.session, target), '118220');
    assert.deepEqual(v.commands(), [`get item ${LOGIN}`, `get totp ${LOGIN}`]);
    revise(v, LOGIN, (i) => {
      delete (i['login'] as Record<string, unknown>)['totp'];
    });
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
  });

  test('an item that is gone is field_gone, with no retry', async () => {
    const v = setup({ lastSync: 10_000_000 - 30_000 });
    const target = await issue(v, 'bw://~/Deploy server/login/password');
    v.local.items = v.local.items.filter((i) => i['id'] !== LOGIN);
    v.calls.length = 0;
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
    assert.deepEqual(v.commands(), [`get item ${LOGIN}`]);
  });

  test('an item moved to the trash after issue is field_gone, for a fixed and a named binding', async () => {
    const v = setup();
    const password = await issue(v, 'bw://~/Deploy server/login/password');
    const named = await issue(v, 'bw://~/Deploy server/fields/API key');
    revise(v, LOGIN, (i) => {
      i['revisionDate'] = R2;
      i['deletedDate'] = R2;
    });
    for (const target of [password, named]) {
      const err = await rejects(fetchField(v.job(), v.session, target), 'field_gone');
      for (const value of VALUES) assert.ok(!err.message.includes(value), err.message);
    }
  });

  test('an item whose type changed is field_gone', async () => {
    const v = setup();
    const target = await issue(v, 'bw://Acme/Company card/card/number');
    const card = v.local.items.find((i) => i['id'] === CARD) as Record<string, unknown>;
    v.local.items = v.local.items.map((i) => (i === card ? loginItem({ id: CARD, name: 'Company card', organizationId: ACME }) : i));
    await rejects(fetchField(v.job(), v.session, target), 'field_gone');
  });
});

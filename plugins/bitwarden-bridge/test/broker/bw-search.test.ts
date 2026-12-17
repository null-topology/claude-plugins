import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BackendError, type SearchResult } from '../../src/broker/backend.ts';
import { search, SEARCH_DEADLINE_MS, SEARCH_MAX_HITS, type SearchParams } from '../../src/broker/bw-search.ts';
import { formatPath, parseFieldRef, parseItemRef } from '../../src/bw-ref.ts';
import type { FailureCode } from '../../src/protocol.ts';
import { cardItem, loginItem, secureNoteItem } from '../fixtures/bw-envelopes.ts';
import { emptyVault, fakeVault, type FakeVault, type VaultData } from './fake-vault.ts';

const ACME = '5d1c9a77-1111-4c2e-8a0b-3f6e2d7c9b00';
const OTHER = '6e2d0b88-2222-4d3f-9b1c-4a7f3e8d0c11';
const NEWCO = '8a4f2daa-4444-4f5b-9d3e-6c9b5a0f2e33';

const P1 = 'a0000000-0000-4000-8000-000000000001';
const MAIL_1 = 'a0000000-0000-4000-8000-000000000002';
const MAIL_2 = 'a0000000-0000-4000-8000-000000000003';
const P4 = 'a0000000-0000-4000-8000-000000000004';
const NOTE = 'a0000000-0000-4000-8000-000000000005';
const C1 = 'b0000000-0000-4000-8000-000000000001';
const A2 = 'b0000000-0000-4000-8000-000000000002';
const O1 = 'c0000000-0000-4000-8000-000000000001';
const N1 = 'd0000000-0000-4000-8000-000000000001';

const NOW = 50_000_000;

const VALUES = [
  'invented-pw-search-1',
  'invented-pw-search-2',
  'invented-pw-search-3',
  'invented-search-note',
  'invented-note-body',
  'invented-field-value-1',
  'invented-field-value-2',
  'invented-region',
  'invented-card-4242',
  'INVENTEDSEARCHTOTP',
];

function data(): VaultData {
  return emptyVault({
    organizations: [
      { id: ACME, name: 'Acme' },
      { id: OTHER, name: 'Other' },
    ],
    folders: [{ id: 'f-1', name: 'Work' }],
    collections: [{ id: 'c-1', name: 'Ops', organizationId: ACME }],
    items: [
      loginItem({
        id: P1,
        name: 'Deploy server',
        folderId: 'f-1',
        password: 'invented-pw-search-1',
        totp: 'INVENTEDSEARCHTOTP',
        notes: 'invented-search-note',
        fields: [
          { name: 'API token', value: 'invented-field-value-1', type: 1 },
          { name: 'region', value: 'invented-region', type: 0 },
        ],
      }),
      loginItem({ id: MAIL_1, name: 'Mail', fields: [{ name: 'token', value: 'invented-field-value-2', type: 1 }] }),
      loginItem({ id: MAIL_2, name: 'mail' }),
      loginItem({ id: P4, name: 'Staging deploy', folderId: 'f-missing', password: 'invented-pw-search-3' }),
      secureNoteItem({ id: NOTE, name: 'Notes about tokens', notes: 'invented-note-body' }),
      cardItem({ id: C1, name: 'Deploy card', organizationId: ACME, collectionIds: ['c-1', 'c-missing'], card: { number: 'invented-card-4242' } }),
      loginItem({ id: A2, name: 'Acme deploy', organizationId: ACME, password: 'invented-pw-search-2' }),
      loginItem({ id: O1, name: 'Other deploy', organizationId: OTHER }),
    ],
  });
}

function setup(o: { lastSync?: number } = {}): FakeVault {
  return fakeVault(data(), { now: NOW, lastSync: o.lastSync ?? NOW });
}

function params(over: Partial<SearchParams> = {}): SearchParams {
  return { query: 'deploy', deadline: NOW + SEARCH_DEADLINE_MS, ...over };
}

async function run(v: FakeVault, p: SearchParams, now: () => number = () => v.now): Promise<SearchResult> {
  return search(v.job(p.deadline), v.session, p, now);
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

function roundTrips(result: SearchResult): void {
  for (const hit of result.results) {
    const p = parseItemRef(hit.ref);
    assert.equal(`bw://${p.vault}/${p.item}`, hit.ref);
    if (hit.field !== undefined) {
      const f = parseFieldRef(hit.field.ref);
      assert.equal(formatPath(f.path), hit.field.path);
      assert.equal(`bw://${f.vault}/${f.item}/${hit.field.path}`, hit.field.ref);
    }
  }
}

describe('search', () => {
  test('a case-insensitive substring of item names, with canonical refs and the vault, folder and collections', async () => {
    const v = setup();
    const r = await run(v, params({ query: 'DEPLOY' }));
    assert.equal(r.truncated, false);
    assert.deepEqual(r.results, [
      { ref: 'bw://~/Deploy server', vault: { id: null, name: 'My vault' }, item: { id: P1, name: 'Deploy server', type: 'Login' }, folder: 'Work' },
      { ref: 'bw://~/Staging deploy', vault: { id: null, name: 'My vault' }, item: { id: P4, name: 'Staging deploy', type: 'Login' }, folder: 'f-missing' },
      { ref: 'bw://Acme/Deploy card', vault: { id: ACME, name: 'Acme' }, item: { id: C1, name: 'Deploy card', type: 'Card' }, collections: ['Ops', 'c-missing'] },
      { ref: 'bw://Acme/Acme deploy', vault: { id: ACME, name: 'Acme' }, item: { id: A2, name: 'Acme deploy', type: 'Login' } },
      { ref: 'bw://Other/Other deploy', vault: { id: OTHER, name: 'Other' }, item: { id: O1, name: 'Other deploy', type: 'Login' } },
    ]);
    assert.deepEqual(v.commands(), ['list organizations', 'list folders', 'list collections', 'list items']);
    roundTrips(r);
  });

  test('fields: true also matches custom field names, one hit per field', async () => {
    const v = setup();
    const r = await run(v, params({ query: 'token', fields: true }));
    assert.deepEqual(
      r.results.map((h) => [h.item.name, h.field]),
      [
        ['Deploy server', { path: 'fields/API token', ref: 'bw://~/Deploy server/fields/API token' }],
        ['Mail', { path: 'fields/token', ref: `bw://~/${MAIL_1}/fields/token` }],
        ['Notes about tokens', undefined],
      ],
    );
    const plain = await run(v, params({ query: 'token' }));
    assert.deepEqual(
      plain.results.map((h) => h.item.name),
      ['Notes about tokens'],
    );
    roundTrips(r);
  });

  test("vault '~' lists without --organizationid and keeps only items without an organization", async () => {
    const v = setup();
    const r = await run(v, params({ vault: '~' }));
    assert.deepEqual(
      r.results.map((h) => h.item.id),
      [P1, P4],
    );
    assert.ok(v.commands().includes('list items'));
    assert.ok(!v.commands().some((c) => c.includes('--organizationid')));
  });

  test("vault '<org>' passes --organizationid with the organization's id", async () => {
    const v = setup();
    const r = await run(v, params({ vault: 'acme' }));
    assert.deepEqual(
      r.results.map((h) => h.item.id),
      [C1, A2],
    );
    assert.ok(v.commands().includes(`list items --organizationid ${ACME}`));
    assert.ok(!v.commands().includes('list items'));
    const byId = await run(v, params({ vault: OTHER }));
    assert.deepEqual(
      byId.results.map((h) => h.item.id),
      [O1],
    );
  });

  test(`at most ${SEARCH_MAX_HITS} hits, truncated beyond`, async () => {
    assert.equal(SEARCH_MAX_HITS, 100);
    const many = (n: number): VaultData =>
      emptyVault({ items: Array.from({ length: n }, (_, i) => loginItem({ id: `e0000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Host ${i}` })) });
    const ov = fakeVault(many(101), { now: NOW });
    const over = await run(ov, params({ query: 'host', deadline: NOW + 1000 }));
    assert.equal(over.results.length, 100);
    assert.equal(over.truncated, true);
    const v = fakeVault(many(100), { now: NOW });
    const exact = await run(v, params({ query: 'host', deadline: NOW + 1000 }));
    assert.equal(exact.results.length, 100);
    assert.equal(exact.truncated, false);
  });

  test('Mail and mail in one vault both come out with id refs; the count is over the whole vault, not the hits', async () => {
    const v = setup();
    const both = await run(v, params({ query: 'mail' }));
    assert.deepEqual(
      both.results.map((h) => h.ref),
      [`bw://~/${MAIL_1}`, `bw://~/${MAIL_2}`],
    );
    // Only one of the two matches here, and still its ref is by id.
    const one = await run(v, params({ query: 'token', fields: true, vault: '~' }));
    const mail = one.results.find((h) => h.item.id === MAIL_1);
    assert.equal(mail?.ref, `bw://~/${MAIL_1}`);
  });

  test("every bw call gets the search's cap", async () => {
    const v = setup({ lastSync: NOW - 400_000 });
    const deadline = NOW + 12_345;
    await run(v, params({ deadline, vault: 'Acme', fields: true }));
    assert.ok(v.calls.length >= 5, v.commands().join(', '));
    assert.ok(v.commands().includes('sync'));
    for (const c of v.calls) assert.equal(c.cap, deadline, c.command);
  });

  test('syncs first when the last sync is older than 5 minutes', async () => {
    const fresh = setup({ lastSync: NOW - 299_000 });
    await run(fresh, params());
    assert.equal(fresh.commands().includes('sync'), false);
    const stale = setup({ lastSync: NOW - 301_000 });
    await run(stale, params());
    assert.equal(stale.commands()[0], 'sync');
  });

  test('a named vault missing from the cached names: a sync older than 60 s syncs once, lists the names again, then finds it', async () => {
    const v = setup({ lastSync: NOW - 120_000 });
    await v.session.names(v.job());
    const server = data();
    server.organizations.push({ id: NEWCO, name: 'Newco' });
    server.items.push(loginItem({ id: N1, name: 'Newco deploy', organizationId: NEWCO }));
    v.server = server;
    v.calls.length = 0;
    const r = await run(v, params({ vault: 'newco' }));
    assert.deepEqual(
      r.results.map((h) => h.ref),
      ['bw://Newco/Newco deploy'],
    );
    assert.deepEqual(v.commands(), ['sync', 'list organizations', 'list folders', 'list collections', `list items --organizationid ${NEWCO}`]);
  });

  test('a named vault missing on a fresh sync is not_found without a sync', async () => {
    const v = setup({ lastSync: NOW - 30_000 });
    v.server = data();
    v.server.organizations.push({ id: NEWCO, name: 'Newco' });
    await rejects(run(v, params({ vault: 'Newco' })), 'not_found');
    assert.equal(v.commands().includes('sync'), false);
    assert.equal(v.commands().filter((c) => c === 'list organizations').length, 1);
  });

  test('no value of the fixture appears in a serialised result', async () => {
    const v = setup();
    const results = [
      await run(v, params({ query: 'de', fields: true })),
      await run(v, params({ query: 'token', fields: true })),
      await run(v, params({ query: 're', fields: true })),
      await run(v, params({ query: 'ma', fields: true })),
    ];
    const text = JSON.stringify(results);
    assert.ok(results.every((r) => r.results.length > 0));
    for (const value of VALUES) assert.ok(!text.includes(value), `search leaked ${value}`);
  });
});

describe('search deadline', () => {
  const killed = (command: string, v: FakeVault) => (c: string) => {
    if (c !== command) return;
    v.now = NOW + 1000;
    throw new BackendError('timeout', 'bw did not answer in time.');
  };

  test('the cap reached during the sync is timeout', async () => {
    const v = setup({ lastSync: NOW - 400_000 });
    v.during = killed('sync', v);
    await rejects(run(v, params({ deadline: NOW + 1000 })), 'timeout');
  });

  test('the cap reached while the names are listed is timeout', async () => {
    const v = setup();
    v.during = killed('list folders', v);
    await rejects(run(v, params({ deadline: NOW + 1000 })), 'timeout');
  });

  test('the cap reached during the vault resolution is timeout', async () => {
    const v = setup({ lastSync: NOW - 120_000 });
    v.during = killed('sync', v);
    await rejects(run(v, params({ deadline: NOW + 1000, vault: 'Nowhere' })), 'timeout');
  });

  test('the cap reached before the item list returned is timeout', async () => {
    const v = setup();
    v.during = killed('list items', v);
    await rejects(run(v, params({ deadline: NOW + 1000 })), 'timeout');
  });

  test('the cap reached after the item list returned gives no hits, truncated', async () => {
    const v = setup();
    v.during = (c) => {
      if (c === 'list items') v.now = NOW + 1000;
    };
    assert.deepEqual(await run(v, params({ deadline: NOW + 1000 })), { results: [], truncated: true });
  });

  test('the cap reached during the passes gives the hits so far, truncated', async () => {
    const v = setup();
    let listed = false;
    let ticks = 0;
    v.during = (c) => {
      if (c === 'list items') listed = true;
    };
    // Once the list has returned, every reading of the clock moves it by 1 ms.
    const now = (): number => (listed ? NOW + ticks++ : NOW);
    const r = await run(v, params({ deadline: NOW + 4 }), now);
    assert.equal(r.truncated, true);
    assert.deepEqual(
      r.results.map((h) => h.item.id),
      [P1],
    );
  });
});

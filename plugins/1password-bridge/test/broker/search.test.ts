import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { describeItem, LookupError, resolveField } from '../../src/broker/lookup.ts';
import type { ItemInfo, VaultInfo } from '../../src/broker/onepassword.ts';
import { createPool, PoolError, systemClock, type Clock } from '../../src/broker/pool.ts';
import { search, SEARCH_BATCH, SEARCH_DEADLINE_MS, SEARCH_MAX_HITS, type RunOnAccount } from '../../src/broker/search.ts';
import { encodeLine, type Request, type Response } from '../../src/protocol.ts';
import { parseFieldRef, parseItemRef } from '../../src/ref.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';
import { call, harness, type Harness } from './harness.ts';
import {
  duplicateItems,
  fakeAccount,
  fixtureSecrets,
  ITEM_ID,
  loginItem,
  noteItem,
  OTHER_VAULT,
  servicesItem,
  sshItem,
  TOKEN_ID,
  UNRECOGNISED_SDK_ERROR,
  VAULT,
  type FakeAccount,
} from './fixtures.ts';

const MINE: VaultInfo = { id: 'pppppppppppppppppppppppppp', title: 'My Vault', vaultType: 'personal' };
const MINE_ITEM: ItemInfo = {
  id: 'kkkkkkkkkkkkkkkkkkkkkkkkkk',
  title: 'Deploy laptop',
  category: 'Login',
  notes: 'synthetic laptop notes',
  sections: [],
  fields: [{ id: 'password', title: 'password', fieldType: 'Concealed', value: 'synthetic-laptop-password' }],
};

function allItems(): ItemInfo[] {
  return [loginItem(), servicesItem(), sshItem(), noteItem(), ...duplicateItems(), MINE_ITEM];
}

function account(): FakeAccount {
  return fakeAccount([VAULT, OTHER_VAULT, MINE], { [VAULT.id]: [loginItem(), servicesItem(), sshItem(), noteItem(), ...duplicateItems()], [OTHER_VAULT.id]: [], [MINE.id]: [MINE_ITEM] });
}

const direct = (a: FakeAccount): RunOnAccount => (fn) => fn(a);
const base = { clock: systemClock };

/** A clock whose time moves only when told; its timers never fire. */
function manualClock(): Clock & { advance(ms: number): void } {
  let t = 1_000_000;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  };
}

/** Item refs and field refs the MCP tool prints for these hits. */
function refsOf(results: { vault: { id: string }; item: { id: string }; field?: { id: string; sectionId?: string } }[]): string[] {
  return results.map((h) => {
    const item = `op://${h.vault.id}/${h.item.id}`;
    if (h.field === undefined) return item;
    return h.field.sectionId === undefined ? `${item}/${h.field.id}` : `${item}/${h.field.sectionId}/${h.field.id}`;
  });
}

describe('search', () => {
  test('the limits are the spec values', () => {
    assert.equal(SEARCH_MAX_HITS, 100);
    assert.equal(SEARCH_DEADLINE_MS, 60_000);
    assert.equal(SEARCH_BATCH, 50);
  });

  test('title mode: a case-insensitive substring of item titles, in every vault, without reading items', async () => {
    const a = account();
    const found = await search(direct(a), { ...base, query: 'DEPLOY' });
    assert.deepEqual(found, {
      results: [
        { vault: VAULT, item: { id: ITEM_ID, title: 'Deploy server', category: 'Login' } },
        { vault: VAULT, item: { id: 'eeeeeeeeeeeeeeeeeeeeeeeeee', title: 'Deploy key', category: 'SshKey' } },
        { vault: { id: MINE.id, title: MINE.title }, item: { id: MINE_ITEM.id, title: 'Deploy laptop', category: 'Login' } },
      ],
      truncated: false,
      skipped: 0,
    });
    assert.deepEqual(a.calls, ['listVaults', `listItems ${VAULT.id}`, `listItems ${OTHER_VAULT.id}`, `listItems ${MINE.id}`]);
  });

  test('field mode: field and section titles match too, a hit names the field; items are read in one batch per vault', async () => {
    const a = account();
    const found = await search(direct(a), { ...base, query: 'token', fields: true });
    assert.deepEqual(found.results, [
      { vault: VAULT, item: { id: ITEM_ID, title: 'Deploy server', category: 'Login' }, field: { id: TOKEN_ID, title: 'api token', sectionId: 'add more' } },
      { vault: VAULT, item: { id: 'dddddddddddddddddddddddddd', title: 'Services', category: 'ApiCredentials' }, field: { id: 'f1', title: 'token', sectionId: 'sec1', section: 'Staging' } },
      { vault: VAULT, item: { id: 'dddddddddddddddddddddddddd', title: 'Services', category: 'ApiCredentials' }, field: { id: 'f2', title: 'token', sectionId: 'sec2', section: 'Production' } },
    ]);
    assert.equal(found.truncated, false);
    const ids = [loginItem(), servicesItem(), sshItem(), noteItem(), ...duplicateItems()].map((i) => i.id).join(',');
    assert.deepEqual(a.calls, ['listVaults', `listItems ${VAULT.id}`, `getOutlines ${VAULT.id} ${ids}`, `listItems ${OTHER_VAULT.id}`, `listItems ${MINE.id}`, `getOutlines ${MINE.id} ${MINE_ITEM.id}`]);
    const sections = await search(direct(account()), { ...base, query: 'staging', fields: true });
    assert.deepEqual(refsOf(sections.results), [`op://${VAULT.id}/dddddddddddddddddddddddddd/sec1/f1`]);
  });

  test('field mode reads at most 50 items per SDK call', async () => {
    const many: ItemInfo[] = Array.from({ length: 120 }, (_, n) => ({ id: `item${String(n).padStart(22, '0')}`, title: `Item ${n}`, category: 'Login', notes: '', sections: [], fields: [] }));
    const a = fakeAccount([VAULT], { [VAULT.id]: many });
    await search(direct(a), { ...base, query: 'nothing here', fields: true });
    const batches = a.calls.filter((c) => c.startsWith('getOutlines')).map((c) => c.split(' ')[2]?.split(',').length);
    assert.deepEqual(batches, [50, 50, 20]);
  });

  test('vault filter: by title or id, only that vault is listed', async () => {
    for (const vault of ['deploy', VAULT.id]) {
      const a = account();
      const found = await search(direct(a), { ...base, query: 'dep', vault });
      assert.deepEqual(found.results.map((h) => h.item.title), ['Deploy server', 'Deploy key'], vault);
      assert.deepEqual(a.calls, ['listVaults', `listItems ${VAULT.id}`], vault);
    }
  });

  test('alias as vault filter: Personal names the personal vault when no vault has that title', async () => {
    const a = account();
    const found = await search(direct(a), { ...base, query: 'dep', vault: 'Personal' });
    assert.deepEqual(refsOf(found.results), [`op://${MINE.id}/${MINE_ITEM.id}`]);
    assert.deepEqual(a.calls, ['listVaults', `listItems ${MINE.id}`]);
    // A vault titled Private wins over the alias, as in a ref.
    const titled = await search(direct(account()), { ...base, query: 'dep', vault: 'Private' });
    assert.deepEqual(titled.results, []);
  });

  test('an unknown vault filter is not_found and lists the vault titles', async () => {
    await assert.rejects(search(direct(account()), { ...base, query: 'dep', vault: 'Nowhere' }), (err: unknown) => {
      assert.ok(err instanceof LookupError);
      assert.equal(err.code, 'not_found');
      assert.ok(err.message.includes('Deploy'), err.message);
      return true;
    });
  });

  test('cap and truncated: the scan stops at the cap and makes no SDK call after it', async () => {
    const a = account();
    const found = await search(direct(a), { ...base, query: 'deploy', maxHits: 2 });
    assert.deepEqual(found.results.map((h) => h.item.title), ['Deploy server', 'Deploy key']);
    assert.equal(found.truncated, true);
    assert.deepEqual(a.calls, ['listVaults', `listItems ${VAULT.id}`]);
    const inFields = account();
    const capped = await search(direct(inFields), { ...base, query: 'token', fields: true, maxHits: 1 });
    assert.equal(capped.results.length, 1);
    assert.equal(capped.truncated, true);
    assert.deepEqual(inFields.calls, ['listVaults', `listItems ${VAULT.id}`, inFields.calls[2]]);
  });

  test('cap: 100 hits at most by default', async () => {
    const many: ItemInfo[] = Array.from({ length: 130 }, (_, n) => ({ id: `item${String(n).padStart(22, '0')}`, title: `Hit ${n}`, category: 'Login', notes: '', sections: [], fields: [] }));
    const found = await search(direct(fakeAccount([VAULT, OTHER_VAULT], { [VAULT.id]: many, [OTHER_VAULT.id]: many })), { ...base, query: 'hit' });
    assert.equal(found.results.length, 100);
    assert.equal(found.truncated, true);
  });

  test('deadline and truncated: no SDK call starts after the deadline; the hits found so far come back', async () => {
    const clock = manualClock();
    const a = account();
    // Each SDK call takes 10 s; the 15 s budget starts once listVaults has answered.
    const run: RunOnAccount = async (fn) => {
      const out = await fn(a);
      clock.advance(10_000);
      return out;
    };
    const found = await search(run, { query: 'deploy', clock, deadlineMs: 15_000 });
    assert.equal(found.truncated, true);
    assert.deepEqual(found.results.map((h) => h.item.title), ['Deploy server', 'Deploy key']);
    assert.deepEqual(a.calls, ['listVaults', `listItems ${VAULT.id}`, `listItems ${OTHER_VAULT.id}`]);
  });

  test('deadline: a slow listVaults (a cold account, a long queue) does not use up the budget', async () => {
    const clock = manualClock();
    const a = account();
    const run: RunOnAccount = async (fn) => {
      const first = a.calls.length === 0;
      const out = await fn(a);
      if (first) clock.advance(100_000);
      return out;
    };
    const found = await search(run, { query: 'deploy', clock, deadlineMs: 25_000 });
    assert.equal(found.truncated, false);
    assert.deepEqual(found.results.map((h) => h.item.title), ['Deploy server', 'Deploy key', 'Deploy laptop']);
  });

  test('deadline: a failing listVaults fails the search with the pool error, not an empty ok', async () => {
    const run: RunOnAccount = async () => {
      throw new PoolError('auth_timeout', '1Password did not answer within 120 s');
    };
    await assert.rejects(search(run, { query: 'deploy', clock: manualClock(), deadlineMs: 1 }), (err: unknown) => {
      assert.ok(err instanceof PoolError);
      assert.equal(err.code, 'auth_timeout');
      return true;
    });
  });

  test('deadline: a job that waited in the pool FIFO past the deadline makes no SDK call', async () => {
    const clock = manualClock();
    const a = account();
    const pool = createPool({ connect: async () => a, owns: () => true, onStuck: () => {}, clock });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const jobs: Promise<unknown>[] = [];
    const run: RunOnAccount = (fn) => {
      calls += 1;
      // Before the search's first listItems, another request takes the account's queue and blocks.
      if (calls === 2) jobs.push(pool.run('ACCOUNTUUID', () => gate));
      const job = pool.run('ACCOUNTUUID', fn);
      jobs.push(job);
      return job;
    };
    const searching = search(run, { query: 'deploy', clock, deadlineMs: 25_000 });
    for (let n = 0; n < 100 && calls < 2; n++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2, 'the listItems job is queued behind the blocked operation');
    clock.advance(30_000);
    release();
    const found = await searching;
    await Promise.allSettled(jobs);
    assert.equal(found.truncated, true);
    assert.deepEqual(found.results, []);
    assert.deepEqual(a.calls, ['listVaults'], 'the queued job made no SDK call');
  });

  test('deadline: a call that hangs past the deadline ends the search with the partial list', async () => {
    const a = account();
    const run: RunOnAccount = (fn) => {
      if (a.calls.includes(`listItems ${VAULT.id}`)) return new Promise(() => {});
      return fn(a);
    };
    const started = Date.now();
    const found = await search(run, { ...base, query: 'deploy', deadlineMs: 80 });
    assert.ok(Date.now() - started < 2_000);
    assert.equal(found.truncated, true);
    assert.deepEqual(found.results.map((h) => h.item.title), ['Deploy server', 'Deploy key']);
  });

  test('an individualResponses error is counted in skipped, the rest is searched', async () => {
    const a = account();
    // The list names an item the vault no longer holds: getAll answers it with an itemNotFound entry, through the real adapter.
    const list = a.listItems.bind(a);
    a.listItems = async (vaultId) => [...(await list(vaultId)), ...(vaultId === VAULT.id ? [{ id: 'zzzzzzzzzzzzzzzzzzzzzzzzzz', title: 'Gone', category: 'Login' }] : [])];
    const found = await search(direct(a), { ...base, query: 'token', fields: true });
    assert.equal(found.results.length, 3);
    assert.ok(a.calls.some((c) => c.startsWith(`getOutlines ${VAULT.id} `) && c.endsWith(',zzzzzzzzzzzzzzzzzzzzzzzzzz')), a.calls.join('\n'));
    assert.equal(found.skipped, 1);
    assert.equal(found.truncated, false);
  });

  test('a thrown SDK call fails the whole search', async () => {
    const a = account();
    a.listItems = async () => {
      throw new Error(UNRECOGNISED_SDK_ERROR);
    };
    await assert.rejects(search(direct(a), { ...base, query: 'deploy' }), new RegExp(UNRECOGNISED_SDK_ERROR));
  });

  test('every printed ref resolves back to the same item and field', async () => {
    const a = account();
    const found = await search(direct(a), { ...base, query: 'e', fields: true });
    assert.ok(found.results.some((h) => h.field?.sectionId === 'add more'));
    assert.ok(found.results.some((h) => h.field?.id === 'f2'));
    for (const [n, ref] of refsOf(found.results).entries()) {
      const hit = found.results[n];
      if (hit?.field === undefined) {
        const described = await describeItem(a, parseItemRef(ref));
        assert.equal(described.item.title, hit?.item.title, ref);
        assert.equal(described.vaultId, undefined, ref);
      } else {
        const { target } = await resolveField(a, parseFieldRef(ref));
        assert.deepEqual([target.vaultId, target.itemId, target.fieldId, target.sectionId], [hit.vault.id, hit.item.id, hit.field.id, hit.field.sectionId], ref);
      }
    }
  });
});

describe('search through the broker', () => {
  let h: Harness | undefined;
  afterEach(() => h?.cleanup());

  const req = (query: string, extra: { vault?: string; fields?: boolean } = {}): Extract<Request, { op: 'search' }> => ({ v: PROTOCOL_VERSION, op: 'search', account: 'ACCOUNTUUID', query, ...extra });

  function withAccount(a: FakeAccount, logs: [string, unknown][] = []): Harness {
    h = harness({ connect: async () => a, log: (event, detail) => logs.push([event, detail]) });
    return h;
  }

  test('no value leaks: no fixture value, note or code is in any search answer', async () => {
    const a = account();
    const b = withAccount(a);
    await b.start();
    const secrets = fixtureSecrets(allItems());
    assert.ok(secrets.length > 8, 'the fixtures carry values to look for');
    const answers: (Response | null)[] = [];
    for (const query of ['de', 'er', 'token', 'synthetic', 'password', 'one-time', 'notes', 'key', 'pin', 'region', 're']) {
      answers.push(await call(b.options.socketPath, req(query, { fields: true })));
      answers.push(await call(b.options.socketPath, req(query)));
    }
    const text = JSON.stringify(answers);
    for (const secret of secrets) assert.ok(!text.includes(secret), `a value leaked: ${secret}`);
    assert.ok(answers.every((r) => r?.ok === true));
    // A query that is part of a value finds nothing: values are never matched.
    assert.deepEqual(answers[6], { ok: true, op: 'search', results: [], truncated: false, skipped: 0 });
  });

  test('the log line has op, result, ms and hits, never the query', async () => {
    const logs: [string, unknown][] = [];
    const b = withAccount(account(), logs);
    await b.start();
    const query = 'Deploy serv';
    const res = await call(b.options.socketPath, req(query, { fields: true }));
    assert.equal(res?.ok, true);
    const line = logs.find(([event, detail]) => event === 'request' && (detail as { op?: string }).op === 'search');
    assert.ok(line !== undefined, JSON.stringify(logs));
    const detail = line[1] as Record<string, unknown>;
    assert.equal(detail['result'], 'ok');
    assert.equal(detail['hits'], 1);
    assert.equal(typeof detail['ms'], 'number');
    assert.ok(!JSON.stringify(logs).toLowerCase().includes('serv'), JSON.stringify(logs));
  });

  test('an SDK failure answers internal with a fixed text, not the SDK message', async () => {
    const a = account();
    a.getOutlines = async () => {
      throw new Error(`${UNRECOGNISED_SDK_ERROR} synthetic-api-token-value`);
    };
    const b = withAccount(a);
    await b.start();
    const res = await call(b.options.socketPath, req('token', { fields: true }));
    assert.deepEqual(res, { ok: false, code: 'internal', message: 'The 1Password search failed' });
  });

  test('an unknown vault filter answers not_found', async () => {
    const b = withAccount(account());
    await b.start();
    const res = await call(b.options.socketPath, req('dep', { vault: 'Nowhere' }));
    assert.equal(res?.ok === false ? res.code : res?.op, 'not_found');
  });

  test('the broker deadline option bounds a search', async () => {
    const a = account();
    a.listItems = () => new Promise(() => {});
    // A short operation timeout lets the pool give up the hung call, so no timer outlives the test.
    h = harness({ connect: async () => a, searchDeadlineMs: 80, operationTimeoutMs: 200 });
    await h.start();
    const res = await call(h.options.socketPath, req('dep'));
    assert.deepEqual(res, { ok: true, op: 'search', results: [], truncated: true, skipped: 0 });
    // The abandoned call still runs in the pool: when it outlives the operation timeout, the broker takes the stuck exit as for any request.
    assert.deepEqual(h.exits, []);
    for (let n = 0; n < 100 && h.exits.length === 0; n++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(h.exits, [1]);
  });

  test('an answer over the line limit drops its last hits and is marked truncated', async () => {
    const long = 'x'.repeat(190_000);
    const items: ItemInfo[] = Array.from({ length: 8 }, (_, n) => ({ id: `item${String(n).padStart(22, '0')}`, title: `${long} ${n}`, category: 'Login', notes: '', sections: [], fields: [] }));
    const b = withAccount(fakeAccount([VAULT], { [VAULT.id]: items }));
    await b.start();
    const res = await call(b.options.socketPath, req('xx'));
    assert.ok(res?.ok === true && res.op === 'search');
    assert.ok(res.results.length > 0 && res.results.length < 8, String(res.results.length));
    assert.equal(res.truncated, true);
    assert.ok(Buffer.byteLength(encodeLine(res)) <= 1024 * 1024);
  });
});

describe('fields: refs name the real vault (B5)', () => {
  let h: Harness | undefined;
  afterEach(() => h?.cleanup());

  async function fieldsOf(a: FakeAccount, ref: string): Promise<Response | null> {
    h = harness({ connect: async () => a });
    await h.start();
    return call(h.options.socketPath, { v: PROTOCOL_VERSION, op: 'fields', account: 'ACCOUNTUUID', ref });
  }

  test('through the Personal alias, the answer carries the real vault id', async () => {
    const res = await fieldsOf(account(), `op://Personal/Deploy laptop`);
    assert.ok(res?.ok === true && res.op === 'fields');
    assert.equal(res.vault, 'My Vault');
    assert.equal(res.vaultId, MINE.id);
  });

  test('an item id under the wrong vault: the answer carries the vault that holds it', async () => {
    const res = await fieldsOf(account(), `op://Private/${ITEM_ID}`);
    assert.ok(res?.ok === true && res.op === 'fields');
    assert.equal(res.vault, 'Deploy');
    assert.equal(res.vaultId, VAULT.id);
  });

  test('a direct ref, by title or by id, answers as before, without vaultId', async () => {
    for (const ref of ['op://Deploy/Deploy server', `op://${VAULT.id}/${ITEM_ID}`, 'op://deploy/Deploy server']) {
      const res = await fieldsOf(account(), ref);
      assert.ok(res?.ok === true && res.op === 'fields', ref);
      assert.equal('vaultId' in res, false, ref);
      h?.cleanup();
      h = undefined;
    }
  });
});

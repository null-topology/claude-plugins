import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { markTicket, readMarker } from '../../src/coexist/markers.ts';
import { markerPath } from '../../src/coexist/paths.ts';
import { TICKET_ID_PATTERN, type Response } from '../../src/protocol.ts';
import { TICKET_PREFIX } from '../../src/paths.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';
import { ITEM_NAME, ITEM_REF, PIN_REF, PIN_VALUE, TOKEN_REF, TOKEN_VALUE, USERNAME_REF, USERNAME_VALUE, VAULT } from './fixtures.ts';
import { call, harness, issue, issueRequest, OTHER_SESSION, SESSION, type Harness } from './harness.ts';

const v = PROTOCOL_VERSION;
let h: Harness;

beforeEach(async () => {
  h = harness();
  await h.start();
});

afterEach(() => h.cleanup());

function failure(res: Response | null): string {
  return res !== null && !res.ok ? res.code : `not a failure: ${JSON.stringify(res)}`;
}

describe('issue_tickets', () => {
  test('returns ids, the expiry and a field summary; no value, no window', async () => {
    const res = await call(h.options.socketPath, issueRequest({ count: 3 }));
    assert.ok(res !== null && res.ok && res.op === 'issue_tickets');
    assert.equal(res.tickets.length, 3);
    for (const id of res.tickets) assert.match(id, TICKET_ID_PATTERN);
    assert.ok(Date.parse(res.expiresAt) > Date.now() + 9 * 60 * 1000);
    assert.deepEqual(res.field, {
      ref: TOKEN_REF,
      vault: VAULT.name,
      item: ITEM_NAME,
      itemType: 'Login',
      path: 'fields/api token',
      cls: 'secret',
      masked: true,
      short: false,
    });
    assert.ok(!JSON.stringify(res).includes(TOKEN_VALUE));
  });

  test('a short secret is summarised as short and unmasked', async () => {
    const res = await call(h.options.socketPath, issueRequest({ ref: PIN_REF }));
    assert.ok(res !== null && res.ok && res.op === 'issue_tickets');
    assert.equal(res.field.ref, PIN_REF);
    assert.equal(res.field.path, 'fields/pin');
    assert.equal(res.field.cls, 'secret');
    assert.equal(res.field.short, true);
    assert.equal(res.field.masked, false);
    assert.ok(!JSON.stringify(res).includes(PIN_VALUE));
  });

  test('a plain field is summarised as plain and unmasked', async () => {
    const res = await call(h.options.socketPath, issueRequest({ ref: USERNAME_REF }));
    assert.ok(res !== null && res.ok && res.op === 'issue_tickets');
    assert.equal(res.field.ref, USERNAME_REF);
    assert.equal(res.field.path, 'login/username');
    assert.equal(res.field.cls, 'plain');
    assert.equal(res.field.masked, false);
    assert.ok(!JSON.stringify(res).includes(USERNAME_VALUE));
  });

  test('fails when the field does not resolve or the reference is malformed', async () => {
    assert.equal(failure(await call(h.options.socketPath, issueRequest({ ref: `${ITEM_REF}/fields/no such field` }))), 'not_found');
    assert.equal(failure(await call(h.options.socketPath, issueRequest({ ref: 'not a reference' }))), 'bad_ref');
  });

  test('the broker refuses a reason over 500 characters itself, before any lookup', async () => {
    const res = await call(h.options.socketPath, issueRequest({ reason: 'ж'.repeat(501) }));
    assert.equal(failure(res), 'internal');
    assert.deepEqual(h.backend.calls, []);
    const fits = await call(h.options.socketPath, issueRequest({ reason: 'ж'.repeat(500) }));
    assert.ok(fits !== null && fits.ok && fits.op === 'issue_tickets');
  });
});

describe('release', () => {
  test('voids an unused ticket, refuses another session\'s, reports an unknown one', async () => {
    const [mine] = await issue(h.options.socketPath);
    const [theirs] = await issue(h.options.socketPath, { session: { id: OTHER_SESSION } });
    const res = await call(h.options.socketPath, {
      v,
      op: 'release',
      session: SESSION,
      tickets: [mine ?? '', theirs ?? '', `${TICKET_PREFIX}zzzzzzzzzzzzzzzz`],
    });
    assert.deepEqual(res, {
      ok: true,
      op: 'release',
      results: [
        { ticket: mine, result: 'voided' },
        { ticket: theirs, result: 'not_owner' },
        { ticket: `${TICKET_PREFIX}zzzzzzzzzzzzzzzz`, result: 'unknown' },
      ],
    });
  });

  test('removes the ids from the marker also when the broker does not know them', async () => {
    markTicket(h.sharedDir, SESSION, 'bitwarden-bridge', `${TICKET_PREFIX}zzzzzzzzzzzzzzzz`);
    markTicket(h.sharedDir, SESSION, 'bitwarden-bridge', `${TICKET_PREFIX}yyyyyyyyyyyyyyyy`);
    await call(h.options.socketPath, { v, op: 'release', session: SESSION, tickets: [`${TICKET_PREFIX}zzzzzzzzzzzzzzzz`] });
    assert.deepEqual(readMarker(h.sharedDir, SESSION, 'bitwarden-bridge'), [`${TICKET_PREFIX}yyyyyyyyyyyyyyyy`]);
    await call(h.options.socketPath, { v, op: 'release', session: SESSION, tickets: [`${TICKET_PREFIX}yyyyyyyyyyyyyyyy`] });
    assert.equal(existsSync(markerPath(h.sharedDir, SESSION, 'bitwarden-bridge')), false);
  });
});

describe('mask and end_session', () => {
  test('mask of a session without masks answers known: false, with or without marker ids; missing names every marker id', async () => {
    for (const tickets of [[], [`${TICKET_PREFIX}zzzzzzzzzzzzzzzz`], [`${TICKET_PREFIX}yyyyyyyyyyyyyyyy`, `${TICKET_PREFIX}zzzzzzzzzzzzzzzz`, `${TICKET_PREFIX}yyyyyyyyyyyyyyyy`]]) {
      assert.deepEqual(await call(h.options.socketPath, { v, op: 'mask', session: SESSION, tickets, output: 'hello' }), {
        ok: true,
        op: 'mask',
        known: false,
        changed: false,
        output: null,
        missing: [...new Set(tickets)],
      });
    }
  });

  test('end_session forgets the session\'s tickets', async () => {
    const [id] = await issue(h.options.socketPath);
    assert.deepEqual(await call(h.options.socketPath, { v, op: 'end_session', session: SESSION }), { ok: true, op: 'end_session' });
    const res = await call(h.options.socketPath, { v, op: 'release', session: SESSION, tickets: [id ?? ''] });
    assert.ok(res !== null && res.ok && res.op === 'release');
    assert.equal(res.results[0]?.result, 'unknown');
  });
});

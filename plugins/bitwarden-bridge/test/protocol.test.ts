import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { requestRunning } from '../src/mcp/broker-client.ts';
import { encodeAck, encodeLine, FAILURE_CODES, FrameError, lineReader, MAX_REASON_LENGTH, parseAck, parseRequest, parseResponse, readLine, type Request, type Response } from '../src/protocol.ts';
import { PROTOCOL_VERSION } from '../src/version.ts';
import { TICKET_PREFIX } from '../src/paths.ts';
import { harness } from './broker/harness.ts';
import { ACCOUNT } from './broker/fixtures.ts';

/** A ticket id of this bridge. */
const TICKET = `${TICKET_PREFIX}abcdefghijklmnop`;
const ISSUE: Request = {
  v: PROTOCOL_VERSION,
  op: 'issue_tickets',
  ref: 'bw://~/Item/fields/token',
  reason: 'deploy the staging stack',
  count: 1,
  session: { id: 'session-0000-test', title: 'Deploy' },
  agent: { id: 'main' },
};

const ENTRY = { path: 'fields/token', ref: 'bw://~/Item/fields/token', label: 'token', type: 'Hidden', cls: 'secret' };
const DESCRIPTION = {
  ref: 'bw://~/Item',
  vault: { id: null, name: 'My vault' },
  item: { id: 'item-1', name: 'Item', type: 'Login' },
  folder: 'Work',
  collections: [],
  reprompt: false,
  fields: [ENTRY, { ...ENTRY, path: 'login/username', ref: 'bw://~/Item/login/username', label: 'Username', type: 'Text', cls: 'plain' }],
};

describe('encodeLine', () => {
  test('one JSON document on one line, ending in a newline', () => {
    const line = encodeLine(ISSUE);
    assert.ok(line.endsWith('\n'));
    assert.equal(line.indexOf('\n'), line.length - 1);
    assert.deepEqual(parseRequest(line.slice(0, -1)), ISSUE);
  });
});

describe('parseRequest', () => {
  test('accepts every op and keeps only the known fields', () => {
    assert.deepEqual(parseRequest(`{"v":${PROTOCOL_VERSION},"op":"status","extra":1}`), { v: PROTOCOL_VERSION, op: 'status' });
    assert.deepEqual(parseRequest(`{"v":${PROTOCOL_VERSION},"op":"fields","account":"a","ref":"bw://V/I","x":true}`), { v: PROTOCOL_VERSION, op: 'fields', ref: 'bw://V/I' });
    const untitled = { id: 'session-0000-test' };
    const issue = parseRequest(JSON.stringify({ ...ISSUE, session: untitled, extra: 'x' }));
    assert.deepEqual(issue, { ...ISSUE, session: untitled });
  });

  test('rejects another protocol version, an unknown op, missing or mistyped fields, and non-JSON', () => {
    const bad = [
      JSON.stringify({ v: PROTOCOL_VERSION - 1, op: 'status' }),
      '{"op":"status"}',
      `{"v":${PROTOCOL_VERSION},"op":"delete"}`,
      `{"v":${PROTOCOL_VERSION},"op":"fields"}`,
      `{"v":${PROTOCOL_VERSION},"op":"fields","ref":1}`,
      JSON.stringify({ ...ISSUE, reason: undefined }),
      JSON.stringify({ ...ISSUE, session: { id: 7 } }),
      JSON.stringify({ ...ISSUE, session: { id: 'session-0000-test', title: 3 } }),
      JSON.stringify({ ...ISSUE, agent: { id: 'main', type: 3 } }),
      JSON.stringify({ ...ISSUE, agent: 'main' }),
      // `get` was removed with the grants.
      `{"v":${PROTOCOL_VERSION},"op":"get","ref":"bw://V/I/f","reason":"r","session":{"id":"session-0000-test"},"held":{}}`,
      '[]',
      'null',
      `{"v":${PROTOCOL_VERSION},`,
    ];
    for (const line of bad) assert.equal(parseRequest(line), null, line);
  });
});

describe('parseResponse', () => {
  test('accepts each success for the op that was asked', () => {
    const status = { ok: true, op: 'status', account: { ...ACCOUNT }, exitsAt: '2026-10-28T13:00:00.000Z' };
    assert.deepEqual(parseResponse(JSON.stringify(status), 'status'), status);
    const fields = { ok: true, op: 'fields', ...DESCRIPTION };
    assert.deepEqual(parseResponse(JSON.stringify(fields), 'fields'), fields);
  });

  test('accepts every failure code with a message; the grant-era codes are gone', () => {
    for (const code of FAILURE_CODES) {
      assert.deepEqual(parseResponse(JSON.stringify({ ok: false, code, message: 'm' }), 'fields'), { ok: false, code, message: 'm' });
    }
    for (const code of ['name_conflict', 'peer_outdated']) {
      assert.equal(parseResponse(JSON.stringify({ ok: false, code, message: 'm' }), 'fields'), null, code);
    }
  });

  test('accepts the failure codes of the Bitwarden backend; bw_portable is gone', () => {
    for (const code of ['bw_missing', 'bw_too_old', 'not_logged_in', 'locked', 'timeout', 'no_permission']) {
      assert.ok((FAILURE_CODES as readonly string[]).includes(code), code);
      assert.deepEqual(parseResponse(JSON.stringify({ ok: false, code, message: 'm' }), 'redeem'), { ok: false, code, message: 'm' }, code);
    }
    assert.equal((FAILURE_CODES as readonly string[]).includes('bw_portable'), false);
    assert.equal(parseResponse(JSON.stringify({ ok: false, code: 'bw_portable', message: 'm' }), 'redeem'), null);
  });

  test('the codes only the desktop app integration of the copied backend used are gone; displaced stays', () => {
    for (const code of ['integration_off', 'auth_denied', 'auth_timeout', 'no_app']) {
      assert.equal((FAILURE_CODES as readonly string[]).includes(code), false, code);
      assert.equal(parseResponse(JSON.stringify({ ok: false, code, message: 'm' }), 'redeem'), null, code);
    }
    assert.ok((FAILURE_CODES as readonly string[]).includes('displaced'));
  });

  test('rejects a success for another op, an unknown code and malformed bodies', () => {
    const bad: [string, Request['op']][] = [
      ['{"ok":true,"op":"status","account":null,"exitsAt":"t"}', 'fields'],
      ['{"ok":false,"code":"exploded","message":"m"}', 'fields'],
      ['{"ok":false,"code":"denied"}', 'fields'],
      ['{"ok":true,"op":"status","accounts":[{"account":"a"}],"exitsAt":"t"}', 'status'],
      [JSON.stringify({ ok: true, op: 'fields', ...DESCRIPTION, fields: [{ ...ENTRY, ref: undefined }] }), 'fields'],
      [JSON.stringify({ ok: true, op: 'fields', ...DESCRIPTION, fields: [{ ...ENTRY, cls: 'concealed' }] }), 'fields'],
      ['{"ok":"true"}', 'status'],
      ['not json', 'status'],
    ];
    for (const [line, op] of bad) assert.equal(parseResponse(line, op), null, line);
  });
});

describe('readLine', () => {
  test('returns the first line across chunks, multi-byte characters included', async () => {
    const stream = new PassThrough();
    const pending = readLine(stream);
    const bytes = Buffer.from('{"a":"é·x"}\nrest');
    stream.write(bytes.subarray(0, 7));
    stream.write(bytes.subarray(7));
    assert.equal(await pending, '{"a":"é·x"}');
  });

  test('a stream that ends or fails before a newline gives null', async () => {
    const ended = new PassThrough();
    const pending = readLine(ended);
    ended.end('{"partial":');
    assert.equal(await pending, null);
    const failed = new PassThrough();
    const pendingFailed = readLine(failed);
    failed.destroy(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    assert.equal(await pendingFailed, null);
  });

  test('a line longer than the limit is a FrameError', async () => {
    const stream = new PassThrough();
    const pending = readLine(stream, 16);
    stream.write('x'.repeat(17));
    await assert.rejects(pending, FrameError);
  });
});

describe('protocol v1', () => {
  const v = PROTOCOL_VERSION;
  const issue: Request = {
    v,
    op: 'issue_tickets',
    ref: 'bw://~/Deploy server/fields/api token',
    reason: 'deploy the staging site',
    count: 2,
    session: { id: 'session-0000-test', title: 'Deploy' },
    agent: { id: 'agent-1', type: 'general-purpose' },
  };

  test('the protocol version is 1', () => {
    assert.equal(PROTOCOL_VERSION, 1);
  });

  test('search parses back trimmed, with an optional vault and fields flag', () => {
    const search: Request = { v, op: 'search', query: 'deploy', vault: '~', fields: true };
    assert.deepEqual(parseRequest(encodeLine(search).trimEnd()), search);
    assert.deepEqual(parseRequest(JSON.stringify({ v, op: 'search', query: '  ab  ' })), { v, op: 'search', query: 'ab' });
  });

  test('query too short or too long: a search request is malformed', () => {
    for (const query of ['', 'a', '  a  ', 'x'.repeat(201), 7]) {
      assert.equal(parseRequest(JSON.stringify({ v, op: 'search', query })), null, String(query));
    }
    assert.notEqual(parseRequest(JSON.stringify({ v, op: 'search', query: 'x'.repeat(200) })), null);
    assert.equal(parseRequest(JSON.stringify({ v, op: 'search', query: 'ab', fields: 'yes' })), null);
    assert.equal(parseRequest(JSON.stringify({ v, op: 'search', query: 'ab', vault: 1 })), null);
  });

  test('a search vault is 1 to 200 characters', () => {
    assert.equal(parseRequest(JSON.stringify({ v, op: 'search', query: 'ab', vault: '' })), null);
    assert.equal(parseRequest(JSON.stringify({ v, op: 'search', query: 'ab', vault: 'x'.repeat(201) })), null);
    assert.deepEqual(parseRequest(JSON.stringify({ v, op: 'search', query: 'ab', vault: 'x'.repeat(200) })), { v, op: 'search', query: 'ab', vault: 'x'.repeat(200) });
  });

  test('a search request drops an account', () => {
    assert.deepEqual(parseRequest(JSON.stringify({ v, op: 'search', account: 'a', query: 'deploy' })), { v, op: 'search', query: 'deploy' });
  });

  test('a search answer parses back, item and field hits with and without a place', () => {
    const answer: Response = {
      ok: true,
      op: 'search',
      results: [
        { ref: 'bw://~/Deploy server', vault: { id: null, name: 'My vault' }, item: { id: 'i', name: 'Deploy server', type: 'Login' } },
        {
          ref: 'bw://~/Deploy server',
          vault: { id: null, name: 'My vault' },
          item: { id: 'i', name: 'Deploy server', type: 'Login' },
          folder: 'Work',
          field: { path: 'fields/api token', ref: 'bw://~/Deploy server/fields/api token' },
        },
        {
          ref: 'bw://org-1/Services',
          vault: { id: 'org-1', name: 'Acme' },
          item: { id: 'j', name: 'Services', type: 'Secure note' },
          collections: ['Ops', 'Staging'],
          field: { path: 'notes', ref: 'bw://org-1/Services/notes' },
        },
      ],
      truncated: true,
    };
    assert.deepEqual(parseResponse(encodeLine(answer).trimEnd(), 'search'), answer);
    assert.equal(parseResponse(JSON.stringify({ ...answer, truncated: 'no' }), 'search'), null);
    assert.equal(parseResponse(JSON.stringify({ ...answer, results: [{ vault: { id: null } }] }), 'search'), null);
    assert.equal(parseResponse(JSON.stringify({ ...answer, results: [{ ...answer.results[0], collections: [1] }] }), 'search'), null);
    // `skipped` is gone: an extra key is not kept.
    const parsed = parseResponse(JSON.stringify({ ...answer, skipped: 2 }), 'search');
    assert.ok(parsed !== null && !('skipped' in parsed));
  });

  test('a fields answer parses back as an item description, the folder only when set', () => {
    const answer: Response = { ok: true, op: 'fields', ...DESCRIPTION, fields: [{ path: 'notes', ref: 'bw://~/Item/notes', label: 'Notes', type: 'Notes', cls: 'hidden' }] } as Response;
    assert.deepEqual(parseResponse(encodeLine(answer).trimEnd(), 'fields'), answer);
    const plain = parseResponse(JSON.stringify({ ...answer, folder: undefined }), 'fields');
    assert.equal(plain !== null && 'folder' in plain, false);
    assert.equal(parseResponse(JSON.stringify({ ...answer, reprompt: 'no' }), 'fields'), null);
    assert.equal(parseResponse(JSON.stringify({ ...answer, collections: undefined }), 'fields'), null);
    assert.equal(parseResponse(JSON.stringify({ ...answer, vault: 'My vault' }), 'fields'), null);
  });

  test('status answers the account, or null; never an absent or malformed one', () => {
    const at = '2026-10-28T13:00:00.000Z';
    const withAccount: Response = { ok: true, op: 'status', account: { ...ACCOUNT }, exitsAt: at };
    assert.deepEqual(parseResponse(encodeLine(withAccount).trimEnd(), 'status'), withAccount);
    const none: Response = { ok: true, op: 'status', account: null, exitsAt: at };
    assert.deepEqual(parseResponse(encodeLine(none).trimEnd(), 'status'), none);
    for (const account of [undefined, 'user@example.test', { email: 'user@example.test' }, { email: 1, server: 's' }, []]) {
      assert.equal(parseResponse(JSON.stringify({ ok: true, op: 'status', account, exitsAt: at }), 'status'), null, JSON.stringify(account));
    }
  });

  test('issue_tickets parses back and checks count, session and agent', () => {
    assert.deepEqual(parseRequest(encodeLine(issue).trimEnd()), issue);
    for (const count of [0, 6, 1.5, '2']) assert.equal(parseRequest(JSON.stringify({ ...issue, count })), null, String(count));
    assert.equal(parseRequest(JSON.stringify({ ...issue, session: { id: '../x' } })), null);
    assert.equal(parseRequest(JSON.stringify({ ...issue, agent: { id: '' } })), null);
  });

  test('issue_tickets without count is malformed: the default of 1 lives in the tool', () => {
    const { count: _count, ...noCount } = issue as Extract<Request, { op: 'issue_tickets' }>;
    assert.equal(parseRequest(JSON.stringify(noCount)), null);
    for (const key of ['session', 'agent', 'ref', 'reason']) {
      const copy: Record<string, unknown> = { ...issue };
      delete copy[key];
      assert.equal(parseRequest(JSON.stringify(copy)), null, key);
    }
  });

  test('issue_tickets carries no account: one sent is not kept', () => {
    const parsed = parseRequest(JSON.stringify({ ...issue, account: 'a', accountLabel: 'Work' }));
    assert.deepEqual(parsed, issue);
  });

  test('issue_tickets takes a reason of at most 500 characters, counted as string length', () => {
    assert.equal(MAX_REASON_LENGTH, 500);
    const cyrillic = (n: number) => 'ж'.repeat(n);
    // 500 Cyrillic characters are 1000 UTF-8 bytes: the limit counts characters, not bytes.
    const fits = { ...issue, reason: cyrillic(500) };
    assert.equal(Buffer.byteLength(fits.reason), 1000);
    assert.deepEqual(parseRequest(encodeLine(fits).trimEnd()), fits);
    assert.equal(parseRequest(JSON.stringify({ ...issue, reason: cyrillic(501) })), null);
    assert.equal(parseRequest(JSON.stringify({ ...issue, reason: 'x'.repeat(501) })), null);
  });

  test('status and fields requests parse back', () => {
    const requests: Request[] = [
      { v, op: 'status' },
      { v, op: 'fields', ref: 'bw://~/Deploy server' },
    ];
    for (const req of requests) assert.deepEqual(parseRequest(encodeLine(req).trimEnd()), req, req.op);
  });

  test('redeem, mask, release and end_session parse back; a bad session id is rejected', () => {
    const requests: Request[] = [
      { v, op: 'redeem', ticket: TICKET, session: 'session-0000-test' },
      { v, op: 'mask', session: 'session-0000-test', tickets: [TICKET], output: { stdout: 'x', interrupted: false } },
      { v, op: 'release', session: 'session-0000-test', tickets: [TICKET] },
      { v, op: 'end_session', session: 'session-0000-test' },
    ];
    for (const req of requests) {
      assert.deepEqual(parseRequest(encodeLine(req).trimEnd()), req, req.op);
      assert.equal(parseRequest(JSON.stringify({ ...req, session: 'a/b' })), null, req.op);
    }
    // An empty ticket list is valid; a mask request without `output` is not.
    const unmarked: Request = { v, op: 'mask', session: 'session-0000-test', tickets: [], output: 'x' };
    assert.deepEqual(parseRequest(JSON.stringify(unmarked)), unmarked);
    assert.equal(parseRequest(JSON.stringify({ v, op: 'mask', session: 'session-0000-test', tickets: [TICKET] })), null);
    assert.equal(parseRequest(JSON.stringify({ v, op: 'mask', session: 'session-0000-test', output: 'x' })), null);
    assert.equal(parseRequest(JSON.stringify({ v, op: 'mask', session: 'session-0000-test', tickets: [1], output: 'x' })), null);
    assert.equal(parseRequest(JSON.stringify({ v, op: 'release', session: 'session-0000-test', tickets: [1] })), null);
  });

  test('the new answers parse back for their op only', () => {
    const issued: Response = {
      ok: true,
      op: 'issue_tickets',
      tickets: [TICKET],
      expiresAt: '2026-10-29T12:10:00.000Z',
      field: { ref: 'bw://~/Deploy server/fields/api token', vault: 'My vault', item: 'Deploy server', itemType: 'Login', path: 'fields/api token', cls: 'secret', masked: true, short: false },
    };
    const answers: [Request['op'], Response][] = [
      ['issue_tickets', issued],
      ['redeem', { ok: true, op: 'redeem', value: 'synthetic-api-token-value' }],
      ['mask', { ok: true, op: 'mask', known: true, changed: true, output: [`<masked ticket=${TICKET}>`], missing: [] }],
      ['mask', { ok: true, op: 'mask', known: false, changed: false, output: null, missing: [TICKET] }],
      ['release', { ok: true, op: 'release', results: [{ ticket: TICKET, result: 'voided' }] }],
      ['release', { ok: true, op: 'release', results: [{ ticket: TICKET, result: 'in_flight' }] }],
      ['release', { ok: true, op: 'release', results: [{ ticket: TICKET, result: 'mask_kept' }] }],
      ['end_session', { ok: true, op: 'end_session' }],
    ];
    for (const [op, answer] of answers) {
      assert.deepEqual(parseResponse(encodeLine(answer).trimEnd(), op), answer, op);
      assert.equal(parseResponse(encodeLine(answer).trimEnd(), 'status'), null, op);
    }
    // Valid but for the ticket id.
    assert.equal(parseResponse(JSON.stringify({ ...issued, tickets: [TICKET, 'nope'] }), 'issue_tickets'), null);
    // Valid but for the field summary: an unknown class, a missing path.
    const field = (issued as Extract<Response, { op: 'issue_tickets' }>).field;
    assert.equal(parseResponse(JSON.stringify({ ...issued, field: { ...field, cls: 'hidden' } }), 'issue_tickets'), null);
    assert.equal(parseResponse(JSON.stringify({ ...issued, field: { ...field, path: undefined } }), 'issue_tickets'), null);
    assert.equal(parseResponse(JSON.stringify({ ok: true, op: 'release', results: [{ ticket: 't', result: 'gone' }] }), 'release'), null);
    assert.equal(parseResponse(JSON.stringify({ ok: true, op: 'mask', known: false, changed: false, output: null }), 'mask'), null);
    assert.equal(parseResponse(JSON.stringify({ ok: true, op: 'mask', known: false, changed: false, output: null, missing: [1] }), 'mask'), null);
  });

  test('the ticket failure codes exist', () => {
    for (const code of ['expired', 'busy', 'not_owner', 'other_agent', 'no_command', 'unknown', 'used', 'voided', 'field_gone']) {
      assert.ok((FAILURE_CODES as readonly string[]).includes(code), code);
    }
  });

  test('acknowledgements', () => {
    assert.equal(encodeAck('received'), `{"v":${v},"op":"received"}\n`);
    assert.equal(parseAck(encodeAck('delivered').trimEnd()), 'delivered');
    assert.equal(parseAck(encodeAck('not_delivered').trimEnd()), 'not_delivered');
    assert.equal(parseAck(JSON.stringify({ v: v - 1, op: 'delivered' })), null);
    assert.equal(parseAck(null), null);
  });
});

describe('lineReader', () => {
  test('reads successive lines, several from one chunk, then null at the end', async () => {
    const stream = new PassThrough();
    const lines = lineReader(stream);
    stream.write('{"a":1}\n{"b":2}\n{"c"');
    stream.end(':3}\n');
    assert.equal(await lines.next(), '{"a":1}');
    assert.equal(await lines.next(), '{"b":2}');
    assert.equal(await lines.next(), '{"c":3}');
    assert.equal(await lines.next(), null);
  });

  test('a line longer than the limit is a FrameError', async () => {
    const stream = new PassThrough();
    const lines = lineReader(stream, 8);
    stream.write('0123456789');
    await assert.rejects(lines.next(), FrameError);
  });

  test('a lowered limit holds for lines already received', async () => {
    const stream = new PassThrough();
    const lines = lineReader(stream, 64);
    stream.write('{"first":1}\n0123456789012345\n');
    assert.equal(await lines.next(), '{"first":1}');
    lines.limit(8);
    await assert.rejects(lines.next(), FrameError);
  });

  test('lowering the limit below a buffered partial line fails a pending read', async () => {
    const stream = new PassThrough();
    const lines = lineReader(stream, 64);
    const pending = lines.next();
    stream.write('0123456789012345');
    // Let the partial line reach the reader while next() waits for its newline.
    await new Promise((resolve) => setImmediate(resolve));
    lines.limit(8);
    await assert.rejects(pending, FrameError);
  });
});

describe('fields without variable names', () => {
  test('a field needs no name and a name is not kept', () => {
    const line = JSON.stringify({
      ok: true,
      op: 'fields',
      ...DESCRIPTION,
      fields: [{ ...ENTRY, name: 'LEGACY_VARIABLE' }],
    });
    const res = parseResponse(line, 'fields');
    assert.ok(res !== null && res.ok && res.op === 'fields');
    assert.deepEqual(res.fields, [ENTRY]);
  });
});

describe('status through the broker client', () => {
  test('a running broker answers status with null before any unlock, then with the account', async () => {
    const h = harness();
    try {
      await h.start();
      const options = { stateDir: h.stateDir, env: {} };
      const before = await requestRunning({ v: PROTOCOL_VERSION, op: 'status' }, options);
      assert.ok(before.ok && before.op === 'status');
      assert.equal(before.account, null);
      h.backend.unlockedAs = { ...ACCOUNT };
      const after = await requestRunning({ v: PROTOCOL_VERSION, op: 'status' }, options);
      assert.ok(after.ok && after.op === 'status');
      assert.deepEqual(after.account, ACCOUNT);
    } finally {
      h.cleanup();
    }
  });
});

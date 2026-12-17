import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { brokerSocketPath } from '../../src/mcp/broker-client.ts';
import { createMcpServer, createTools, INSTRUCTIONS, TOOL_NAMES, type ToolDeps, type Tools } from '../../src/mcp/tools.ts';
import type { FieldEntry, ItemDescription, Response, SearchHit } from '../../src/protocol.ts';
import { TICKET_PREFIX } from '../../src/paths.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';
import { fixtureSecrets, ITEM_ID, ITEM_REF, TOKEN_REF } from '../broker/fixtures.ts';
import { harness } from '../broker/harness.ts';
import { SESSION_ID } from '../hooks/helpers.ts';

/** A ticket id of this bridge: the prefix and 16 times `c`. */
function ticket(c: string): string {
  return `${TICKET_PREFIX}${c.repeat(16)}`;
}
const TA = ticket('a');
const TB = ticket('b');
const TC = ticket('c');
const TD = ticket('d');
const TE = ticket('e');

function failure(code: Extract<Response, { ok: false }>['code'], message: string): Response {
  return { ok: false, code, message };
}

type Answer = Response | 'close';
type Handler = (req: Record<string, unknown>, connection: number) => Answer | Promise<Answer>;

let root: string;
let stateDir: string;
let servers: Server[];
let sockets: Socket[];
let spawns: number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bw-tools-'));
  stateDir = join(root, 'state');
  assert.ok(brokerSocketPath(stateDir).startsWith(stateDir), 'the test socket must live in the test state directory');
  servers = [];
  sockets = [];
  spawns = 0;
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  rmSync(root, { recursive: true, force: true });
});

/** A fake broker on the test socket; records each request it reads. */
async function broker(handler: Handler): Promise<Record<string, unknown>[]> {
  const path = brokerSocketPath(stateDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const requests: Record<string, unknown>[] = [];
  let connections = 0;
  const server = createServer((socket) => {
    sockets.push(socket);
    const connection = ++connections;
    let buffer = '';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const req = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>;
      requests.push(req);
      void Promise.resolve(handler(req, connection)).then((answer) => {
        if (answer === 'close') socket.destroy();
        else socket.end(`${JSON.stringify(answer)}\n`);
      });
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  return requests;
}

function tools(overrides: Partial<ToolDeps> = {}): Tools {
  return createTools({
    stateDir,
    broker: {
      stateDir,
      spawnBroker: () => {
        spawns++;
      },
      startTimeoutMs: 300,
      retryIntervalMs: 20,
    },
    ...overrides,
  });
}

// Typed as the Response member, not `as const`: a readonly tuple does not fit its `tickets: string[]`.
const ISSUED: Extract<Response, { ok: true; op: 'issue_tickets' }> = {
  ok: true,
  op: 'issue_tickets',
  tickets: [TA, TB],
  expiresAt: '2026-10-29T12:10:00.000Z',
  field: { ref: TOKEN_REF, vault: 'My vault', item: 'Deploy server', itemType: 'Login', path: 'fields/api token', cls: 'secret', masked: true, short: false },
};

const issueArgs = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  ref: TOKEN_REF,
  reason: ' deploy the staging site ',
  session_id: SESSION_ID,
  agent_id: 'agent-1',
  agent_type: 'general-purpose',
  ...extra,
});

describe('issue_tickets', () => {
  test('sends the field, the trimmed reason, the session and the agent; answers ids, never a value', async () => {
    const requests = await broker(() => ISSUED);
    const result = await tools().call('issue_tickets', issueArgs({ count: 2 }));
    assert.equal(result.isError, false, result.text);
    assert.ok(
      result.text.startsWith(
        `Issued 2 tickets for fields/api token (a secret, masked in Bash output as <masked ticket=…>) of item "Deploy server" (Login) in vault "My vault", ref ${TOKEN_REF}, valid until 2026-10-29T12:10:00.000Z, one use each:`,
      ),
      result.text,
    );
    assert.ok(result.text.includes(`\n- ${TA}\n- ${TB}\n`));
    assert.ok(result.text.includes(`TOKEN="$(bw-bridge redeem ${TA})"`));
    const req = requests[0] ?? {};
    assert.equal(req['op'], 'issue_tickets');
    assert.equal(req['ref'], TOKEN_REF);
    assert.equal(req['count'], 2);
    assert.equal(req['reason'], 'deploy the staging site');
    assert.deepEqual(req['session'], { id: SESSION_ID });
    assert.deepEqual(req['agent'], { id: 'agent-1', type: 'general-purpose' });
  });

  test('count defaults to 1 and stops at 5', async () => {
    const requests = await broker(() => ({ ...ISSUED, tickets: [TA] }));
    assert.equal((await tools().call('issue_tickets', issueArgs())).isError, false);
    assert.equal(requests[0]?.['count'], 1);
    const tooMany = await tools().call('issue_tickets', issueArgs({ count: 6 }));
    assert.equal(tooMany.isError, true);
    assert.match(tooMany.text, /^invalid_arguments: count/);
  });

  test('says when a value will not be masked', async () => {
    await broker(() => ({ ...ISSUED, tickets: [TA], field: { ...ISSUED.field, masked: false, short: true } }));
    assert.match((await tools().call('issue_tickets', issueArgs())).text, /a secret shorter than 8 characters: NOT masked/);
  });

  test('needs the session and the agent the hook injects; without them it asks the broker nothing', async () => {
    const requests = await broker(() => ISSUED);
    for (const sessionId of [undefined, '', '../escape', 'session-1111-test/..']) {
      const result = await tools().call('issue_tickets', issueArgs({ session_id: sessionId }));
      assert.equal(result.isError, true, String(sessionId));
      assert.match(result.text, /^no_session: No session id reached the server\. /, String(sessionId));
    }
    for (const agentId of [undefined, '']) {
      const result = await tools().call('issue_tickets', issueArgs({ agent_id: agentId }));
      assert.equal(result.isError, true, String(agentId));
      assert.match(result.text, /^no_session: No agent id reached the server\. /, String(agentId));
    }
    assert.equal(requests.length, 0);
  });

  test('takes a reason of 500 characters and refuses 501 without asking the broker', async () => {
    const requests = await broker(() => ({ ...ISSUED, tickets: [TA] }));
    const atLimit = await tools().call('issue_tickets', issueArgs({ reason: 'r'.repeat(500) }));
    assert.equal(atLimit.isError, false, atLimit.text);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.['reason'], 'r'.repeat(500));
    const tooLong = await tools().call('issue_tickets', issueArgs({ reason: 'r'.repeat(501) }));
    assert.equal(tooLong.isError, true);
    assert.equal(tooLong.text, 'invalid_arguments: reason: must be at most 500 characters');
    assert.equal(requests.length, 1, 'a refused reason sends no broker request');
  });

  test('counts the reason limit in code points: 500 non-BMP characters pass, 501 are refused without asking the broker', async () => {
    const requests = await broker(() => ({ ...ISSUED, tickets: [TA] }));
    const grin = '\u{1F600}';
    const atLimit = await tools().call('issue_tickets', issueArgs({ reason: grin.repeat(500) }));
    assert.equal(atLimit.isError, false, atLimit.text);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.['reason'], grin.repeat(500));
    const tooLong = await tools().call('issue_tickets', issueArgs({ reason: grin.repeat(501) }));
    assert.equal(tooLong.isError, true);
    assert.equal(tooLong.text, 'invalid_arguments: reason: must be at most 500 characters');
    assert.equal(requests.length, 1, 'a refused reason sends no broker request');
  });

  test('a blank reason or a missing ref is rejected before asking the broker', async () => {
    const requests = await broker(() => ISSUED);
    for (const args of [issueArgs({ reason: '   ' }), issueArgs({ reason: undefined }), issueArgs({ ref: undefined })]) {
      const result = await tools().call('issue_tickets', args);
      assert.equal(result.isError, true);
      assert.ok(result.text.startsWith('invalid_arguments: '), result.text);
    }
    assert.equal(requests.length, 0);
  });

  test('sends no account: one Bitwarden account, the one bw is logged in to', async () => {
    const requests = await broker(() => ISSUED);
    const result = await tools().call('issue_tickets', issueArgs({ account: 'user@example.test' }));
    assert.equal(result.isError, false, result.text);
    assert.equal('account' in (requests[0] ?? {}), false);
    assert.equal('accountLabel' in (requests[0] ?? {}), false);
  });

  test('a broker failure is an error; one that cannot be started is too', async () => {
    const result = await tools().call('issue_tickets', issueArgs());
    assert.equal(result.isError, true);
    assert.ok(result.text.startsWith('broker_unavailable: '), result.text);
    assert.ok(spawns >= 1, 'the server tried to start the broker');
    await broker(() => failure('not_found', 'No field fields/api token in item "Deploy server".'));
    assert.deepEqual(await tools().call('issue_tickets', issueArgs()), { isError: true, text: 'not_found: No field fields/api token in item "Deploy server".' });
  });
});

describe('release', () => {
  test('sends the ticket ids and reports each result', async () => {
    const requests = await broker(() => ({
      ok: true,
      op: 'release',
      results: [
        { ticket: TA, result: 'voided' },
        { ticket: TB, result: 'unmasked' },
        { ticket: TC, result: 'not_owner' },
        { ticket: TD, result: 'in_flight' },
        { ticket: TE, result: 'mask_kept' },
      ],
    }));
    const result = await tools().call('release', {
      tickets: [TA, ` ${TB}`, TC, TA, TD, TE],
      session_id: SESSION_ID,
      agent_id: 'main',
    });
    assert.equal(result.isError, false);
    assert.deepEqual(requests[0]?.['tickets'], [TA, TB, TC, TD, TE]);
    assert.equal(
      result.text,
      [
        `- ${TA}: voided; it can no longer be redeemed.`,
        `- ${TB}: mask dropped; at least one value this ticket held is no longer masked by any ticket, and copies of it written earlier to files or logs now show it in plain text.`,
        `- ${TC}: belongs to another session; not released.`,
        `- ${TD}: in flight; the value is on its way to the running command, the ticket will end used or voided, and it no longer masks that command's output; another ticket of this session may still mask the same value.`,
        `- ${TE}: this ticket's mask dropped; every value it held stays masked under another ticket of this session.`,
      ].join('\n'),
    );
  });

  test('without a session id it fails; an empty list is rejected; neither asks the broker', async () => {
    const requests = await broker(() => ({ ok: true, op: 'release', results: [] }));
    assert.match((await tools().call('release', { tickets: [TA] })).text, /^no_session: /);
    for (const sessionId of ['', '../escape', 'session-1111-test/..']) {
      const result = await tools().call('release', { tickets: [TA], session_id: sessionId });
      assert.equal(result.isError, true, sessionId);
      assert.match(result.text, /^no_session: No session id reached the server\. /, sessionId);
    }
    assert.match((await tools().call('release', { tickets: [], session_id: SESSION_ID })).text, /^invalid_arguments: /);
    assert.match((await tools().call('release', { tickets: ['  '], session_id: SESSION_ID })).text, /^invalid_arguments: tickets/);
    assert.equal(requests.length, 0);
  });
});

describe('fields', () => {
  const FIELDS: FieldEntry[] = [
    { path: 'login/username', ref: `${ITEM_REF}/login/username`, label: 'Username', type: 'Text', cls: 'plain' },
    { path: 'fields/token', ref: `${ITEM_REF}/fields/token`, label: 'token', type: 'Hidden', cls: 'secret' },
    { path: 'fields/#2', ref: `${ITEM_REF}/fields/#2`, label: 'pin', type: 'Hidden', cls: 'short' },
    { path: 'login/password', ref: `${ITEM_REF}/login/password`, label: 'Password', type: 'Password', cls: 'hidden' },
  ];
  const DESCRIBED: ItemDescription = {
    ref: ITEM_REF,
    vault: { id: null, name: 'My vault' },
    item: { id: ITEM_ID, name: 'Deploy server', type: 'Login' },
    folder: 'Work',
    collections: [],
    reprompt: false,
    fields: FIELDS,
  };

  test('lists paths, labels, types, classes and refs, without a session', async () => {
    const requests = await broker(() => ({ ok: true, op: 'fields', ...DESCRIBED }));
    const result = await tools().call('fields', { ref: ITEM_REF });
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(requests, [{ v: PROTOCOL_VERSION, op: 'fields', ref: ITEM_REF }]);
    const lines = result.text.split('\n');
    assert.ok(lines[0]?.startsWith(`Item "Deploy server" (Login) in vault "My vault", folder "Work"; ref ${ITEM_REF}.`), lines[0]);
    assert.ok(lines[0]?.endsWith('pass a field ref below to issue_tickets.'), lines[0]);
    assert.ok(lines.includes(`- login/username "Username": Text, not a secret, NOT masked; ref ${ITEM_REF}/login/username`), result.text);
    assert.ok(lines.includes(`- fields/token "token": Hidden, secret, masked in Bash output; ref ${ITEM_REF}/fields/token`), result.text);
    assert.ok(lines.includes(`- fields/#2 "pin": Hidden, secret shorter than 8 characters, NOT masked; ref ${ITEM_REF}/fields/#2`), result.text);
    assert.ok(lines.includes(`- login/password "Password": Password, hidden from this account by its organization, cannot be issued; ref ${ITEM_REF}/login/password`), result.text);
    assert.ok(!result.text.includes('$'), result.text);
  });

  test('says when the item has re-prompt on, collections, or no field with a value', async () => {
    await broker(() => ({ ok: true, op: 'fields', ...DESCRIBED, folder: undefined, collections: ['Ops'], reprompt: true, fields: [] }));
    const result = await tools().call('fields', { ref: ITEM_REF });
    const lines = result.text.split('\n');
    assert.ok(lines[0]?.includes('in vault "My vault", collections "Ops";'), lines[0]);
    assert.ok(lines.includes('The item has master password re-prompt on; the approval window shows it.'), result.text);
    assert.ok(lines.includes('The item has no field with a value.'), result.text);
  });

  test('a broker failure is an error', async () => {
    await broker(() => failure('not_found', 'No item "Item" in the personal vault.'));
    assert.deepEqual(await tools().call('fields', { ref: 'bw://~/Item' }), { isError: true, text: 'not_found: No item "Item" in the personal vault.' });
  });

  test('prints the canonical refs the broker gives, not the ref the agent wrote', async () => {
    const canonical = 'bw://~/0b6f3c1e-8f0a-4a57-9d43-2f1f0c9a7e11';
    await broker(() => ({ ok: true, op: 'fields', ...DESCRIBED, ref: canonical, fields: [{ ...FIELDS[1] as FieldEntry, ref: `${canonical}/fields/token` }] }));
    const result = await tools().call('fields', { ref: 'bw://personal/deploy server' });
    assert.equal(result.isError, false, result.text);
    assert.ok(result.text.includes(`ref ${canonical}.`), result.text);
    assert.ok(result.text.includes(`ref ${canonical}/fields/token`), result.text);
    assert.ok(!result.text.includes('bw://personal'), result.text);
  });
});

describe('search', () => {
  const HITS: SearchHit[] = [
    { ref: ITEM_REF, vault: { id: null, name: 'My vault' }, item: { id: ITEM_ID, name: 'Deploy server', type: 'Login' }, folder: 'Work' },
    {
      ref: 'bw://org-1/Services',
      vault: { id: 'org-1', name: 'Acme' },
      item: { id: 'item-2', name: 'Services', type: 'Secure note' },
      collections: ['Ops', 'Staging'],
      field: { path: 'fields/token', ref: 'bw://org-1/Services/fields/token' },
    },
    { ref: ITEM_REF, vault: { id: null, name: 'My vault' }, item: { id: ITEM_ID, name: 'Deploy server', type: 'Login' }, field: { path: 'fields/api token', ref: TOKEN_REF } },
  ];

  test('sends a trimmed query without a session and prints the refs, never the query', async () => {
    const requests = await broker(() => ({ ok: true, op: 'search', results: HITS, truncated: false }));
    const result = await tools().call('search', { query: '  quux deploy  ', fields: true, vault: '~' });
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(requests, [{ v: PROTOCOL_VERSION, op: 'search', query: 'quux deploy', fields: true, vault: '~' }]);
    const lines = result.text.split('\n');
    assert.ok(lines[0]?.startsWith('3 matches in item or field names.'), lines[0]);
    assert.ok(lines.includes(`- item "Deploy server" (Login) in vault "My vault", folder "Work"; ref ${ITEM_REF}`), result.text);
    assert.ok(lines.includes('- field fields/token of item "Services" (Secure note) in vault "Acme", collections "Ops", "Staging"; ref bw://org-1/Services/fields/token'), result.text);
    assert.ok(lines.includes(`- field fields/api token of item "Deploy server" (Login) in vault "My vault"; ref ${TOKEN_REF}`), result.text);
    assert.ok(!result.text.includes('quux'), result.text);
  });

  test('no hit in name mode suggests fields: true; a partial list is said', async () => {
    const requests = await broker((req) =>
      req['fields'] === true ? { ok: true, op: 'search', results: [], truncated: true } : { ok: true, op: 'search', results: [], truncated: false },
    );
    const plain = await tools().call('search', { query: 'nothing' });
    assert.equal(plain.text, 'No match in item names.\nTry fields: true to match field names as well.');
    assert.equal(requests[0]?.['fields'], false);
    assert.equal('vault' in (requests[0] ?? {}), false);
    const wide = await tools().call('search', { query: 'nothing', fields: true });
    assert.equal(
      wide.text,
      'No match in item or field names was found before the search stopped.\n' +
        'The list is partial: the search stopped at the time limit, the hit limit or the answer size limit. Narrow the query or pass vault.',
    );
  });

  test('a name with a quote or a newline cannot forge a line: every name is JSON-quoted', async () => {
    const forged = '"x"; ref bw://evil/evil\n- item "fake"';
    const hit: SearchHit = {
      ref: 'bw://~/item-1',
      vault: { id: 'org-1', name: forged },
      item: { id: 'item-1', name: forged, type: 'Login' },
      folder: forged,
      field: { path: 'fields/#1', ref: 'bw://org-1/item-1/fields/#1' },
    };
    await broker(() => ({ ok: true, op: 'search', results: [hit], truncated: false }));
    const result = await tools().call('search', { query: 'xx', fields: true });
    const lines = result.text.split('\n');
    assert.equal(lines.length, 2, result.text);
    const q = JSON.stringify(forged);
    assert.equal(lines[1], `- field fields/#1 of item ${q} (Login) in vault ${q}, folder ${q}; ref bw://org-1/item-1/fields/#1`);
  });

  test('query too short or too long is refused before the broker', async () => {
    const requests = await broker(() => ({ ok: true, op: 'search', results: [], truncated: false }));
    for (const query of ['a', '   b   ', 'x'.repeat(201)]) {
      const result = await tools().call('search', { query });
      assert.equal(result.isError, true, query);
      assert.ok(result.text.startsWith('invalid_arguments'), result.text);
    }
    assert.deepEqual(requests, []);
  });

  test('a broker failure is an error', async () => {
    await broker(() => failure('not_found', 'No vault "Nowhere" in this account.'));
    assert.deepEqual(await tools().call('search', { query: 'dep', vault: 'Nowhere' }), {
      isError: true,
      text: 'not_found: No vault "Nowhere" in this account.',
    });
  });

  test('no value leaks through the tool text, against a real broker on the fixture account', async () => {
    const h = harness({ socketPath: brokerSocketPath(stateDir), stateDir });
    try {
      h.backend.searchResult = { results: HITS, truncated: false };
      await h.start();
      const secrets = fixtureSecrets();
      assert.ok(secrets.length >= 3);
      const texts: string[] = [];
      for (const query of ['de', 'er', 'token', 'synthetic', 'password']) {
        for (const fields of [true, false]) {
          const result = await tools().call('search', { query, fields });
          assert.equal(result.isError, false, result.text);
          texts.push(result.text);
        }
      }
      const described = await tools().call('fields', { ref: ITEM_REF });
      assert.equal(described.isError, false, described.text);
      texts.push(described.text);
      const issued = await tools().call('issue_tickets', issueArgs());
      assert.equal(issued.isError, false, issued.text);
      texts.push(issued.text);
      const all = texts.join('\n');
      for (const secret of secrets) assert.ok(!all.includes(secret), `a value leaked: ${secret}`);
      assert.ok(all.includes(`ref ${TOKEN_REF}`), all);
    } finally {
      h.cleanup();
    }
  });
});

describe('MCP server', () => {
  async function connected(): Promise<Client> {
    const server = createMcpServer({
      stateDir,
      broker: { stateDir, spawnBroker: () => {}, startTimeoutMs: 100 },
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(clientSide);
    return client;
  }

  test('lists search, fields, issue_tickets and release; the hook-set fields are described as such', async () => {
    const client = await connected();
    const { tools: listed } = await client.listTools();
    assert.deepEqual(listed.map((t) => t.name), [...TOOL_NAMES]);
    assert.deepEqual(TOOL_NAMES, ['search', 'fields', 'issue_tickets', 'release']);
    assert.equal(listed.some((t) => t.name === 'accounts'), false, 'the accounts tool is gone');
    // search needs no session, so the hook leaves it alone and it takes no hook-set fields.
    const search = listed.find((t) => t.name === 'search');
    assert.deepEqual(Object.keys(search?.inputSchema.properties ?? {}).sort(), ['fields', 'query', 'vault']);
    assert.deepEqual([...(search?.inputSchema.required ?? [])], ['query']);
    assert.equal(search?.annotations?.readOnlyHint, true);
    // The 60 s cap reached before bw lists the items is a timeout; only a search stopped after that is partial.
    assert.match(search?.description ?? '', /before Bitwarden has listed the items[^.]*answers timeout/, search?.description);
    assert.match(search?.description ?? '', /stopped after that[^.]*partial list/, search?.description);
    for (const tool of listed.filter((t) => t.name !== 'search')) {
      const props = tool.inputSchema.properties as Record<string, { description?: string }>;
      assert.equal('account' in props, false, `${tool.name} takes no account`);
      for (const key of ['session_id', 'transcript_path', 'agent_id', 'agent_type', 'cwd']) {
        assert.equal(props[key]?.description, "Set by the plugin's hook; leave unset", `${tool.name} ${key}`);
      }
    }
    const issue = listed.find((t) => t.name === 'issue_tickets');
    assert.deepEqual([...(issue?.inputSchema.required ?? [])].sort(), ['reason', 'ref']);
    assert.equal((issue?.inputSchema.properties?.['reason'] as { maxLength?: number } | undefined)?.maxLength, 500);
    assert.ok(issue?.description?.includes('at most 500 characters'), issue?.description);
    assert.equal(
      listed.find((t) => t.name === 'release')?.description,
      "Release tickets: an unused ticket is voided, a used ticket's mask is dropped at once. A value delivered by several tickets stays masked until all of them are released. A ticket whose value is on its way to a running command ends used or voided and no longer masks that command's output, though another ticket of this session may still mask the same value. unmasked: at least one value the ticket held is no longer masked by any ticket, and copies of it written earlier to files or logs show it in plain text. mask_kept: every value the ticket held stays masked under another ticket of this session.",
    );
    await client.close();
  });

  test('sends the usage contract as server instructions', async () => {
    const client = await connected();
    assert.equal(client.getInstructions(), INSTRUCTIONS);
    for (const phrase of [
      'Bitwarden',
      'bw://<vault>/<item>/<field path>',
      '~ is the personal vault',
      'search',
      'fields',
      'issue_tickets',
      'reason',
      'at most 500 characters',
      '"$(bw-bridge redeem <ticket>)"',
      'Touch ID',
      'Bitwarden Desktop',
      'not_logged_in',
      'login command',
      'in a terminal',
      'approves that use in a window that shows the command',
      'cannot be matched by prefix allow rules',
      'one use',
      'other agents',
      'other_agent',
      'release',
      '[exit N]',
      `<masked ticket=${TICKET_PREFIX}…>`,
      'Monitor',
      'tell the user',
      'deliberate',
    ]) {
      assert.ok(INSTRUCTIONS.includes(phrase), `the instructions mention ${phrase}`);
    }
    // The [exit N] line is promised for most commands only, as the instructions spell out.
    assert.ok(INSTRUCTIONS.includes('While a masked value exists in this session, a failed shell command normally ends with a line [exit N]'));
    assert.ok(!INSTRUCTIONS.includes('fails as usual'), 'no exception to the exit trap is spelled out');
    assert.ok(INSTRUCTIONS.includes('- Do not set an EXIT trap (trap … EXIT) and do not use exec in a command that redeems a ticket.'));
    // A delivered value is written nowhere; the broker holds it in memory only to mask it.
    assert.ok(!INSTRUCTIONS.includes('stores it nowhere'), 'the broker holds a masked value in memory');
    assert.match(INSTRUCTIONS, /writes it nowhere \(no file, no log\); the broker keeps it in memory only while a mask holds it, to mask it\./);
    // A call that meets a broker on its way out answers displaced; the agent may make it again.
    assert.match(INSTRUCTIONS, /\bdisplaced\b[^\n]*the broker was exiting[^\n]*make the call again/);
    // Only Bash output is masked: the instructions keep a value inside Bash and out of every other tool.
    assert.ok(INSTRUCTIONS.includes(`- Secret values show as <masked ticket=${TICKET_PREFIX}…> in Bash output.`));
    assert.ok(
      INSTRUCTIONS.includes(
        '- Output of other tools (Read, Grep, MCP tools, Monitor and others) is not masked: use a value only inside Bash commands, do not open a file that may hold a value with another tool,',
      ),
    );
    assert.ok(
      INSTRUCTIONS.includes(
        "- When a mask gets in the way, call release with the ticket ids. A used ticket's mask is dropped at once, but a value delivered by several tickets stays masked until all of them are released. Release answers unmasked when at least one value the ticket held is no longer masked by any ticket (copies written earlier to files or logs then show it in plain text), mask_kept when every value it held stays masked under another ticket of this session.",
      ),
    );
    // A background command's output reaches Claude later through another tool, unmasked.
    assert.ok(
      INSTRUCTIONS.includes(
        '- Do not print a value in a command that runs in the background (run_in_background, or moved there by the timeout): its output is read later through another tool and is not masked.',
      ),
    );
    for (const gone of ['"$NAME"', 'call get', 'a repeat get', 'masked grant', 'unsets the variable', 'a failed shell command ends with a line [exit N]', 'tool output']) {
      assert.ok(!INSTRUCTIONS.includes(gone), `the instructions no longer mention ${gone}`);
    }
    await client.close();
  });

  test('no tool text or instruction names the copied backend', async () => {
    const client = await connected();
    const { tools: listed } = await client.listTools();
    const texts = [INSTRUCTIONS, ...listed.map((t) => `${t.description ?? ''} ${JSON.stringify(t.inputSchema)}`)];
    for (const text of texts) {
      assert.doesNotMatch(text, /1password|op-bridge|op:\/\/|\bop (read|run)\b|section|accounts\b/i, text);
    }
    const describe = (name: string): string => listed.find((t) => t.name === name)?.description ?? '';
    assert.match(describe('search'), /Bitwarden/);
    assert.match(describe('fields'), /bw:\/\//);
    assert.match(describe('issue_tickets'), /"\$\(bw-bridge redeem <ticket>\)"/);
    await client.close();
  });

  test('a call answers with text and marks errors', async () => {
    const client = await connected();
    const result = await client.callTool({ name: 'release', arguments: { tickets: [TA] } });
    assert.equal(result.isError, true);
    assert.deepEqual(result.content, [{ type: 'text', text: (await tools().call('release', { tickets: [TA] })).text }]);
    await client.close();
  });
});

describe('one round trip per tool through the MCP server and a broker socket', () => {
  async function client(): Promise<Client> {
    const server = createMcpServer({ stateDir, broker: { stateDir, spawnBroker: () => {}, startTimeoutMs: 300, retryIntervalMs: 20 } });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const c = new Client({ name: 'test', version: '0.0.0' });
    await c.connect(clientSide);
    return c;
  }

  function text(result: Awaited<ReturnType<Client['callTool']>>): string {
    const content = result.content as { type: string; text: string }[];
    assert.equal(content.length, 1);
    return content[0]?.text ?? '';
  }

  const hook = { session_id: SESSION_ID, agent_id: 'main', transcript_path: '/nonexistent/transcript.jsonl', cwd: '/work' };

  test('search', async () => {
    const hit: SearchHit = { ref: ITEM_REF, vault: { id: null, name: 'My vault' }, item: { id: ITEM_ID, name: 'Deploy server', type: 'Login' } };
    const requests = await broker(() => ({ ok: true, op: 'search', results: [hit], truncated: false }));
    const c = await client();
    const result = await c.callTool({ name: 'search', arguments: { query: 'deploy' } });
    assert.equal(result.isError, undefined);
    assert.deepEqual(requests, [{ v: PROTOCOL_VERSION, op: 'search', query: 'deploy', fields: false }]);
    assert.equal(text(result), `1 match in item names. Values are not shown; pass an item ref to fields, or a field ref to issue_tickets.\n- item "Deploy server" (Login) in vault "My vault"; ref ${ITEM_REF}`);
    await c.close();
  });

  test('fields', async () => {
    const requests = await broker(() => ({
      ok: true,
      op: 'fields',
      ref: ITEM_REF,
      vault: { id: null, name: 'My vault' },
      item: { id: ITEM_ID, name: 'Deploy server', type: 'Login' },
      collections: [],
      reprompt: false,
      fields: [{ path: 'login/password', ref: `${ITEM_REF}/login/password`, label: 'Password', type: 'Password', cls: 'secret' }],
    }));
    const c = await client();
    const result = await c.callTool({ name: 'fields', arguments: { ref: ITEM_REF, ...hook } });
    assert.equal(result.isError, undefined);
    assert.deepEqual(requests, [{ v: PROTOCOL_VERSION, op: 'fields', ref: ITEM_REF }]);
    assert.equal(
      text(result),
      `Item "Deploy server" (Login) in vault "My vault"; ref ${ITEM_REF}. Values are not shown; pass a field ref below to issue_tickets.\n` +
        `- login/password "Password": Password, secret, masked in Bash output; ref ${ITEM_REF}/login/password`,
    );
    await c.close();
  });

  test('issue_tickets', async () => {
    const requests = await broker(() => ({ ...ISSUED, tickets: [TA] }));
    const c = await client();
    const result = await c.callTool({ name: 'issue_tickets', arguments: { ref: TOKEN_REF, reason: 'deploy the staging site', ...hook } });
    assert.equal(result.isError, undefined);
    assert.deepEqual(requests, [
      { v: PROTOCOL_VERSION, op: 'issue_tickets', ref: TOKEN_REF, reason: 'deploy the staging site', count: 1, session: { id: SESSION_ID }, agent: { id: 'main' } },
    ]);
    assert.equal(
      text(result),
      [
        `Issued 1 ticket for fields/api token (a secret, masked in Bash output as <masked ticket=…>) of item "Deploy server" (Login) in vault "My vault", ref ${TOKEN_REF}, valid until 2026-10-29T12:10:00.000Z, one use each:`,
        `- ${TA}`,
        `Redeem one inside the command that needs the value, for example TOKEN="$(bw-bridge redeem ${TA})" && … The user approves each redeem in a window that shows the command. Masking follows the value fetched at approve.`,
      ].join('\n'),
    );
    await c.close();
  });

  test('release', async () => {
    const requests = await broker(() => ({ ok: true, op: 'release', results: [{ ticket: TA, result: 'voided' }] }));
    const c = await client();
    const result = await c.callTool({ name: 'release', arguments: { tickets: [TA], ...hook } });
    assert.equal(result.isError, undefined);
    assert.deepEqual(requests, [{ v: PROTOCOL_VERSION, op: 'release', session: SESSION_ID, tickets: [TA] }]);
    assert.equal(text(result), `- ${TA}: voided; it can no longer be redeemed.`);
    await c.close();
  });

  test('the accounts tool is gone', async () => {
    const requests = await broker(() => ({ ok: true, op: 'status', account: null, exitsAt: '2026-10-28T13:00:00.000Z' }));
    const c = await client();
    await assert.rejects(c.callTool({ name: 'accounts', arguments: {} }), /Unknown tool/);
    assert.deepEqual(requests, [], 'nothing reached the broker');
    await c.close();
  });
});

describe('release arguments', () => {
  test('takes 1 to 50 ticket ids of this bridge and refuses more, or another form, without asking the broker', async () => {
    const requests = await broker((req) => ({ ok: true, op: 'release', results: (req['tickets'] as string[]).map((t) => ({ ticket: t, result: 'unknown' })) }));
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    const fifty = Array.from({ length: 50 }, (_, i) => `${TICKET_PREFIX}zz${alphabet[i >> 5]}${alphabet[i & 31]}${'q'.repeat(12)}`);
    assert.equal(new Set(fifty).size, 50);
    const ok = await tools().call('release', { tickets: fifty, session_id: SESSION_ID });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(requests.length, 1);
    const tooMany = await tools().call('release', { tickets: [...fifty, TA], session_id: SESSION_ID });
    assert.equal(tooMany.isError, true);
    assert.match(tooMany.text, /^invalid_arguments: tickets/);
    for (const bad of ['tkt_aaaaaaaaaaaaaaaa', `${TICKET_PREFIX}short`, 'not a ticket']) {
      const result = await tools().call('release', { tickets: [bad], session_id: SESSION_ID });
      assert.equal(result.isError, true, bad);
      assert.match(result.text, /^invalid_arguments: tickets/, bad);
    }
    assert.equal(requests.length, 1, 'no refused list reached the broker');
  });

  test('the release schema lists the limits', async () => {
    const server = createMcpServer({ stateDir, broker: { stateDir, spawnBroker: () => {}, startTimeoutMs: 100 } });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const c = new Client({ name: 'test', version: '0.0.0' });
    await c.connect(clientSide);
    const { tools: listed } = await c.listTools();
    const tickets = listed.find((t) => t.name === 'release')?.inputSchema.properties?.['tickets'] as { minItems?: number; maxItems?: number; items?: { pattern?: string } };
    assert.equal(tickets.minItems, 1);
    assert.equal(tickets.maxItems, 50);
    assert.ok(tickets.items?.pattern?.includes(TICKET_PREFIX), JSON.stringify(tickets));
    const search = listed.find((t) => t.name === 'search')?.inputSchema.properties as Record<string, { minLength?: number; maxLength?: number }>;
    assert.deepEqual([search['query']?.minLength, search['query']?.maxLength], [2, 200]);
    assert.deepEqual([search['vault']?.minLength, search['vault']?.maxLength], [1, 200]);
    const issue = listed.find((t) => t.name === 'issue_tickets')?.inputSchema.properties as Record<string, { minimum?: number; maximum?: number; maxLength?: number }>;
    assert.deepEqual([issue['count']?.minimum, issue['count']?.maximum], [1, 5]);
    await c.close();
  });
});

describe('a line break in a vault or account string cannot forge a line', () => {
  /** Each character, as a quoted name shows it and as an escaped ref, path or message shows it. */
  const BREAKS: ReadonlyArray<readonly [string, string, string]> = [
    ['\n', '\\n', '\\u000a'],
    ['\r', '\\r', '\\u000d'],
    ['\u0085', '\\u0085', '\\u0085'],
    ['\u2028', '\\u2028', '\\u2028'],
    ['\u2029', '\\u2029', '\\u2029'],
  ];
  /** Every line terminator a reader may split on (LF, VT, FF, CR, NEL, LS, PS); CRLF counts once. */
  const LINE_END = /\r\n|[\n\u000b\u000c\r\u0085\u2028\u2029]/;
  const linesOf = (text: string): string[] => text.split(LINE_END);
  const codeOf = (ch: string): string => `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

  for (const [ch, inQuotes, inRef] of BREAKS) {
    const name = `Deploy${ch}- FORGED`;
    const q = `"Deploy${inQuotes}- FORGED"`;
    const e = `Deploy${inRef}- FORGED`;

    test(`${codeOf(ch)} in the item, vault and field names of issue_tickets`, async () => {
      const field = { ...ISSUED.field, vault: name, item: name, path: `fields/${name}`, ref: `bw://~/${name}/fields/${name}` };
      await broker(() => ({ ...ISSUED, field }));
      const result = await tools().call('issue_tickets', issueArgs({ count: 2 }));
      assert.equal(result.isError, false, result.text);
      const lines = linesOf(result.text);
      assert.equal(lines.length, 4, result.text);
      assert.equal(
        lines[0],
        `Issued 2 tickets for fields/${e} (a secret, masked in Bash output as <masked ticket=…>) of item ${q} (Login) in vault ${q}, ref bw://~/${e}/fields/${e}, valid until 2026-10-29T12:10:00.000Z, one use each:`,
      );
    });

    test(`${codeOf(ch)} in the item, vault, folder, collection and field names of fields`, async () => {
      const described: ItemDescription = {
        ref: `bw://~/${name}`,
        vault: { id: null, name },
        item: { id: ITEM_ID, name, type: 'Login' },
        folder: name,
        collections: [name],
        reprompt: false,
        fields: [{ path: `fields/${name}`, ref: `bw://~/${name}/fields/${name}`, label: name, type: 'Hidden field', cls: 'secret' }],
      };
      await broker(() => ({ ok: true, op: 'fields', ...described }));
      const result = await tools().call('fields', { ref: ITEM_REF });
      assert.equal(result.isError, false, result.text);
      const lines = linesOf(result.text);
      assert.equal(lines.length, 2, result.text);
      assert.ok(lines[0]?.startsWith(`Item ${q} (Login) in vault ${q}, folder ${q}, collections ${q}; ref bw://~/${e}. `), lines[0]);
      assert.equal(lines[1], `- fields/${e} ${q}: Hidden field, secret, masked in Bash output; ref bw://~/${e}/fields/${e}`);
    });

    test(`${codeOf(ch)} in the item, vault, folder, collection and field names of search`, async () => {
      const hit: SearchHit = {
        ref: `bw://~/${name}`,
        vault: { id: null, name },
        item: { id: ITEM_ID, name, type: 'Login' },
        folder: name,
        collections: [name],
        field: { path: `fields/${name}`, ref: `bw://~/${name}/fields/${name}` },
      };
      await broker(() => ({ ok: true, op: 'search', results: [hit, { ...hit, field: undefined }], truncated: false }));
      const result = await tools().call('search', { query: 'xx', fields: true });
      assert.equal(result.isError, false, result.text);
      const lines = linesOf(result.text);
      assert.equal(lines.length, 3, result.text);
      const where = `item ${q} (Login) in vault ${q}, folder ${q}, collections ${q}`;
      assert.equal(lines[1], `- field fields/${e} of ${where}; ref bw://~/${e}/fields/${e}`);
      assert.equal(lines[2], `- ${where}; ref bw://~/${e}`);
    });

    test(`${codeOf(ch)} in a name the broker's error message holds`, async () => {
      await broker(() => failure('not_found', `No item ${JSON.stringify(name)} in organization "${name}".`));
      const result = await tools().call('fields', { ref: 'bw://~/Item' });
      assert.deepEqual(result, { isError: true, text: `not_found: No item ${q} in organization "${e}".` });
    });
  }

  test('format characters such as a joiner or a bidi mark are left as they are', async () => {
    const name = 'Team\u200dOps\u200f';
    await broker(() => ({ ...ISSUED, field: { ...ISSUED.field, vault: name, item: name } }));
    const result = await tools().call('issue_tickets', issueArgs());
    assert.ok(result.text.includes(`of item "${name}" (Login) in vault "${name}",`), result.text);
  });
});

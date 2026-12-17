import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { withheldNote, type Shortfall } from '../../src/coexist/chain.ts';
import { markTicket } from '../../src/coexist/markers.ts';
import { markerDir, markerPath } from '../../src/coexist/paths.ts';
import { socketAsk, type AskMask, type MaskAnswer } from '../../src/coexist/peer.ts';
import { writeEntry, type BridgeEntry } from '../../src/coexist/registry.ts';
import { hookLogPath } from '../../src/hooks/log.ts';
import { postToolUse } from '../../src/hooks/post-tool-use.ts';
import { BrokerError, type BrokerErrorCode } from '../../src/mcp/broker-client.ts';
import { BRIDGE_NAME, TICKET_PREFIX } from '../../src/paths.ts';
import { encodeAck, MAX_OUTPUT_BYTES, parseResponse } from '../../src/protocol.ts';
import { TOKEN_REF } from '../broker/fixtures.ts';
import { harness, issue, redeemOpen, running, scriptedDialog, waitFor, type Harness } from '../broker/harness.ts';
import { context, sandbox, SECRET, selfEntry, SESSION_ID } from './helpers.ts';

const TICKET = `${TICKET_PREFIX}aaaaaaaaaaaaaaaa`;
const HELD = `${TICKET_PREFIX}bbbbbbbbbbbbbbbb`;
/** The other bridge: 1password-bridge, which sorts before this bridge's name. */
const PEER_TICKET = 'tkt_cccccccccccccccc';
const RESPONSE = { stdout: `token ${SECRET}`, stderr: '', interrupted: false };
const PEER: BridgeEntry = { bridge: '1password-bridge', socket: '/run/peer/broker-v4.sock', v: 4, ticket_prefix: 'tkt_' };

function input(tool = 'Bash'): Record<string, unknown> {
  return { hook_event_name: 'PostToolUse', session_id: SESSION_ID, tool_name: tool, tool_use_id: 'toolu_1', tool_response: RESPONSE };
}

interface Asked {
  peer: BridgeEntry;
  session: string;
  tickets: readonly string[];
  output: unknown;
}

function broker(answer: (peer: BridgeEntry, output: unknown) => MaskAnswer | Promise<MaskAnswer>): { ask: AskMask; requests: Asked[] } {
  const requests: Asked[] = [];
  return {
    requests,
    ask: async (peer, session, tickets, output) => {
      requests.push({ peer, session, tickets, output });
      return answer(peer, output);
    },
  };
}

/** The PostToolUse output that withholds RESPONSE behind `note`. */
function withholding(note: string) {
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { stdout: note, stderr: note, interrupted: false } } };
}

function note(reason: Shortfall['reason'], tickets: readonly string[] = []): string {
  return withheldNote([{ bridge: BRIDGE_NAME, reason, tickets }]);
}

const BROKER_ERRORS: readonly BrokerErrorCode[] = ['unavailable', 'untrusted', 'closed', 'timeout', 'protocol'];

describe('PostToolUse masking', () => {
  test('without a marker the broker is not asked and nothing is returned', async () => {
    const box = sandbox();
    try {
      const b = broker(() => ({ known: true, changed: false, output: null, missing: [] }));
      assert.equal(await postToolUse(context(box.stateDir, input()), b.ask), undefined);
      mkdirSync(markerDir(box.sharedDir, SESSION_ID), { recursive: true });
      assert.equal(await postToolUse(context(box.stateDir, input()), b.ask), undefined, 'an empty masked directory');
      assert.equal(b.requests.length, 0);
    } finally {
      box.cleanup();
    }
  });

  test("with this bridge's marker its broker's masked output replaces the output", async () => {
    const box = sandbox();
    try {
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      const masked = { ...RESPONSE, stdout: `token <masked ticket=${TICKET}>` };
      const b = broker(() => ({ known: true, changed: true, output: masked, missing: [] }));
      const out = await postToolUse(context(box.stateDir, input()), b.ask);
      assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: masked } });
      assert.deepEqual(b.requests, [{ peer: selfEntry(box.stateDir), session: SESSION_ID, tickets: [TICKET], output: RESPONSE }]);
    } finally {
      box.cleanup();
    }
  });

  test('an unchanged output returns nothing, never the original output', async () => {
    const box = sandbox();
    try {
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      const b = broker(() => ({ known: true, changed: false, output: RESPONSE, missing: [] }));
      assert.equal(await postToolUse(context(box.stateDir, input()), b.ask), undefined);
      assert.equal(b.requests.length, 1);
    } finally {
      box.cleanup();
    }
  });

  test("another bridge's marker with its entry: both brokers mask in turn and the chained output comes back", async () => {
    const box = sandbox();
    try {
      writeEntry(box.sharedDir, SESSION_ID, PEER);
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      markTicket(box.sharedDir, SESSION_ID, PEER.bridge, PEER_TICKET);
      const b = broker((peer, output) => {
        const o = output as typeof RESPONSE;
        const label = peer.bridge === BRIDGE_NAME ? `<masked ticket=${TICKET}>` : `<masked ticket=${PEER_TICKET}>`;
        return { known: true, changed: true, output: { ...o, stdout: `${o.stdout} ${label}` }, missing: [] };
      });
      const out = await postToolUse(context(box.stateDir, input()), b.ask);
      // Bridge-name order: 1password-bridge masks first.
      const stdout = `token ${SECRET} <masked ticket=${PEER_TICKET}> <masked ticket=${TICKET}>`;
      assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { ...RESPONSE, stdout } } });
      assert.deepEqual(
        b.requests.map((r) => [r.peer, r.tickets]),
        [
          [PEER, [PEER_TICKET]],
          [selfEntry(box.stateDir), [TICKET]],
        ],
      );
    } finally {
      box.cleanup();
    }
  });

  test('only a peer marker: this bridge asks the peer and returns its masked output', async () => {
    const box = sandbox();
    try {
      writeEntry(box.sharedDir, SESSION_ID, PEER);
      markTicket(box.sharedDir, SESSION_ID, PEER.bridge, PEER_TICKET);
      const masked = { ...RESPONSE, stdout: `token <masked ticket=${PEER_TICKET}>` };
      const b = broker(() => ({ known: true, changed: true, output: masked, missing: [] }));
      const out = await postToolUse(context(box.stateDir, input()), b.ask);
      assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: masked } });
      assert.deepEqual(
        b.requests.map((r) => r.peer),
        [PEER],
      );
    } finally {
      box.cleanup();
    }
  });

  test('withheld when the broker lacks a mask: the note names only the tickets it lacks', async () => {
    const box = sandbox();
    try {
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, HELD);
      const unknown = broker(() => ({ known: false, changed: false, output: null, missing: [TICKET] }));
      assert.deepEqual(await postToolUse(context(box.stateDir, input()), unknown.ask), withholding(note('missing', [TICKET])), 'releasing HELD would lift a live mask');
      assert.deepEqual(unknown.requests, [{ peer: selfEntry(box.stateDir), session: SESSION_ID, tickets: [TICKET, HELD], output: RESPONSE }]);
    } finally {
      box.cleanup();
    }
  });

  test('withheld when the broker cannot be reached: the note names every ticket of the marker', async () => {
    const box = sandbox();
    try {
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, HELD);
      const down = broker(() => {
        throw new BrokerError('unavailable', 'The bitwarden-bridge broker is not running.');
      });
      assert.deepEqual(await postToolUse(context(box.stateDir, input()), down.ask), withholding(note('failed', [TICKET, HELD])));
    } finally {
      box.cleanup();
    }
  });

  test('a response nested too deep to walk is withheld in the fixed Bash output shape, not as a bare note', async () => {
    const box = sandbox();
    try {
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      let deep: unknown = `token ${SECRET}`;
      for (let i = 0; i < 200_000; i++) deep = { inner: deep };
      const down = broker(() => {
        throw new BrokerError('unavailable', 'The bitwarden-bridge broker is not running.');
      });
      const text = note('failed', [TICKET]);
      const out = await postToolUse(context(box.stateDir, { ...input(), tool_response: { stdout: deep, stderr: '', interrupted: false } }), down.ask);
      assert.deepEqual(out, {
        hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { stdout: text, stderr: text, interrupted: false, isImage: false } },
      });
      const steps = readFileSync(hookLogPath(box.stateDir), 'utf8')
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as Record<string, unknown>)['step']);
      assert.deepEqual(steps, ['mask', 'withhold']);
    } finally {
      box.cleanup();
    }
  });

  test('every broker error and a failure answer withhold, naming every ticket of the marker, and log the code only', async () => {
    const box = sandbox();
    try {
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, HELD);
      const expected = withholding(note('failed', [TICKET, HELD]));
      for (const code of BROKER_ERRORS) {
        const failing = broker(() => {
          throw new BrokerError(code, `broker ${code} near ${SECRET}`);
        });
        assert.deepEqual(await postToolUse(context(box.stateDir, input()), failing.ask), expected, code);
      }
      // What socketAsk throws for a failure answer: its code, never its message.
      const displaced = broker(() => {
        throw Object.assign(new Error(`mask failed near ${SECRET}`), { code: 'displaced' });
      });
      assert.deepEqual(await postToolUse(context(box.stateDir, input()), displaced.ask), expected, 'displaced');
      const log = readFileSync(hookLogPath(box.stateDir), 'utf8');
      assert.ok(!log.includes(SECRET));
      const lines = log.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
      assert.equal(lines.length, BROKER_ERRORS.length + 1);
      for (const line of lines) {
        assert.deepEqual(Object.keys(line).sort(), ['at', 'code', 'event', 'step']);
        assert.deepEqual([line['event'], line['step']], ['PostToolUse', 'mask']);
      }
      assert.deepEqual(
        lines.map((line) => line['code']),
        [...BROKER_ERRORS.map((code) => code.toUpperCase()), 'DISPLACED'],
      );
    } finally {
      box.cleanup();
    }
  });

  test("a peer's failure is logged at step mask-peer", async () => {
    const box = sandbox();
    try {
      writeEntry(box.sharedDir, SESSION_ID, PEER);
      markTicket(box.sharedDir, SESSION_ID, PEER.bridge, PEER_TICKET);
      const down = broker(() => {
        throw new BrokerError('unavailable', 'not running');
      });
      const out = await postToolUse(context(box.stateDir, input()), down.ask);
      assert.deepEqual(out, withholding(withheldNote([{ bridge: PEER.bridge, reason: 'failed', tickets: [PEER_TICKET] }])));
      const steps = readFileSync(hookLogPath(box.stateDir), 'utf8')
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as Record<string, unknown>)['step']);
      assert.deepEqual(steps, ['mask-peer']);
    } finally {
      box.cleanup();
    }
  });

  test('an empty marker withholds until the next masked value is marked; one holding a line that is no ticket id stays withheld', async () => {
    const box = sandbox();
    try {
      const marker = markerPath(box.sharedDir, SESSION_ID, BRIDGE_NAME);
      const masked = { ...RESPONSE, stdout: `token <masked ticket=${TICKET}>` };
      const b = broker(() => ({ known: true, changed: true, output: masked, missing: [] }));
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, HELD);
      writeFileSync(marker, '');
      const unreadable = withholding(note('unreadable'));
      assert.deepEqual(await postToolUse(context(box.stateDir, input()), b.ask), unreadable, 'empty');
      // What the broker does when a redeem delivers a masked value.
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      const out = await postToolUse(context(box.stateDir, input()), b.ask);
      assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: masked } }, 'rewritten');
      assert.deepEqual(b.requests, [{ peer: selfEntry(box.stateDir), session: SESSION_ID, tickets: [TICKET], output: RESPONSE }]);
      writeFileSync(marker, 'garbage\n');
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, HELD);
      assert.deepEqual(await postToolUse(context(box.stateDir, input()), b.ask), unreadable, 'garbage');
      assert.equal(b.requests.length, 1);
    } finally {
      box.cleanup();
    }
  });

  test('a marker that exists but cannot be read or holds no ticket id withholds, without asking the broker', async () => {
    const box = sandbox();
    try {
      const marker = markerPath(box.sharedDir, SESSION_ID, BRIDGE_NAME);
      const b = broker(() => ({ known: true, changed: false, output: null, missing: [] }));
      // release cannot clear such a marker, so the note does not advise it.
      const expected = withholding(note('unreadable'));
      // A directory where the marker file should be: reading it fails (EISDIR), whoever runs the test.
      mkdirSync(marker, { recursive: true });
      assert.deepEqual(await postToolUse(context(box.stateDir, input()), b.ask), expected, 'unreadable');
      rmSync(marker, { recursive: true });
      for (const text of ['\n', 'not a ticket\n', `${TICKET}\ngarbage\n`, `${PEER_TICKET}\n`]) {
        writeFileSync(marker, text);
        assert.deepEqual(await postToolUse(context(box.stateDir, input()), b.ask), expected, JSON.stringify(text));
      }
      assert.equal(b.requests.length, 0);
    } finally {
      box.cleanup();
    }
  });

  test('a tool other than Bash is ignored: no broker request and no output, even when Bash output would be withheld', async () => {
    const box = sandbox();
    try {
      markTicket(box.sharedDir, SESSION_ID, BRIDGE_NAME, TICKET);
      const b = broker(() => ({ known: false, changed: false, output: null, missing: [TICKET] }));
      const tools: unknown[] = ['Read', 'Grep', 'Monitor', 'ToolSearch', 'mcp__example__lookup', 'bash', undefined];
      for (const tool of tools) {
        assert.equal(await postToolUse(context(box.stateDir, { ...input(), tool_name: tool }), b.ask), undefined, String(tool));
      }
      writeFileSync(markerPath(box.sharedDir, SESSION_ID, BRIDGE_NAME), 'garbage\n');
      for (const tool of tools) {
        assert.equal(await postToolUse(context(box.stateDir, { ...input(), tool_name: tool }), b.ask), undefined, `${String(tool)}, unreadable marker`);
      }
      assert.equal(b.requests.length, 0);
    } finally {
      box.cleanup();
    }
  });
});

describe('PostToolUse masking with the broker', () => {
  // A delivered value made of digits, masked by a real broker through its socket.
  const DIGITS = '31415926535';
  let h: Harness | undefined;

  afterEach(() => h?.cleanup());

  /** A real broker holding one ticket's mask on DIGITS; the hook asks it through the socket. */
  async function brokerMasking(): Promise<{ h: Harness; ticket: string }> {
    const w = scriptedDialog();
    h = harness({ dialog: w.dialog, attributionWaitMs: 200, recheckMs: 20 });
    await h.start();
    const path = h.options.socketPath;
    const token = h.backend.fields.get(TOKEN_REF);
    assert.ok(token !== undefined);
    token.value = DIGITS;
    const [ticket = ''] = await issue(path);
    running(h.stateDir, 'make deploy');
    const { socket, lines } = await redeemOpen(path, ticket);
    await waitFor('the window', () => w.shown.length === 1);
    w.shown[0]?.answer('approve');
    assert.deepEqual(parseResponse((await lines.next()) ?? '', 'redeem'), { ok: true, op: 'redeem', value: DIGITS });
    socket.write(encodeAck('received'));
    socket.end(encodeAck('delivered'));
    await once(socket, 'close');
    return { h, ticket };
  }

  function postInput(tool: string, response: unknown): Record<string, unknown> {
    return { hook_event_name: 'PostToolUse', session_id: SESSION_ID, tool_name: tool, tool_use_id: 'toolu_1', tool_response: response };
  }

  /** A hook context on the harness: its state and shared directories, and its socket as this bridge's entry. */
  function brokerContext(b: Harness, input: Record<string, unknown>) {
    const ctx = context(b.stateDir, input);
    return { ...ctx, sharedDir: b.sharedDir, self: { ...ctx.self, socket: b.options.socketPath } };
  }

  test('a Bash response gets the value masked in its strings; its booleans stay', async () => {
    const { h: b, ticket } = await brokerMasking();
    const response = { stdout: `id ${DIGITS}\n`, stderr: `warn ${DIGITS}`, interrupted: false, isImage: false };
    const out = await postToolUse(brokerContext(b, postInput('Bash', response)), socketAsk(MAX_OUTPUT_BYTES));
    const label = `<masked ticket=${ticket}>`;
    assert.deepEqual(out, {
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        updatedToolOutput: { stdout: `id ${label}\n`, stderr: `warn ${label}`, interrupted: false, isImage: false },
      },
    });
  });

  test('Read and MCP outputs holding the value are left alone', async () => {
    const { h: b } = await brokerMasking();
    const ask = socketAsk(MAX_OUTPUT_BYTES);
    const read = { type: 'text', file: { filePath: '/work/site/notes.txt', content: `id ${DIGITS}`, numLines: 1, startLine: 1, totalLines: 1 } };
    assert.equal(await postToolUse(brokerContext(b, postInput('Read', read)), ask), undefined);
    const mcp = { content: [{ type: 'text', text: `id ${DIGITS}` }], isError: false };
    assert.equal(await postToolUse(brokerContext(b, postInput('mcp__example__lookup', mcp)), ask), undefined);
  });
});

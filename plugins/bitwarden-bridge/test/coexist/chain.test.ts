import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CHAIN_BUDGET_MS, maskChain, withheldNote, withheldOutput, type ChainOptions, type Shortfall } from '../../src/coexist/chain.ts';
import { markTicket } from '../../src/coexist/markers.ts';
import { markerDir, markerPath } from '../../src/coexist/paths.ts';
import type { AskMask, MaskAnswer } from '../../src/coexist/peer.ts';
import { writeEntry, type BridgeEntry } from '../../src/coexist/registry.ts';
import { BRIDGE_NAME, TICKET_PREFIX } from '../../src/paths.ts';
import { PROTOCOL_VERSION } from '../../src/version.ts';

const SESSION = 'session-0000-test';
const OP: BridgeEntry = { bridge: '1password-bridge', socket: '/run/op/broker-v4.sock', v: 4, ticket_prefix: 'tkt_' };
const BW: BridgeEntry = { bridge: 'bitwarden-bridge', socket: '/run/bw/broker-v1.sock', v: 1, ticket_prefix: 'bwt_' };
const OP_TICKET = 'tkt_aaaaaaaaaaaaaaaa';
const OP_OTHER = 'tkt_bbbbbbbbbbbbbbbb';
const BW_TICKET = 'bwt_cccccccccccccccc';
const RESPONSE = { stdout: 'op-value bw-value', stderr: '', interrupted: false, isImage: false };

const roots: string[] = [];
function shared(): string {
  const root = mkdtempSync(join(tmpdir(), 'coexist-chain-'));
  roots.push(root);
  return join(root, 'shared');
}
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface Call {
  bridge: string;
  socket: string;
  v: number;
  session: string;
  tickets: readonly string[];
  output: unknown;
  timeoutMs: number;
}

/** An ask that records every call and answers through `answer`. */
function asker(answer: (peer: BridgeEntry, output: unknown) => MaskAnswer | Promise<MaskAnswer>): { ask: AskMask; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    ask: async (peer, session, tickets, output, timeoutMs) => {
      calls.push({ bridge: peer.bridge, socket: peer.socket, v: peer.v, session, tickets, output, timeoutMs });
      return answer(peer, output);
    },
  };
}

/** Each bridge replaces its own word in stdout, as a broker masking its value would. */
function masking(peer: BridgeEntry, output: unknown): MaskAnswer {
  const o = output as typeof RESPONSE;
  const word = peer.bridge === OP.bridge ? 'op-value' : 'bw-value';
  const label = `<masked ticket=${peer.ticket_prefix}x>`;
  return { known: true, changed: o.stdout.includes(word), output: { ...o, stdout: o.stdout.replace(word, label) }, missing: [] };
}

function options(dir: string, ask: AskMask, over: Partial<ChainOptions> = {}): ChainOptions {
  return { shared: dir, session: SESSION, self: OP, output: RESPONSE, ask, deadline: 1_000_000, now: () => 0, ...over };
}

describe('maskChain', () => {
  test('the self entry and the peer fixture differ in name, prefix and protocol version', () => {
    assert.notEqual(OP.bridge, BW.bridge);
    assert.notEqual(OP.ticket_prefix, BW.ticket_prefix);
    assert.notEqual(OP.v, BW.v);
    // The bitwarden-bridge fixture carries this plugin's own values.
    assert.deepEqual([BW.bridge, BW.ticket_prefix, BW.v], [BRIDGE_NAME, TICKET_PREFIX, PROTOCOL_VERSION]);
  });

  test('no marker: none, nobody asked', async () => {
    const dir = shared();
    const a = asker(masking);
    assert.deepEqual(await maskChain(options(dir, a.ask)), { kind: 'none' });
    mkdirSync(markerDir(dir, SESSION), { recursive: true });
    assert.deepEqual(await maskChain(options(dir, a.ask)), { kind: 'none' }, 'empty masked directory');
    assert.equal(a.calls.length, 0);
  });

  test('own marker only: asked once with the self entry; changed is masked, unchanged is none', async () => {
    const dir = shared();
    markTicket(dir, SESSION, OP.bridge, OP_TICKET);
    markTicket(dir, SESSION, OP.bridge, OP_OTHER);
    const a = asker(masking);
    const result = await maskChain(options(dir, a.ask));
    assert.deepEqual(result, { kind: 'masked', output: { ...RESPONSE, stdout: '<masked ticket=tkt_x> bw-value' } });
    assert.deepEqual(a.calls, [
      { bridge: OP.bridge, socket: OP.socket, v: OP.v, session: SESSION, tickets: [OP_TICKET, OP_OTHER], output: RESPONSE, timeoutMs: 1_000_000 },
    ]);
    const unchanged = asker(() => ({ known: true, changed: false, output: null, missing: [] }));
    assert.deepEqual(await maskChain(options(dir, unchanged.ask)), { kind: 'none' });
  });

  test('two registered bridges: asked in name order, each on the output before; the same result whichever is self', async () => {
    const dir = shared();
    writeEntry(dir, SESSION, OP);
    writeEntry(dir, SESSION, BW);
    markTicket(dir, SESSION, BW.bridge, BW_TICKET);
    markTicket(dir, SESSION, OP.bridge, OP_TICKET);
    const results: unknown[] = [];
    for (const self of [OP, BW]) {
      const a = asker(masking);
      results.push(await maskChain(options(dir, a.ask, { self })));
      assert.deepEqual(
        a.calls.map((c) => [c.bridge, c.socket, c.v, c.tickets]),
        [
          [OP.bridge, OP.socket, OP.v, [OP_TICKET]],
          [BW.bridge, BW.socket, BW.v, [BW_TICKET]],
        ],
      );
      assert.deepEqual(a.calls[0]?.output, RESPONSE);
      assert.deepEqual(a.calls[1]?.output, { ...RESPONSE, stdout: '<masked ticket=tkt_x> bw-value' });
    }
    const expected = { kind: 'masked', output: { ...RESPONSE, stdout: '<masked ticket=tkt_x> <masked ticket=bwt_x>' } };
    assert.deepEqual(results, [expected, expected]);
  });

  test('a peer marker without a registry entry is unregistered; the others are still masked', async () => {
    const dir = shared();
    markTicket(dir, SESSION, OP.bridge, OP_TICKET);
    markTicket(dir, SESSION, BW.bridge, BW_TICKET);
    const a = asker(masking);
    assert.deepEqual(await maskChain(options(dir, a.ask)), { kind: 'withheld', shortfalls: [{ bridge: BW.bridge, reason: 'unregistered', tickets: [] }] });
    assert.deepEqual(
      a.calls.map((c) => c.bridge),
      [OP.bridge],
    );
  });

  test('a marker that is empty or holds an id of another prefix is unreadable, not asked', async () => {
    const dir = shared();
    writeEntry(dir, SESSION, BW);
    const a = asker(masking);
    for (const text of ['', '\n', `${OP_TICKET}\n`, `${BW_TICKET}\ngarbage\n`]) {
      mkdirSync(markerDir(dir, SESSION), { recursive: true });
      writeFileSync(markerPath(dir, SESSION, BW.bridge), text);
      assert.deepEqual(
        await maskChain(options(dir, a.ask)),
        { kind: 'withheld', shortfalls: [{ bridge: BW.bridge, reason: 'unreadable', tickets: [] }] },
        JSON.stringify(text),
      );
    }
    assert.equal(a.calls.length, 0);
  });

  test('known false is a missing shortfall naming the missing ids', async () => {
    const dir = shared();
    markTicket(dir, SESSION, OP.bridge, OP_TICKET);
    markTicket(dir, SESSION, OP.bridge, OP_OTHER);
    const a = asker(() => ({ known: false, changed: false, output: null, missing: [OP_OTHER] }));
    assert.deepEqual(await maskChain(options(dir, a.ask)), { kind: 'withheld', shortfalls: [{ bridge: OP.bridge, reason: 'missing', tickets: [OP_OTHER] }] });
  });

  test('an ask that throws is a failed shortfall naming every marker id, and onError gets the bridge name', async () => {
    const dir = shared();
    writeEntry(dir, SESSION, BW);
    markTicket(dir, SESSION, OP.bridge, OP_TICKET);
    markTicket(dir, SESSION, BW.bridge, BW_TICKET);
    const errors: [string, unknown][] = [];
    const boom = new Error('down');
    const a = asker((peer, output) => {
      if (peer.bridge === BW.bridge) throw boom;
      return masking(peer, output);
    });
    const result = await maskChain(options(dir, a.ask, { onError: (bridge, err) => errors.push([bridge, err]) }));
    assert.deepEqual(result, { kind: 'withheld', shortfalls: [{ bridge: BW.bridge, reason: 'failed', tickets: [BW_TICKET] }] });
    assert.deepEqual(errors, [[BW.bridge, boom]]);
  });

  test('a marker listed but gone before it is read is skipped', async () => {
    const dir = shared();
    writeEntry(dir, SESSION, BW);
    markTicket(dir, SESSION, OP.bridge, OP_TICKET);
    markTicket(dir, SESSION, BW.bridge, BW_TICKET);
    const a = asker((peer, output) => {
      // While the first bridge is asked, the second one's last ticket is released.
      rmSync(markerPath(dir, SESSION, BW.bridge));
      return masking(peer, output);
    });
    assert.deepEqual(await maskChain(options(dir, a.ask)), { kind: 'masked', output: { ...RESPONSE, stdout: '<masked ticket=tkt_x> bw-value' } });
    assert.equal(a.calls.length, 1);
  });

  test('a marker directory that cannot be listed withholds for every bridge', async () => {
    const dir = shared();
    const masked = markerDir(dir, SESSION);
    mkdirSync(dirname(masked), { recursive: true });
    writeFileSync(masked, '');
    const errors: string[] = [];
    const a = asker(masking);
    assert.deepEqual(await maskChain(options(dir, a.ask, { onError: (bridge) => errors.push(bridge) })), {
      kind: 'withheld',
      shortfalls: [{ bridge: '*', reason: 'unreadable', tickets: [] }],
    });
    assert.deepEqual(errors, ['*']);
    assert.equal(a.calls.length, 0);
  });

  test('budget: each ask gets what is left of the deadline; a bridge past it is not asked and is failed', async () => {
    const dir = shared();
    writeEntry(dir, SESSION, BW);
    markTicket(dir, SESSION, OP.bridge, OP_TICKET);
    markTicket(dir, SESSION, BW.bridge, BW_TICKET);
    let clock = 1000;
    const slow = asker((peer, output) => {
      clock += CHAIN_BUDGET_MS;
      return masking(peer, output);
    });
    const deadline = 1000 + CHAIN_BUDGET_MS;
    assert.deepEqual(await maskChain(options(dir, slow.ask, { deadline, now: () => clock })), {
      kind: 'withheld',
      shortfalls: [{ bridge: BW.bridge, reason: 'failed', tickets: [BW_TICKET] }],
    });
    assert.deepEqual(
      slow.calls.map((c) => [c.bridge, c.timeoutMs]),
      [[OP.bridge, CHAIN_BUDGET_MS]],
    );
    clock = 1000;
    const fast = asker((peer, output) => {
      clock += 100;
      return masking(peer, output);
    });
    const result = await maskChain(options(dir, fast.ask, { deadline, now: () => clock }));
    assert.equal(result.kind, 'masked');
    assert.deepEqual(
      fast.calls.map((c) => [c.bridge, c.timeoutMs]),
      [
        [OP.bridge, CHAIN_BUDGET_MS],
        [BW.bridge, CHAIN_BUDGET_MS - 100],
      ],
    );
  });
});

describe('withheldNote', () => {
  const PREFIX = '[secret bridges: output withheld, masking failed; ';
  const cases: [Shortfall, string][] = [
    [{ bridge: 'b1', reason: 'missing', tickets: [OP_TICKET, OP_OTHER] }, `b1: call its release tool with ${OP_TICKET}, ${OP_OTHER} to stop masking`],
    [{ bridge: 'b1', reason: 'failed', tickets: [] }, 'b1: call its release tool with the tickets of this session to stop masking'],
    [{ bridge: 'b1', reason: 'unregistered', tickets: [] }, 'b1: its masks cannot be reached in this session; the Bash output stays withheld until the session ends'],
    [
      { bridge: 'b1', reason: 'unreadable', tickets: [] },
      'b1: its masking marker cannot be read; the Bash output stays withheld until the session ends, or, when the marker is only empty, until its next redeem delivers a masked value',
    ],
    [{ bridge: '*', reason: 'unreadable', tickets: [] }, 'the masking markers of this session cannot be read; the Bash output stays withheld until the session ends'],
  ];

  test('one text per kind of shortfall', () => {
    for (const [shortfall, text] of cases) assert.equal(withheldNote([shortfall]), `${PREFIX}${text}]`, shortfall.reason);
  });

  test('several shortfalls are joined with "; " in one bracket', () => {
    const [a, b] = [cases[0], cases[2]] as [[Shortfall, string], [Shortfall, string]];
    const second = { ...b[0], bridge: 'b2' };
    assert.equal(withheldNote([a[0], second]), `${PREFIX}${a[1]}; ${b[1].replace('b1:', 'b2:')}]`);
  });
});

describe('withheldOutput', () => {
  test('every string becomes the note; keys, booleans, numbers and discriminators stay', () => {
    const response = { stdout: 'token x', stderr: '', interrupted: false, code: 3, type: 'text', nested: [{ a: 'b' }] };
    assert.deepEqual(withheldOutput(response, 'N'), {
      output: { stdout: 'N', stderr: 'N', interrupted: false, code: 3, type: 'text', nested: [{ a: 'N' }] },
      fallback: false,
    });
  });

  test('a response nested too deep is the fixed Bash shape', () => {
    let deep: unknown = 'token x';
    for (let i = 0; i < 200_000; i++) deep = { inner: deep };
    assert.deepEqual(withheldOutput({ stdout: deep, stderr: '', interrupted: false }, 'N'), {
      output: { stdout: 'N', stderr: 'N', interrupted: false, isImage: false },
      fallback: true,
    });
  });
});

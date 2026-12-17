import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { registryPath } from '../../src/coexist/paths.ts';
import { readEntry, removeEntry, touchEntry, writeEntry, type BridgeEntry } from '../../src/coexist/registry.ts';

const SESSION = 'session-0000-test';
const ENTRY: BridgeEntry = { bridge: 'b1', socket: '/s/x.sock', v: 4, ticket_prefix: 'tkt_' };

const roots: string[] = [];
function shared(): string {
  const root = mkdtempSync(join(tmpdir(), 'coexist-registry-'));
  roots.push(root);
  return join(root, 'shared');
}
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function plant(dir: string, bridge: string, text: string): void {
  const path = registryPath(dir, SESSION, bridge);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

describe('coexist registry', () => {
  test('writeEntry then readEntry round-trips; the file is 0600, its directory 0700', () => {
    const dir = shared();
    writeEntry(dir, SESSION, ENTRY);
    assert.deepEqual(readEntry(dir, SESSION, 'b1'), ENTRY);
    const path = registryPath(dir, SESSION, 'b1');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  });

  test('readEntry is undefined for a missing or invalid entry', () => {
    const dir = shared();
    assert.equal(readEntry(dir, SESSION, 'b1'), undefined, 'missing');
    const invalid: [string, unknown][] = [
      ['extra key', { ...ENTRY, extra: 1 }],
      ['other bridge', { ...ENTRY, bridge: 'b2' }],
      ['relative socket', { ...ENTRY, socket: 'x.sock' }],
      ['v 0', { ...ENTRY, v: 0 }],
      ['v 1.5', { ...ENTRY, v: 1.5 }],
      ['v 1001', { ...ENTRY, v: 1001 }],
      ['v string', { ...ENTRY, v: '4' }],
      ['bad prefix', { ...ENTRY, ticket_prefix: 'TKT_' }],
      ['missing key', { bridge: 'b1', socket: '/s/x.sock', v: 4 }],
      ['array', [ENTRY]],
      ['null', null],
    ];
    for (const [what, value] of invalid) {
      plant(dir, 'b1', JSON.stringify(value));
      assert.equal(readEntry(dir, SESSION, 'b1'), undefined, what);
    }
    plant(dir, 'b1', '{"bridge":');
    assert.equal(readEntry(dir, SESSION, 'b1'), undefined, 'invalid JSON');
  });

  test('writeEntry throws for an entry readEntry would reject', () => {
    const dir = shared();
    const bad: unknown[] = [
      { ...ENTRY, socket: 'x.sock' },
      { ...ENTRY, v: 0 },
      { ...ENTRY, ticket_prefix: 'a_' },
      { ...ENTRY, extra: true },
      { ...ENTRY, bridge: 'B1' },
    ];
    for (const entry of bad) {
      assert.throws(() => writeEntry(dir, SESSION, entry as BridgeEntry), TypeError, JSON.stringify(entry));
    }
    assert.equal(readEntry(dir, SESSION, 'b1'), undefined, 'nothing written');
  });

  test('touchEntry sets the mtime; a missing entry is ignored; removeEntry deletes it', () => {
    const dir = shared();
    touchEntry(dir, SESSION, 'b1', 1_000_000);
    assert.equal(readEntry(dir, SESSION, 'b1'), undefined);
    writeEntry(dir, SESSION, ENTRY);
    touchEntry(dir, SESSION, 'b1', 2_000_000);
    assert.equal(statSync(registryPath(dir, SESSION, 'b1')).mtimeMs, 2_000_000);
    removeEntry(dir, SESSION, 'b1');
    assert.equal(readEntry(dir, SESSION, 'b1'), undefined);
    removeEntry(dir, SESSION, 'b1');
  });
});

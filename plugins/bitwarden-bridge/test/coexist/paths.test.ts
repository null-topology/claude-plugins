import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { markerPath, registryPath, sharedDir, sharedSessionDir, ticketPattern } from '../../src/coexist/paths.ts';

describe('coexist paths', () => {
  test('sharedDir: an absolute XDG_STATE_HOME, else HOME, else the home directory', () => {
    assert.equal(sharedDir({ XDG_STATE_HOME: '/xdg', HOME: '/home/u' }), '/xdg/claude-secret-bridges');
    assert.equal(sharedDir({ XDG_STATE_HOME: 'relative/xdg', HOME: '/home/u' }), '/home/u/.local/state/claude-secret-bridges');
    assert.equal(sharedDir({ HOME: '/home/u' }), '/home/u/.local/state/claude-secret-bridges');
    assert.equal(sharedDir({ HOME: '' }), `${homedir()}/.local/state/claude-secret-bridges`);
  });

  test('session and bridge segments are checked', () => {
    assert.equal(sharedSessionDir('/s', 'abc'), '/s/sessions/abc');
    assert.equal(registryPath('/s', 'abc', 'b1'), '/s/sessions/abc/bridges/b1.json');
    assert.equal(markerPath('/s', 'abc', 'b1'), '/s/sessions/abc/masked/b1');
    for (const id of ['../x', 'a/b', '', 'a'.repeat(129)]) {
      assert.throws(() => sharedSessionDir('/s', id), TypeError, JSON.stringify(id));
      assert.throws(() => registryPath('/s', id, 'b1'), TypeError, JSON.stringify(id));
      assert.throws(() => markerPath('/s', id, 'b1'), TypeError, JSON.stringify(id));
    }
    assert.equal(sharedSessionDir('/s', 'a'.repeat(128)), `/s/sessions/${'a'.repeat(128)}`);
    for (const name of ['A', '-x', 'a.b', 'a_b', 'a'.repeat(41), '', '../b']) {
      assert.throws(() => registryPath('/s', 'abc', name), TypeError, JSON.stringify(name));
      assert.throws(() => markerPath('/s', 'abc', name), TypeError, JSON.stringify(name));
    }
    assert.equal(markerPath('/s', 'abc', 'a'.repeat(40)), `/s/sessions/abc/masked/${'a'.repeat(40)}`);
  });

  test('ticketPattern: the prefix and 16 base32 characters', () => {
    const p = ticketPattern('tkt_');
    assert.ok(p.test('tkt_abcdefghijklmnop'));
    assert.ok(p.test('tkt_2345672345672345'));
    assert.ok(!p.test('tkt_abcdefghijklmno'), '15 characters');
    assert.ok(!p.test('tkt_abcdefghijklmnopq'), '17 characters');
    assert.ok(!p.test('tkt_ABCDEFGHIJKLMNOP'), 'uppercase');
    assert.ok(!p.test('tkt_abcdefghijklmno1'), 'digit 1');
    assert.ok(!p.test('tkt_abcdefghijklmno8'), 'digit 8');
    assert.ok(!p.test('bwt_abcdefghijklmnop'), 'another prefix');
    assert.ok(ticketPattern('ab_').test('ab_abcdefghijklmnop'));
    for (const prefix of ['TKT_', 'a_', 'abcd_', 'tkt', 'tk-_', '']) {
      assert.throws(() => ticketPattern(prefix), TypeError, JSON.stringify(prefix));
    }
  });
});

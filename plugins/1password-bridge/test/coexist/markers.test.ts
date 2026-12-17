import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listMarkers, markTicket, readMarker, removeBridgeFiles, sweepShared, unmarkTickets } from '../../src/coexist/markers.ts';
import { markerDir, markerPath, registryDir, registryPath, sharedSessionDir, sharedSessionsDir } from '../../src/coexist/paths.ts';
import { readEntry, writeEntry } from '../../src/coexist/registry.ts';

const SESSION = 'session-0000-test';
const OTHER = 'session-1111-test';
const A = 'tkt_aaaaaaaaaaaaaaaa';
const B = 'tkt_bbbbbbbbbbbbbbbb';
const HOUR = 60 * 60 * 1000;

const roots: string[] = [];
function shared(): string {
  const root = mkdtempSync(join(tmpdir(), 'coexist-markers-'));
  roots.push(root);
  return join(root, 'shared');
}
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function entry(bridge: string): { bridge: string; socket: string; v: number; ticket_prefix: string } {
  return { bridge, socket: `/s/${bridge}.sock`, v: 4, ticket_prefix: 'tkt_' };
}

function setMtime(path: string, ms: number): void {
  utimesSync(path, new Date(ms), new Date(ms));
}

describe('coexist markers', () => {
  test('markTicket appends ids once; unmarkTickets removes them and the file with the last one', () => {
    const dir = shared();
    assert.equal(readMarker(dir, SESSION, 'b1'), undefined);
    markTicket(dir, SESSION, 'b1', A);
    assert.equal(readFileSync(markerPath(dir, SESSION, 'b1'), 'utf8'), `${A}\n`);
    assert.equal(statSync(markerPath(dir, SESSION, 'b1')).mode & 0o777, 0o600);
    assert.equal(statSync(markerDir(dir, SESSION)).mode & 0o777, 0o700);
    markTicket(dir, SESSION, 'b1', B);
    markTicket(dir, SESSION, 'b1', A);
    assert.deepEqual(readMarker(dir, SESSION, 'b1'), [A, B]);
    unmarkTickets(dir, SESSION, 'b1', [A, 'tkt_zzzzzzzzzzzzzzzz']);
    assert.deepEqual(readMarker(dir, SESSION, 'b1'), [B]);
    unmarkTickets(dir, SESSION, 'b1', [B]);
    assert.equal(existsSync(markerPath(dir, SESSION, 'b1')), false);
    assert.equal(readMarker(dir, SESSION, 'b1'), undefined);
    unmarkTickets(dir, SESSION, 'b1', [B]);
  });

  test('listMarkers: sorted bridge names with a marker, leftovers skipped, [] without a directory', () => {
    const dir = shared();
    assert.deepEqual(listMarkers(dir, SESSION), []);
    markTicket(dir, SESSION, 'b2', A);
    markTicket(dir, SESSION, 'b1', A);
    writeFileSync(join(markerDir(dir, SESSION), 'b1.123.tmp'), A);
    assert.deepEqual(listMarkers(dir, SESSION), ['b1', 'b2']);
  });

  test('removeBridgeFiles removes only this bridge, and directories only when they end empty', () => {
    const dir = shared();
    writeEntry(dir, SESSION, entry('b1'));
    writeEntry(dir, SESSION, entry('b2'));
    markTicket(dir, SESSION, 'b1', A);
    markTicket(dir, SESSION, 'b2', B);
    removeBridgeFiles(dir, SESSION, 'b1');
    assert.equal(existsSync(registryPath(dir, SESSION, 'b1')), false);
    assert.equal(existsSync(markerPath(dir, SESSION, 'b1')), false);
    assert.deepEqual(readEntry(dir, SESSION, 'b2'), entry('b2'));
    assert.deepEqual(readMarker(dir, SESSION, 'b2'), [B]);
    removeBridgeFiles(dir, SESSION, 'b2');
    assert.equal(existsSync(sharedSessionDir(dir, SESSION)), false, 'the empty session directory goes');
    // Only the marker directory left with another bridge's file: bridges/ goes, masked/ stays.
    writeEntry(dir, SESSION, entry('b1'));
    markTicket(dir, SESSION, 'b2', B);
    removeBridgeFiles(dir, SESSION, 'b1');
    assert.equal(existsSync(registryDir(dir, SESSION)), false);
    assert.deepEqual(readMarker(dir, SESSION, 'b2'), [B]);
    removeBridgeFiles(dir, SESSION, 'b3');
    assert.ok(existsSync(sharedSessionDir(dir, SESSION)));
  });

  test('sweepShared removes old session directories, keeps fresh ones and keep, ignores other names', () => {
    const dir = shared();
    const now = 100 * 24 * HOUR;
    const maxAge = 7 * 24 * HOUR;
    const old = now - maxAge - HOUR;
    // An old session: every file and the directory are old.
    writeEntry(dir, OTHER, entry('b1'));
    markTicket(dir, OTHER, 'b1', A);
    // A session kept by one fresh registry entry, everything else old.
    writeEntry(dir, 'fresh-one', entry('b1'));
    writeEntry(dir, 'fresh-one', entry('b2'));
    // The current session, old but kept.
    writeEntry(dir, SESSION, entry('b1'));
    // A name that is not a session id.
    mkdirSync(join(sharedSessionsDir(dir), 'not.an.id'), { recursive: true });
    for (const s of [OTHER, 'fresh-one', SESSION]) {
      for (const sub of ['bridges', 'masked']) {
        const subDir = join(sharedSessionDir(dir, s), sub);
        if (existsSync(subDir)) setMtime(subDir, old);
      }
    }
    setMtime(registryPath(dir, OTHER, 'b1'), old);
    setMtime(markerPath(dir, OTHER, 'b1'), old);
    setMtime(registryPath(dir, 'fresh-one', 'b1'), old);
    setMtime(registryPath(dir, 'fresh-one', 'b2'), now - HOUR);
    setMtime(registryPath(dir, SESSION, 'b1'), old);
    for (const s of [OTHER, 'fresh-one', SESSION]) setMtime(sharedSessionDir(dir, s), old);
    setMtime(join(sharedSessionsDir(dir), 'not.an.id'), old);
    const errors: unknown[] = [];
    sweepShared(dir, SESSION, now, maxAge, (err) => errors.push(err));
    assert.deepEqual(errors, []);
    assert.equal(existsSync(sharedSessionDir(dir, OTHER)), false, 'old session swept');
    assert.ok(existsSync(sharedSessionDir(dir, 'fresh-one')), 'fresh entry keeps it');
    assert.ok(existsSync(sharedSessionDir(dir, SESSION)), 'keep');
    assert.ok(existsSync(join(sharedSessionsDir(dir), 'not.an.id')), 'not a session id');
  });

  test('sweepShared reports per-directory errors and goes on; a missing directory is fine', () => {
    const dir = shared();
    const errors: unknown[] = [];
    sweepShared(dir, undefined, Date.now(), HOUR, (err) => {
      errors.push(err);
    });
    assert.equal(errors.length, 0);
    const now = 100 * 24 * HOUR;
    // `bridges` is a file in the first session: listing it fails with ENOTDIR.
    mkdirSync(sharedSessionDir(dir, 'aaa'), { recursive: true });
    writeFileSync(join(sharedSessionDir(dir, 'aaa'), 'bridges'), '');
    setMtime(sharedSessionDir(dir, 'aaa'), 0);
    writeEntry(dir, 'bbb', entry('b1'));
    setMtime(registryPath(dir, 'bbb', 'b1'), 0);
    setMtime(registryDir(dir, 'bbb'), 0);
    setMtime(sharedSessionDir(dir, 'bbb'), 0);
    sweepShared(dir, undefined, now, HOUR, (err) => {
      errors.push(err);
    });
    assert.equal(errors.length, 1);
    assert.ok(existsSync(sharedSessionDir(dir, 'aaa')));
    assert.equal(existsSync(sharedSessionDir(dir, 'bbb')), false, 'the next one is still swept');
  });
});

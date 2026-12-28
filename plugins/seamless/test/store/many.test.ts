import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { memoryDatabase } from '../fixtures.ts';
import { catchUp } from '../../src/store/sync.ts';
import { all, openDatabase, settingsIn, temporary } from './support.ts';

const WRITER = fileURLToPath(new URL('writer.ts', import.meta.url));

test('8 processes store 320 handoffs while others are killed at work', { timeout: 50_000 }, async () => {
  const home = temporary();
  const settings = settingsIn(home);
  const dir = join(settings.start, '.seamless/handoffs');

  const writers = Array.from({ length: 8 }, (_, i) =>
    new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [WRITER, home, `w${i}`, '40'], (error, stdout) => (error ? reject(error) : resolve(stdout)));
    }));
  let working = true;
  let killed = 0;
  const victims = Array.from({ length: 3 }, async (_, lane) => {
    while (working) {
      const victim = spawn(process.execPath, [WRITER, home, `victim${lane}`, '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
      const ended = new Promise((resolve) => victim.once('exit', (_code, signal) => resolve(signal)));
      const atWork = new Promise((resolve) => victim.stdout.once('data', () => resolve(true)));
      const wrote = await Promise.race([atWork, ended.then(() => false)]);
      await sleep(Math.random() * 150);
      victim.kill('SIGKILL');
      if ((await ended) === 'SIGKILL' && wrote) killed++;
    }
  });
  const stored = await Promise.all(writers).finally(() => (working = false));
  await Promise.all(victims);
  assert.ok(killed >= 3, `${killed} killed at work`);
  // A writer may give up on the lock after a second, but hardly ever does.
  const total = stored.reduce((sum, n) => sum + Number(n), 0);
  assert.ok(total >= 310, `${total} of 320 stored at once`);

  const db = openDatabase(settings);
  const lanes = all(db, "SELECT DISTINCT substr(task, 1, 7) AS lane FROM handoff WHERE task LIKE 'victim%' ORDER BY lane");
  assert.deepEqual(lanes, [{ lane: 'victim0' }, { lane: 'victim1' }, { lane: 'victim2' }], 'their work was in the database');
  assert.equal(catchUp(db, [dir], Infinity).complete, true);
  assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
  assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);

  const anew = memoryDatabase();
  catchUp(anew, [dir], Infinity);
  assert.ok(readdirSync(dir).length >= 320);
  for (const sql of [
    'SELECT path, task, title, size, mtime, hash, content_hash FROM handoff ORDER BY path',
    'SELECT h.path, s.label, s.position, s.text, s.hash FROM sentence s JOIN handoff h ON h.id = s.handoff ORDER BY h.path, s.position',
    ...['page', 'brief'].flatMap((table) =>
      ['worker', 'victim1', 'w3', '17'].map(
        (word) => `SELECT h.path FROM ${table} JOIN handoff h ON h.id = ${table}.rowid WHERE ${table} MATCH '"${word}"' ORDER BY h.path`,
      )),
  ]) {
    assert.deepEqual(all(db, sql), all(anew, sql), sql);
  }
  db.close();
});

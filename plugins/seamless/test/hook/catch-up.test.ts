import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { memoryDatabase } from '../fixtures.ts';
import { catchUpSession } from '../../src/hook/catch-up.ts';
import { resolveScope } from '../../src/scope.ts';
import { catchUp } from '../../src/store/sync.ts';
import { all, put, settingsIn, temporary } from '../store/support.ts';

/** Runs `work` with a clock that only goes on, by `step` milliseconds, when it is looked at. */
function withClock<T>(step: number, work: (start: number) => T): T {
  const original = Date.now;
  const start = original();
  let now = start;
  Date.now = () => (now += step);
  try {
    return work(start);
  } finally {
    Date.now = original;
  }
}

describe('the catch-up of a session', () => {
  const project = () => {
    const settings = settingsIn(temporary());
    return { settings, scope: resolveScope(settings), root: settings.start };
  };

  test('takes two seconds at most, or less when its caller has less', () => {
    const { scope, root } = project();
    for (let i = 10; i < 70; i++) put(join(root, `.seamless/handoffs/2026-01-02-n${i}.md`), `# ${i}\n`);
    const within = (limit: number): { complete: boolean; stored: number } =>
      withClock(100, (start) => catchUpSession(memoryDatabase(), scope, start + limit));
    const long = within(60_000);
    assert.equal(long.complete, false);
    assert.ok(long.stored > 10 && long.stored <= 20, `${long.stored} stored`);
    const short = within(500);
    assert.equal(short.complete, false);
    assert.ok(short.stored <= 5, `${short.stored} stored`);
  });

  test('begins with the directories it knows, before it walks a large tree', () => {
    const { scope, root } = project();
    for (let i = 10; i < 60; i++) put(join(root, `d${i}/src/main.c`), '');
    const known = join(root, 'z/deep/.seamless/handoffs');
    put(join(known, 'a.md'), '# A\n');
    const db = memoryDatabase();
    catchUp(db, [known], Infinity);
    put(join(known, 'b.md'), '# B\n');
    const result = withClock(100, (start) => catchUpSession(db, scope, start + 60_000));
    assert.deepEqual(result, { complete: false, stored: 1 });
    assert.deepEqual(all(db, 'SELECT file FROM handoff ORDER BY file'), [{ file: 'a.md' }, { file: 'b.md' }]);
  });
});

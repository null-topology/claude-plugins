import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveScope, type Scope } from '../../src/scope.ts';
import { readSettings, type Environment } from '../../src/settings.ts';
import { isUnfinished, visibleTasks, type Task } from '../../src/search/tasks.ts';
import { addHandoff, memoryDatabase, type FixtureHandoff } from '../fixtures.ts';

const H = '/.seamless/handoffs';
const scopeOf = (env: Environment = {}, start = '/h/u/p'): Scope => resolveScope(readSettings({ HOME: '/h/u', ...env }, start));
const all = () => true;

/** Tasks over `handoffs`, whose paths are relative to the session's own handoff directory. */
function tasksOf(handoffs: readonly FixtureHandoff[], exists: (path: string) => boolean = all): Task[] {
  const db = memoryDatabase();
  for (const handoff of handoffs) {
    addHandoff(db, { ...handoff, path: handoff.path.startsWith('/') ? handoff.path : `/h/u/p${H}/${handoff.path}` });
  }
  return visibleTasks(db, scopeOf(), exists);
}
const files = (tasks: readonly Task[]) => tasks.map((task) => task.files.map((file) => file.file));

describe('visibleTasks: joining files', () => {
  test('files that share a task key are one task, newest first, named after the key', () => {
    const tasks = tasksOf([
      { path: '2026-01-01-a.md', task: 'a', status: 'frozen' },
      { path: '2026-01-03-a.md', task: 'a' },
      { path: '2026-01-02-a.md', task: 'a', status: 'frozen' },
    ]);
    assert.deepEqual(files(tasks), [['2026-01-03-a.md', '2026-01-02-a.md', '2026-01-01-a.md']]);
    assert.equal(tasks[0]?.name, 'a');
    assert.equal(tasks[0]?.group, 'own');
    assert.equal(tasks[0]?.dir, `/h/u/p${H}`);
  });

  test('previous and next join files without a key, from either side', () => {
    const tasks = tasksOf([
      { path: '2026-01-01-a.md', next: '2026-01-02-b.md' },
      { path: '2026-01-02-b.md' },
      { path: '2026-01-03-c.md', previous: '2026-01-02-b.md' },
    ]);
    assert.deepEqual(files(tasks), [['2026-01-03-c.md', '2026-01-02-b.md', '2026-01-01-a.md']]);
    assert.equal(tasks[0]?.name, '2026-01-03-c');
  });

  test('a link joins two keys, and the newest key names the task', () => {
    const tasks = tasksOf([
      { path: '2026-01-01-a.md', task: 'a' },
      { path: '2026-01-02-a.md', task: 'a', next: '2026-01-03-b.md' },
      { path: '2026-01-03-b.md', task: 'b' },
      { path: '2026-01-04-c.md', previous: '2026-01-03-b.md' },
    ]);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]?.files.length, 4);
    assert.equal(tasks[0]?.name, 'b');
  });

  test('files with neither are tasks of their own', () => {
    assert.equal(tasksOf([{ path: '2026-01-01-a.md' }, { path: '2026-01-01-b.md' }]).length, 2);
  });

  test('loops end, and a missing file joins the two that name it', () => {
    assert.deepEqual(files(tasksOf([
      { path: '2026-01-01-a.md', previous: '2026-01-03-c.md', next: '2026-01-02-b.md' },
      { path: '2026-01-02-b.md', next: '2026-01-03-c.md' },
      { path: '2026-01-03-c.md', next: '2026-01-01-a.md' },
      { path: '2026-01-04-self.md', previous: '2026-01-04-self.md', next: '2026-01-04-self.md' },
      { path: '2026-01-05-x.md', next: '2026-01-06-gone.md' },
      { path: '2026-01-07-y.md', previous: '2026-01-06-gone.md' },
      { path: '2026-01-08-z.md', previous: '2026-01-09-elsewhere.md' },
    ])), [
      ['2026-01-08-z.md'],
      ['2026-01-07-y.md', '2026-01-05-x.md'],
      ['2026-01-04-self.md'],
      ['2026-01-03-c.md', '2026-01-02-b.md', '2026-01-01-a.md'],
    ]);
  });

  test('the same key or name in another directory is another task', () => {
    const tasks = tasksOf([
      { path: '2026-01-01-a.md', task: 'a', next: '2026-01-02-a.md' },
      { path: `/h/u/p/x${H}/2026-01-02-a.md`, task: 'a', previous: '2026-01-01-a.md' },
      { path: `/h/u/p/x${H}/2026-01-03-b.md`, previous: `/h/u/p${H}/2026-01-01-a.md` },
    ]);
    assert.equal(tasks.length, 3);
  });

  test('a key that looks like a file name, or like a property of an object, joins nothing by accident', () => {
    const tasks = tasksOf([
      { path: '2026-01-01-a.md' },
      { path: '2026-01-02-b.md', task: '2026-01-01-a.md' },
      { path: '2026-01-03-c.md', task: '__proto__' },
      { path: '2026-01-04-d.md', task: 'constructor' },
    ]);
    assert.equal(tasks.length, 4);
  });

  test('on the same date the file that is not frozen is the newest', () => {
    const tasks = tasksOf([
      { path: '2026-01-01-a.md', task: 'a', status: 'frozen' },
      { path: '2026-01-01-b.md', task: 'a', status: 'done' },
      { path: '2026-01-02-c.md', date: '2026-01-01', task: 'a', status: 'frozen' },
    ]);
    assert.equal(tasks[0]?.files[0]?.file, '2026-01-01-b.md');
  });

  test('a row comes back whole', () => {
    const [task] = tasksOf([{
      path: '2026-01-01-a.md', task: 'a', ticket: 'ABC-1', started: '2025-12-31', standing: true, title: 'T',
      summary: 'S', tags: ['x', 'y'], related: ['b'], contentHash: 'c0',
    }]);
    assert.deepEqual({ ...task?.files[0] }, {
      id: 1, path: `/h/u/p${H}/2026-01-01-a.md`, dir: `/h/u/p${H}`, file: '2026-01-01-a.md', date: '2026-01-01',
      status: 'active', task: 'a', ticket: 'ABC-1', started: '2025-12-31', previous: '', next: '', standing: true,
      title: 'T', summary: 'S', tags: ['x', 'y'], related: ['b'], contentHash: 'c0',
    });
  });
});

describe('visibleTasks: what is left out', () => {
  test('a file that is gone is not shown and hides no copy of itself', () => {
    const near = `/h/u/p${H}/2026-01-01-a.md`;
    const far = `/h/u/q${H}/2026-01-01-a.md`;
    const rows = [{ path: near, contentHash: 'same' }, { path: far, contentHash: 'same' }];
    assert.deepEqual(tasksOf(rows).map((task) => task.files[0]?.path), [near]);
    assert.deepEqual(tasksOf(rows, (path) => path !== near).map((task) => task.files[0]?.path), [far]);
    assert.deepEqual(tasksOf(rows, () => false), []);
  });

  test('two clones are shown once, in the nearest group', () => {
    const clone = (project: string) => [1, 2, 3].map((day) => ({
      path: `${project}${H}/2026-01-0${day}-a.md`, task: 'a', contentHash: `day${day}`,
    }));
    const tasks = tasksOf([...clone('/h/u/z'), ...clone('/h/u/b'), ...clone('/h/u/p/deep')]);
    assert.deepEqual(tasks.map(({ group, dir, files }) => [group, dir, files.length]), [['own', `/h/u/p/deep${H}`, 3]]);
    const others = tasksOf([...clone('/h/u/z'), ...clone('/h/u/b')]);
    assert.deepEqual(others.map(({ group, dir, files }) => [group, dir, files.length]), [['other', `/h/u/b${H}`, 3]]);
  });

  test('a hidden copy does not take the place of a visible one', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `/h/u/a${H}/2026-01-01-a.md`, contentHash: 'same' });
    addHandoff(db, { path: `/h/u/p${H}/2026-01-01-a.md`, contentHash: 'same' });
    const tasks = visibleTasks(db, scopeOf({ SEAMLESS_ANCESTORS: '0' }), all);
    assert.deepEqual(tasks.map((task) => task.dir), [`/h/u/p${H}`]);
  });

  test('without a test for existence the disk is asked', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `/h/u/p${H}/2026-01-01-a.md` });
    assert.deepEqual(visibleTasks(db, scopeOf()), []);
  });
});

describe('visibleTasks: groups', () => {
  const dirs = [
    `/h/u/p/s${H}`, `/h/u/p/s/deep${H}`, `/h/u/p${H}`, `/h/u/p/s2${H}`, '/w/main', '/w/main/x', '/w/keeper', '/w2/keeper',
    '/box/workspace/handoffs',
  ];
  const [S, DEEP, P, S2, MAIN, X, KEEPER, W2, BOX] = dirs as [string, string, string, string, string, string, string, string, string];
  type Expected = readonly [own: readonly string[], above: readonly string[]];
  const cases: readonly (readonly [Environment, Expected])[] = [
    [{}, [[S, DEEP], [P]]],
    [{ SEAMLESS_HANDOFF_DIR: '/w/main' }, [[MAIN], []]],
    [{ SEAMLESS_HANDOFF_DIR: '/w/main', SEAMLESS_SEARCH_ROOT: '/w' }, [[MAIN, X, KEEPER], []]],
    [{ SEAMLESS_HANDOFF_DIR: '/w/main', SEAMLESS_SEARCH_ROOT: '/w/main' }, [[MAIN, X], []]],
    [{ SEAMLESS_HANDOFF_DIR: '/w/main', SEAMLESS_SEARCH_ROOT: '/w/keeper' }, [[MAIN], []]],
    [{ SEAMLESS_SEARCH_ROOT: '/w' }, [[S, DEEP], [P]]],
    [{ AGENT_WORKING_DIR: '/box' }, [[S, DEEP, BOX], [P]]],
  ];

  for (const [env, [own, above]] of cases) {
    test(`with ${JSON.stringify(env)}`, () => {
      const db = memoryDatabase();
      for (const dir of dirs) addHandoff(db, { path: `${dir}/2026-01-01-a.md`, task: 'a' });
      const seen = (value: string | undefined) => {
        const groups: Record<string, string[]> = { own: [], above: [], other: [] };
        const scope = scopeOf({ ...env, SEAMLESS_ANCESTORS: value }, '/h/u/p/s');
        for (const task of visibleTasks(db, scope, all)) groups[task.group]?.push(task.dir);
        return Object.values(groups).map((group) => group.sort());
      };
      const others = dirs.filter((dir) => !own.includes(dir) && !above.includes(dir));
      const sorted = (list: readonly string[]) => [...list].sort();
      for (const value of [undefined, '', '1']) assert.deepEqual(seen(value), [sorted(own), sorted(above), sorted(others)]);
      assert.deepEqual(seen('0'), [sorted(own), [], []]);
    });
  }
});

describe('isUnfinished', () => {
  const base = mkdtempSync(join(tmpdir(), 'seamless-tasks-'));
  after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, H), { recursive: true });
  writeFileSync(join(base, H, '2026-01-02-on-disk.md'), '');

  const unfinished = (...handoffs: FixtureHandoff[]) => {
    const tasks = tasksOf(handoffs.map((handoff) => ({ task: 'a', ...handoff, path: `${base}${H}/${handoff.path}` })));
    assert.equal(tasks.length, 1);
    return isUnfinished(tasks[0]!);
  };
  const path = '2026-01-01-a.md';

  test('goes by the status of the newest file', () => {
    assert.equal(unfinished({ path, status: 'active' }), true);
    assert.equal(unfinished({ path, status: 'done' }), false);
    assert.equal(unfinished({ path, status: 'dropped' }), false);
    assert.equal(unfinished({ path, status: '' }), false);
    assert.equal(unfinished({ path, status: 'active' }, { path: '2026-01-02-a.md', status: 'done' }), false);
    assert.equal(unfinished({ path, status: 'done' }, { path: '2026-01-02-a.md', status: 'active' }), true);
  });

  test('a frozen file counts unless the file it names exists', () => {
    assert.equal(unfinished({ path, status: 'frozen' }), true);
    assert.equal(unfinished({ path, status: 'frozen', next: '2026-01-02-gone.md' }), true);
    assert.equal(unfinished({ path, status: 'frozen', next: '2026-01-02-on-disk.md' }), false);
    assert.equal(unfinished({ path, status: 'frozen', next: '..' }), true);
    assert.equal(unfinished(
      { path, status: 'frozen', next: '2025-12-31-b.md' },
      { path: '2025-12-31-b.md', status: 'frozen' },
    ), false);
  });

  test('standing work never counts', () => {
    assert.equal(unfinished({ path, status: 'active', standing: true }), false);
    assert.equal(unfinished({ path, status: 'frozen', standing: true }), false);
  });
});

import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backgroundWork, type Work } from '../../src/mcp/background.ts';
import type { Settings } from '../../src/settings.ts';
import { all, openDatabase } from '../store/support.ts';
import { HANDOFFS, Home } from './support.ts';

// The timers of the background work keep no process alive, this one included.
const alive = setInterval(() => {}, 1000);
after(() => clearInterval(alive));

/** Notes what is asked for; `more` replaces parts. */
function recorder(dirs: readonly string[], more: Partial<Work> = {}): { log: string[]; work: Work } {
  const log: string[] = [];
  const noting = <T extends unknown[], R>(name: string, work: (...args: T) => R) => (...args: T): R => {
    log.push(name);
    return work(...args);
  };
  return {
    log,
    work: {
      walk: noting('walk', more.walk ?? (async () => dirs)),
      modelReady: more.modelReady ?? (() => true),
      downloadModel: noting('model', more.downloadModel ?? (async () => 'ready' as const)),
      fillVectors: noting('fill', more.fillVectors ?? (async () => 0)),
    },
  };
}

const stored = (settings: Settings): string[] => {
  const db = openDatabase(settings);
  try {
    return all(db, 'SELECT file FROM handoff ORDER BY file').map(({ file }) => file as string);
  } finally {
    db.close();
  }
};

describe('a round of the background work', () => {
  test('takes in the files, then looks after the model, then the vectors; later only the vectors', async () => {
    const home = new Home();
    for (const file of ['a.md', 'b.md']) home.write('p', file, {});
    home.write('q', 'c.md', {});
    const { log, work } = recorder(['p', 'q', 'missing'].map((project) => join(home.path, project, HANDOFFS)));
    const { round } = backgroundWork(home.settings(), work);
    await round();
    assert.deepEqual(stored(home.settings()), ['a.md', 'b.md', 'c.md']);
    assert.deepEqual(log, ['walk', 'model', 'fill']);
    await round();
    assert.deepEqual(log, ['walk', 'model', 'fill', 'fill']);
  });

  test('looks at the stored directories of the session too, which the walk may miss, and at no others', async () => {
    const home = new Home();
    const paths = ['work/app/deep', 'other'].map((project) => home.write(project, `${project.at(-1)}.md`, {}));
    home.write('work/app', 'here.md', {});
    home.store(['work/app/deep', 'other']);
    for (const path of paths) rmSync(path);
    await backgroundWork(home.settings(), recorder([]).work).round();
    assert.deepEqual(stored(home.settings()), ['here.md', 'r.md']);
  });

  test('asks for the model until its content was found right, and again when it is gone, and fills nothing before', async () => {
    let sizesAreRight = true;
    const answers = ['failed', 'later', 'ready', 'later', 'ready'] as const;
    let asked = 0;
    const { log, work } = recorder([], { modelReady: () => sizesAreRight, downloadModel: async () => answers[asked++]! });
    const { round } = backgroundWork(new Home().settings(), work);
    for (let i = 0; i < 4; i++) await round();
    assert.deepEqual(log.splice(0), ['walk', 'model', 'model', 'model', 'fill', 'fill']);
    sizesAreRight = false;
    await round();
    sizesAreRight = true;
    await round();
    assert.deepEqual(log, ['model', 'model', 'fill']);
  });

  test('fills again only while that gets on', async () => {
    const answers = [5, 2, 0, undefined, 3, undefined];
    const { log, work } = recorder([], { fillVectors: async () => answers.shift() });
    const { round } = backgroundWork(new Home().settings(), work);
    await round();
    assert.equal(log.filter((entry) => entry === 'fill').length, 3);
    await round();
    await round();
    assert.equal(log.filter((entry) => entry === 'fill').length, 6);
  });

  test('does nothing without a working database, and all of it once there is one', async () => {
    const home = new Home();
    home.write('p', 'a.md', {});
    const settings = home.settings();
    openDatabase(settings).close();
    const mark = join(settings.dataDir!, 'rebuilding');
    writeFileSync(mark, '');
    const { log, work } = recorder([join(home.path, 'p', HANDOFFS)]);
    const { round, caughtUp } = backgroundWork(settings, work);
    await round();
    assert.deepEqual(log, []);
    assert.equal(caughtUp(), false);
    rmSync(mark);
    await round();
    assert.deepEqual(log, ['walk', 'model', 'fill']);
    assert.deepEqual(stored(settings), ['a.md']);
  });

  test('gives way to a lock, and goes on in the next round where it stopped, without another walk', async () => {
    const home = new Home();
    home.write('p', 'a.md', {});
    const settings = home.settings();
    const other = openDatabase(settings);
    const { log, work } = recorder([join(home.path, 'p', HANDOFFS)]);
    const { round, caughtUp } = backgroundWork(settings, work);
    other.exec('BEGIN IMMEDIATE');
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 5);
    await round();
    clearInterval(beat);
    assert.ok(longest < 500, `the event loop stood still for ${Math.round(longest)} ms`);
    other.exec('COMMIT');
    other.close();
    assert.deepEqual(stored(settings), []);
    assert.equal(caughtUp(), false);
    await round();
    assert.deepEqual(stored(settings), ['a.md']);
    assert.equal(caughtUp(), true);
    assert.equal(log.filter((entry) => entry === 'walk').length, 1);
  });

  test('has caught up once the files are taken in, whatever comes after, and stays so', async () => {
    const home = new Home();
    home.write('p', 'a.md', {});
    const seen: boolean[] = [];
    const { work } = recorder([join(home.path, 'p', HANDOFFS)], {
      walk: async () => {
        seen.push(caughtUp());
        return [join(home.path, 'p', HANDOFFS)];
      },
      downloadModel: async () => {
        seen.push(caughtUp());
        throw new Error('no download');
      },
    });
    const { round, caughtUp } = backgroundWork(home.settings(), work);
    assert.equal(caughtUp(), false);
    await round();
    home.write('p', 'b.md', {});
    await round();
    assert.deepEqual([...seen, caughtUp()], [false, true, true, true]);
  });

  test('an error is noted and ends the round only', async () => {
    const home = new Home();
    home.write('p', 'a.md', {});
    let fails = true;
    const { log, work } = recorder([join(home.path, 'p', HANDOFFS)], {
      walk: async () => {
        if (fails) throw new Error('no walk');
        return [join(home.path, 'p', HANDOFFS)];
      },
    });
    const { round, caughtUp } = backgroundWork(home.settings(), work);
    await round();
    assert.deepEqual(log, ['walk']);
    assert.equal(caughtUp(), false);
    fails = false;
    await round();
    assert.deepEqual(stored(home.settings()), ['a.md']);
  });

  test('leaves the event loop and the database free while it takes in many files', async () => {
    const home = new Home();
    for (let i = 0; i < 300; i++) home.write('p', `${1000 + i}.md`, { need: [`Need ${i}.`], body: 'word '.repeat(2000) });
    const settings = home.settings();
    const { work } = recorder([join(home.path, 'p', HANDOFFS)]);
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 1);
    await backgroundWork(settings, work).round();
    clearInterval(beat);
    assert.equal(stored(settings).length, 300);
    assert.ok(longest < 500, `the event loop stood still for ${Math.round(longest)} ms`);
  });
});

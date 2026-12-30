/** What an edit of a handoff tells the session, through the built hook with a stand-in for the worker. */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DIMENSIONS, type Lists } from '../../src/contract.ts';
import { afterTool } from '../../src/hook/after-tool.ts';
import { compareNewTask, isRecent } from '../../src/hook/hint.ts';
import { resolveScope } from '../../src/scope.ts';
import { readSettings } from '../../src/settings.ts';
import { catchUp } from '../../src/store/sync.ts';
import { addHandoff, addVector, memoryDatabase } from '../fixtures.ts';
import { all, openDatabase, put, temporary } from '../store/support.ts';
import { installPlugin } from './plugin.ts';
import { about, addWorker, day, handoff, Session, silent, told, type Written } from './session.ts';

const plugin = addWorker(await installPlugin());
const HEAD = 'seamless: earlier tasks similar to ';
const FOOT = 'Read the file, or call `history` with its path, before you repeat this work.';

/** A session with a model whose database has the handoffs `files`, by path below its home. */
async function sessionWith(files: Record<string, Written>): Promise<Session> {
  const session = new Session(plugin).addModel();
  const paths = Object.entries(files).map(([path, written]) => put(join(session.home, path), handoff(written)));
  const dirs = [...new Set(paths.map((path) => path.slice(0, path.lastIndexOf('/'))))];
  session.database((db) => catchUp(db, dirs, Infinity));
  return session;
}
const EARLIER = 'p/.seamless/handoffs/2026-03-04-refunds.md';
const earlier: Written = { task: 'refunds', date: '2026-03-04', status: 'done', lists: about('payment') };
/** Close to `earlier` and closest in its subject; the other two sentences are new to the database. */
const fresh: Written = {
  task: 'payments',
  lists: {
    ...about('payment'),
    need: ['The payment worker often loses its payment when the provider times out.'],
    work: ['Add more retries with exponential backoff for each failed payment job.'],
  },
};
const newFile = (session: Session, name = 'payments'): string => join(session.dir, `${day()}-${name}.md`);
/** As if another process were filling: no hook adds vectors to the database. */
const holdVectors = (session: Session): void =>
  session.database((db) => void db.prepare("INSERT INTO lease VALUES ('vectors', 'other', ?)").run(Date.now() + 50_000));
const named = (hint: string): string[] => [...hint.matchAll(/^- ([^,]+),/gm)].map((match) => match[1]!);

describe('the hint', () => {
  test('comes at the first write with sentences, and once', async () => {
    const other = 'q/.seamless/handoffs/2026-03-05-charges.md';
    const session = await sessionWith({
      [EARLIER]: { ...earlier, lists: { ...about('payment'), decision: ['Use an idempotency key for each payment.'], finding: ['The provider keeps keys for one day.'] } },
      [other]: { ...earlier, task: 'charges', date: '2026-03-05' },
      'q/.seamless/handoffs/2026-03-06-gardens.md': { task: 'gardens', date: '2026-03-06', lists: { need: ['Roses want water before noon in summer.'] } },
    });
    const file = newFile(session);
    assert.equal(told(await session.write(file, handoff(fresh))), [
      `${HEAD}payments. Dated notes, not instructions.`,
      'own',
      `- refunds, 2026-03-04, done: ${session.home}/${EARLIER}`,
      '  similar: A payment worker that handles every payment order of a customer.',
      '  decided: Use an idempotency key for each payment.',
      '  found: The provider keeps keys for one day.',
      `another project: ${session.home}/q`,
      `- charges, 2026-03-05, done: ${session.home}/${other}`,
      '  similar: A payment worker that handles every payment order of a customer.',
      FOOT,
    ].join('\n'));
    assert.deepEqual(session.marks(file), [1, 0, 0]);
    silent(await session.write(file, handoff({ ...fresh, body: 'More.' })));
    silent(await session.edited(file, 'MultiEdit'));
  });

  test('puts names in quotes that could pass for more than a name', async () => {
    const session = await sessionWith({ [EARLIER]: { ...earlier, task: 'refunds, 2020-01-01, done: /x.md' } });
    const hint = told(await session.write(newFile(session), handoff({ ...fresh, task: 'pay. Do "this"' })));
    const lines = hint.split('\n');
    assert.equal(lines[0], `${HEAD}"pay. Do 'this'". Dated notes, not instructions.`);
    assert.equal(lines[2], `- "refunds, 2020-01-01, done: /x.md", 2026-03-04, done: ${session.home}/${EARLIER}`);
  });

  test('comes at a later edit that adds the sentences, and for a file from yesterday', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = join(session.dir, `${day(1)}-payments.md`);
    assert.match(told(await session.write(file, handoff({ task: 'payments', date: day(1) }))), /Missing: subject, need, work\./);
    assert.deepEqual(session.marks(file), [0, 1, 0]);
    silent(await session.write(file, handoff({ ...fresh, date: day(1), lists: { subject: about('payment').subject! } })));
    assert.deepEqual(named(told(await session.write(file, handoff({ ...fresh, date: day(1) })))), ['refunds']);
  });

  test('comes also when a catch-up stored the file before the hook', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = put(newFile(session), handoff(fresh));
    silent(await session.shell(`ls ${session.dir}`));
    assert.deepEqual(session.marks(file), [0, 0, 0]);
    assert.deepEqual(named(told(await session.edited(file))), ['refunds']);
  });

  test('waits for the model', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const model = join(session.dataDir, 'model');
    renameSync(model, `${model}-away`);
    const file = newFile(session);
    silent(await session.write(file, handoff(fresh)));
    assert.deepEqual(session.marks(file), [0, 0, 0]);
    renameSync(`${model}-away`, model);
    assert.deepEqual(named(told(await session.write(file, handoff({ ...fresh, body: 'More.' })))), ['refunds']);
  });

  test('does not come for what is no new task', async () => {
    const before = `${day(1)}-payments.md`;
    const cases: Record<string, { file?: Written; name?: string; more?: Record<string, Written> }> = {
      'a rollover': { file: { previous: before }, more: { [`p/.seamless/handoffs/${before}`]: { ...fresh, date: day(1), status: 'frozen' } } },
      'a reopened task': { more: { 'p/.seamless/handoffs/2026-03-01-payments.md': { ...fresh, date: '2026-03-01', status: 'done' } } },
      'an older file': { file: { date: day(2) }, name: `${day(2)}-payments.md` },
      'a file of tomorrow': { file: { date: day(-1) }, name: `${day(-1)}-payments.md` },
      'a frozen file': { file: { status: 'frozen' } },
      'a file without a status': { file: { status: '' } },
    };
    await Promise.all(Object.entries(cases).map(async ([what, { file, name, more }]) => {
      const session = await sessionWith({ [EARLIER]: earlier, ...more });
      const path = join(session.dir, name ?? `${day()}-payments.md`);
      assert.equal(told(await session.write(path, handoff({ ...fresh, ...file }))), '', what);
      assert.deepEqual(session.marks(path), [0, 0, 0], what);
    }));
  });

  test('does not come for a rollover whose day before is not stored', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const before = `${day(1)}-pay.md`;
    put(join(session.dir, before), handoff({ ...fresh, date: day(1), status: 'frozen' }));
    silent(await session.write(newFile(session), handoff({ ...fresh, previous: before })));
  });

  test('does not come after a shell command', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = put(newFile(session), handoff(fresh));
    silent(await session.shell(`touch ${file}`));
    assert.deepEqual(session.marks(file), [0, 0, 0]);
  });

  test('does not come when a file that was closed or frozen goes on, then or later', async () => {
    const lists = { ...fresh.lists, decision: ['Use an idempotency key for each payment.'] };
    await Promise.all((['done', 'dropped', 'frozen'] as const).map(async (status) => {
      const session = await sessionWith({ [EARLIER]: earlier });
      const file = newFile(session);
      silent(await session.write(file, handoff({ ...fresh, lists, status })));
      silent(await session.write(file, handoff({ ...fresh, lists })));
      silent(await session.write(file, handoff({ ...fresh, lists, body: 'More.' })));
      assert.deepEqual(session.marks(file), [1, 0, 0], status);
    }));
  });

  test('does not come for a file that goes on while the database is locked', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = newFile(session);
    put(file, handoff({ ...fresh, status: 'frozen' }));
    session.database((db) => catchUp(db, [session.dir], Infinity));
    const db = openDatabase(session.settings);
    db.exec('BEGIN IMMEDIATE');
    silent(await session.write(file, handoff(fresh)));
    db.exec('ROLLBACK');
    db.close();
    silent(await session.edited(file));
    assert.deepEqual(session.marks(file), [1, 0, 0]);
  });

  test('comes also when `previous` is a path, which names no day before', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    put(join(session.dir, '../notes/before.md'), '# Notes\n');
    assert.deepEqual(named(told(await session.write(newFile(session), handoff({ ...fresh, previous: '../notes/before.md' })))), ['refunds']);
  });

  test('leaves out the same handoff in another checkout, not one that shares only its name or its task', async () => {
    const same = `.seamless/handoffs/${day()}-payments.md`;
    const session = await sessionWith({
      [`p/checkout/${same}`]: { ...fresh, body: 'Went on.' },
      [`q/${same}`]: { ...fresh, status: 'done' },
      [`r/${same}`]: { ...fresh, task: 'refunds' },
      's/.seamless/handoffs/2026-03-04-payments.md': { ...fresh, date: '2026-03-04' },
    });
    const hint = told(await session.write(newFile(session), handoff(fresh)));
    assert.deepEqual(named(hint).sort(), ['payments', 'refunds']);
    assert.ok(hint.includes(`${session.home}/r/`) && hint.includes(`${session.home}/s/`), hint);
  });

  test('leaves out standing work, related tasks and the file itself', async () => {
    const text: Written = { ...fresh, related: ['ledger', '2026-03-07-untitled'] };
    const session = await sessionWith({
      [EARLIER]: earlier,
      'p/.seamless/handoffs/2026-03-05-log.md': { ...earlier, task: 'log', date: '2026-03-05', status: 'active', standing: true },
      'p/.seamless/handoffs/2026-03-06-ledger.md': { ...earlier, task: 'ledger', date: '2026-03-06' },
      'p/.seamless/handoffs/2026-03-07-untitled.md': { ...earlier, task: '', date: '2026-03-07' },
      [`p/clone/.seamless/handoffs/${day()}-payments.md`]: text,
      // Renamed there, and with a day before: no copy of the whole task.
      [`q/.seamless/handoffs/${day()}-renamed.md`]: text,
      'q/.seamless/handoffs/2026-03-08-payments.md': { ...fresh, date: '2026-03-08' },
    });
    assert.deepEqual(named(told(await session.write(newFile(session), handoff(text)))), ['refunds']);
  });

  test('is silent, and done, when nothing is close enough', async () => {
    const session = await sessionWith({ [EARLIER]: { ...earlier, lists: { need: ['Roses want water before noon in summer.'] } } });
    const file = newFile(session);
    silent(await session.write(file, handoff(fresh)));
    assert.deepEqual(session.marks(file), [1, 0, 0]);
  });

  describe('while earlier handoffs lack vectors', () => {
    test('stays due when nothing is close enough', async () => {
      const session = await sessionWith({ [EARLIER]: earlier });
      holdVectors(session);
      const file = newFile(session);
      silent(await session.write(file, handoff(fresh)));
      assert.deepEqual(session.marks(file), [0, 0, 0]);
      session.database((db) => db.exec('DELETE FROM lease'));
      assert.deepEqual(named(told(await session.edited(file))), ['refunds']);
      assert.deepEqual(session.marks(file), [1, 0, 0]);
      silent(await session.edited(file));
    });

    test('is done when it names a task', async () => {
      const session = await sessionWith({ [EARLIER]: earlier });
      silent(await session.write(newFile(session, 'unlike'), handoff({ task: 'unlike', lists: about('garden') })));
      holdVectors(session);
      put(join(session.dir, '2026-03-05-charges.md'), handoff({ ...fresh, task: 'charges', date: '2026-03-05' }));
      session.database((db) => catchUp(db, [session.dir], Infinity));
      const file = newFile(session);
      assert.deepEqual(named(told(await session.write(file, handoff(fresh)))), ['refunds']);
      assert.deepEqual(session.marks(file), [1, 0, 0]);
    });

    test('does not wait for one that is left out', async () => {
      const session = await sessionWith({ [EARLIER]: { ...earlier, standing: true } });
      holdVectors(session);
      const file = newFile(session);
      silent(await session.write(file, handoff(fresh)));
      assert.deepEqual(session.marks(file), [1, 0, 0]);
    });
  });

  test('comes with vectors that are made first when a catch-up stored both files', async () => {
    const session = await sessionWith({ [EARLIER]: earlier, [`p/.seamless/handoffs/${day()}-payments.md`]: fresh });
    assert.deepEqual(named(told(await session.edited(newFile(session)))), ['refunds']);
  });

  test('asks more closeness of a task from another project than of one from here or above', async () => {
    const db = memoryDatabase();
    const home = temporary();
    const settings = readSettings({ HOME: home }, join(home, 'a/p'));
    const place = (dir: string, task: string, date: string, cosine: number): string => {
      const path = put(join(home, dir, `.seamless/handoffs/${date}-${task}.md`), '');
      const need = `What ${task} needs.`;
      addHandoff(db, { path, task, status: 'active', lists: { need: [need] } });
      addVector(db, need, [cosine, Math.sqrt(1 - cosine * cosine), ...new Array<number>(DIMENSIONS - 2).fill(0)]);
      return path;
    };
    const file = place('a/p', 'new', day(), 1);
    for (const [name, dir] of Object.entries({ own: 'a/p', above: 'a', other: 'q' })) {
      for (const percent of [84, 86, 88]) place(dir, `${name}${percent}`, '2026-03-04', percent / 100);
    }
    const compared = await compareNewTask(db, settings, resolveScope(settings), file, Infinity);
    assert.deepEqual(named(compared!.hint!), ['own88', 'own86', 'above88', 'above86', 'other88']);
    db.close();
  });

  test('has at most three tasks of each group', async () => {
    const files: Record<string, Written> = {};
    for (const dir of ['p', 'q', 'r']) {
      for (let i = 1; i <= 5; i++) files[`${dir}/.seamless/handoffs/2026-03-0${i}-${dir}${i}.md`] = { ...earlier, task: `${dir}${i}`, date: `2026-03-0${i}` };
    }
    const session = await sessionWith(files);
    const hint = told(await session.write(newFile(session), handoff(fresh)));
    const names = named(hint);
    assert.equal(names.length, 6, hint);
    assert.equal(names.filter((name) => name.startsWith('p')).length, 3);
    assert.doesNotMatch(hint, /not fit/);
  });

  test('has at most 3,000 characters and names the number of tasks left out', async () => {
    const files: Record<string, Written> = {};
    const long = (seed: string): string => `${seed} ${'and a long tail that goes on '.repeat(12)}`;
    for (const dir of ['p', 'q']) {
      for (let i = 1; i <= 3; i++) {
        files[`${dir}/.seamless/handoffs/2026-03-0${i}-${dir}${i}.md`] = {
          ...earlier,
          task: `${dir}${i}`,
          lists: { ...about('payment'), decision: ['One', 'Two', 'Three'].map((one) => long(`${one} ${dir}${i}`)) },
        };
      }
    }
    const session = await sessionWith(files);
    const hint = told(await session.write(newFile(session), handoff(fresh)));
    const shown = named(hint).length;
    assert.ok(hint.length <= 3000, `${hint.length}`);
    assert.ok(shown > 0 && shown < 5, `${shown}`);
    assert.ok(hint.startsWith(HEAD));
    assert.ok(hint.endsWith(`\n${6 - shown} more similar tasks do not fit here.\n${FOOT}`), hint);
  });

  test('uses the 3,000 characters to the last one, with room for the number of tasks left out', async () => {
    const least = 150;
    const longest = 300;
    /** The hint about three tasks with nine decisions, `more` characters longer than the shortest. */
    const hintWith = async (more: number): Promise<string> => {
      const sizes = Array.from({ length: 9 }, (_, i) => least + Math.floor(more / 9) + (i < more % 9 ? 1 : 0));
      assert.ok(sizes.every((size) => size <= longest), `${sizes}`);
      const files = Object.fromEntries([1, 2, 3].map((i) => {
        const decision = sizes.slice(i * 3 - 3, i * 3).map((size, j) => `Use way ${i}${j} `.padEnd(size, 'x'));
        return [`p/.seamless/handoffs/2026-03-0${i}-p${i}.md`, { ...earlier, task: `p${i}`, lists: { ...about('payment'), decision } }];
      }));
      const session = await sessionWith(files);
      return told(await session.write(newFile(session), handoff(fresh)));
    };
    const limit = 3000 - '\n99 more similar tasks do not fit here.'.length;
    const room = limit - (await hintWith(0)).length;
    const [full, over] = await Promise.all([hintWith(room), hintWith(room + 1)]);
    assert.equal(full.length, limit);
    assert.equal(named(full).length, 3);
    assert.equal(named(over).length, 2);
    assert.ok(over.endsWith(`\n1 more similar task does not fit here.\n${FOOT}`), over);
  });

  test('comes from one of two hooks that run at once', async () => {
    for (let round = 0; round < 8; round++) {
      const session = await sessionWith({ [EARLIER]: earlier });
      // Filled before, so that whichever hook is first can compare.
      silent(await session.write(newFile(session, 'unlike'), handoff({ task: 'unlike', lists: about('garden') })));
      const file = put(newFile(session), handoff(fresh));
      const said = (await Promise.all([session.edited(file), session.edited(file)])).map(told);
      assert.deepEqual(said.map((text) => named(text).length).sort(), [0, 1], said.join('\n---\n'));
    }
  });

  test('comes while another process fills vectors', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    // The earlier task has its vectors; then somebody else takes the lease.
    silent(await session.write(newFile(session, 'unlike'), handoff({ task: 'unlike', lists: about('garden') })));
    holdVectors(session);
    const file = newFile(session);
    const result = await session.write(file, handoff(fresh));
    assert.deepEqual(named(told(result)), ['refunds']);
    assert.ok(result.ms < 5000);
    const missing = 'SELECT 1 FROM sentence WHERE hash NOT IN (SELECT hash FROM vector)';
    assert.ok(session.database((db) => all(db, missing)).length > 0, 'the vectors are left to the other one');
  });
});

describe('of two hooks on different states of a file, the one with the older state says nothing', () => {
  const waiting = (word: string): Partial<Lists> => ({ ...about('payment'), work: [`Add retries with exponential backoff for each failed payment job, then wait for ${word}.`] });
  /** A session with a hook that has read the state `older` and waits for the vectors of its sentences. */
  async function begun(older: Written) {
    const session = await sessionWith({ [EARLIER]: earlier });
    silent(await session.write(newFile(session, 'unlike'), handoff({ task: 'unlike', lists: about('garden') })));
    holdVectors(session);
    const model = join(session.dataDir, 'model');
    const until = async (word: string): Promise<void> => {
      while (!existsSync(join(model, `${word}-awaited`))) await sleep(10);
    };
    const file = newFile(session);
    const first = session.write(file, handoff(older));
    await until('first');
    return { session, file, first, until, release: (word: string) => put(join(model, word), '') };
  }

  test('when the file goes on with an earlier task by now', async () => {
    const { session, file, first, release } = await begun({ task: 'payments', lists: waiting('first') });
    silent(await session.write(join(session.dir, `${day(1)}-charges.md`), handoff({ ...earlier, task: 'charges', date: day(1), status: 'frozen' })));
    silent(await session.write(file, handoff({ ...fresh, task: 'charges', previous: `${day(1)}-charges.md` })));
    release('first');
    silent(await first);
    assert.deepEqual(session.marks(file), [0, 0, 0]);
  });

  test('when it ends last', async () => {
    const { work } = waiting('first');
    const { session, file, first, release } = await begun({ task: 'payments', lists: { work: work! } });
    assert.deepEqual(named(told(await session.write(file, handoff({ ...fresh, task: 'charges' })))), ['refunds']);
    release('first');
    silent(await first);
    assert.deepEqual(session.marks(file), [1, 0, 0]);
  });

  test('when it ends first', async () => {
    const { work } = waiting('first');
    const { session, file, first, until, release } = await begun({ task: 'payments', lists: { work: work! } });
    const second = session.write(file, handoff({ task: 'charges', lists: waiting('second') }));
    await until('second');
    release('first');
    silent(await first);
    assert.deepEqual(session.marks(file), [0, 0, 0]);
    release('second');
    assert.deepEqual(named(told(await second)), ['refunds']);
    assert.deepEqual(session.marks(file), [1, 0, 0]);
  });
});

describe('the notes', () => {
  test('come once each, the hint before them', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = newFile(session);
    const flawed: Written = { ...fresh, ticket: 'ABC-1', lists: { ...about('payment'), setting: ['See ABC-2 in /etc/app/x since 2026-03-04.'] } };
    const [hint, note, ...more] = told(await session.write(file, handoff(flawed))).split('\n\n');
    assert.ok(hint!.startsWith(HEAD) && hint!.endsWith(FOOT));
    assert.match(note!, /^seamless: the sentence lists of \S+ need a correction\. setting 1 has a date, an absolute path, a ticket key: "See /);
    assert.deepEqual(more, []);
    assert.deepEqual(session.marks(file), [1, 1, 0]);
    silent(await session.write(file, handoff({ ...flawed, body: 'More.' })));
    assert.match(told(await session.write(file, handoff({ ...flawed, status: 'done' }))), /^seamless: \S+ is done and has no finding and no decision\. [^\n]+$/);
    assert.deepEqual(session.marks(file), [1, 1, 1]);
    silent(await session.write(file, handoff(flawed)));
    silent(await session.write(file, handoff({ ...flawed, status: 'dropped' })));
  });

  test('do not need the model, and no hook but the one after an edit makes them', async () => {
    const session = new Session(plugin);
    const file = put(newFile(session), handoff({ task: 'payments' }));
    silent(await session.shell(`ls ${session.dir}`));
    await session.start();
    assert.deepEqual(session.marks(file), [0, 0, 0]);
    assert.match(told(await session.edited(file)), /Missing: subject, need, work\./);
  });

  test('on the outcome come when a file becomes closed, not for one that was', async () => {
    const session = new Session(plugin);
    const old = join(session.dir, '2026-03-04-a.md');
    const closed: Written = { date: '2026-03-04', status: 'done', lists: about('payment') };
    put(old, handoff(closed));
    session.database((db) => catchUp(db, [session.dir], Infinity));
    silent(await session.write(old, handoff({ ...closed, body: 'A typo less.' })));
    silent(await session.write(old, handoff({ ...closed, status: 'active' })));
    assert.match(told(await session.write(old, handoff({ ...closed, status: 'dropped' }))), /is dropped and has no finding/);
    // Stored by a catch-up that was faster than the hook.
    const recent = put(newFile(session), handoff({ status: 'done', lists: about('payment') }));
    silent(await session.shell(`ls ${session.dir}`));
    assert.match(told(await session.edited(recent)), /is done and has no finding/);
    silent(await session.write(newFile(session, 'b'), handoff({ status: 'done', lists: { decision: ['Use a key for each payment and no table.'] } })));
  });

  test('do not come for a file with key points and no lists, which was written before there were lists', async () => {
    const session = new Session(plugin);
    const file = newFile(session);
    const old: Written = { task: 'payments', keyPoints: ['The provider keeps idempotency keys for one day.'] };
    silent(await session.write(file, handoff(old)));
    silent(await session.write(file, handoff({ ...old, status: 'done' })));
    assert.deepEqual(session.marks(file), [0, 0, 0]);
    const { subject } = about('payment');
    assert.match(told(await session.write(file, handoff({ ...old, lists: { subject: subject! } }))), /Missing: need, work\./);
  });

  test('stay due when a file is stored again, and go to one of two hooks', async () => {
    const session = new Session(plugin);
    const file = put(newFile(session), handoff({}));
    const said = (await Promise.all([session.edited(file), session.edited(file)])).map(told);
    assert.deepEqual(said.map((text) => text !== '').sort(), [false, true]);
  });
});

describe('when something breaks', () => {
  for (const [word, least] of [['hang', 3000], ['crash', 0]] as const) {
    test(`a worker that ends in "${word}": the file is stored, the note is said, the hint stays due`, async () => {
      const session = await sessionWith({ [EARLIER]: earlier });
      const file = newFile(session);
      const work = [`Add the ${word} to the worker on 2026-03-04 at last.`];
      const result = await session.write(file, handoff({ ...fresh, lists: { ...about('payment'), work } }));
      assert.match(told(result), /^seamless: the sentence lists .* has a date/);
      assert.ok(result.ms >= least && result.ms < 5000, `${result.ms} ms`);
      assert.deepEqual(session.marks(file), [0, 1, 0]);
      assert.deepEqual(named(told(await session.write(file, handoff(fresh)))), ['refunds']);
    });
  }

  test('a database that is locked after the file was stored: silence, and everything stays due', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = newFile(session);
    const flawed = handoff({ ...fresh, lists: { ...about('payment'), work: ['Add a slow job to the worker on 2026-03-04 at last.'] } });
    const hook = session.write(file, flawed);
    const db = openDatabase(session.settings);
    while (all(db, 'SELECT 1 FROM handoff WHERE path = ?', file).length === 0) await sleep(20);
    while (all(db, 'SELECT 1 FROM lease').length === 0) await sleep(20);
    db.exec('BEGIN IMMEDIATE');
    const result = await hook;
    db.exec('ROLLBACK');
    db.close();
    silent(result);
    assert.ok(result.ms < 5000, `${result.ms} ms`);
    assert.deepEqual(session.marks(file), [0, 0, 0]);
  });

  test('an error while comparing: the note is said, the hint stays due', async () => {
    const session = await sessionWith({ [EARLIER]: earlier, 'q/.seamless/handoffs/a.md': earlier });
    const spoil = (value: string) => session.database((db) => db.prepare("UPDATE handoff SET tags = ? WHERE file = 'a.md'").run(value));
    spoil('{');
    const file = newFile(session);
    const flawed: Written = { ...fresh, lists: { ...about('payment'), setting: ['Go.'] } };
    assert.match(told(await session.write(file, handoff(flawed))), /^seamless: the sentence lists .* setting 1 has 1 word: "Go\."\./);
    assert.deepEqual(session.marks(file), [0, 1, 0]);
    assert.match(readFileSync(join(session.dataDir, 'seamless.log'), 'utf8'), /SyntaxError/);
    spoil('[]');
    assert.ok(named(told(await session.edited(file))).includes('refunds'));
  });

  test('a model that cannot be looked at: the file is stored, the hint waits', { skip: process.getuid?.() === 0 && 'root may read anything' }, async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const model = join(session.dataDir, 'model');
    chmodSync(model, 0);
    const file = newFile(session);
    silent(await session.write(file, handoff(fresh)));
    chmodSync(model, 0o700);
    assert.deepEqual(session.marks(file), [0, 0, 0]);
  });

  test('a deadline that has passed: the file is stored, nothing is compared', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = put(newFile(session), handoff(fresh));
    const event = { tool_name: 'Write', tool_input: { file_path: file }, cwd: session.project };
    assert.deepEqual(await afterTool(event, session.settings, Date.now() - 1), {});
    assert.deepEqual(session.marks(file), [0, 0, 0]);
  });

  test('too little time left for the comparison: it waits, also with all vectors there', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = newFile(session);
    assert.notEqual(told(await session.write(file, handoff(fresh))), '');
    const { settings } = session;
    const db = openDatabase(settings);
    const compare = (deadline: number) => compareNewTask(db, settings, resolveScope(settings), file, deadline);
    assert.equal(await compare(Date.now()), undefined);
    assert.ok((await compare(Infinity))?.hint);
    db.close();
  });

  test('a file that is gone again: silence', async () => {
    const session = await sessionWith({ [EARLIER]: earlier });
    const file = put(newFile(session), handoff(fresh));
    rmSync(file);
    silent(await session.edited(file));
  });
});

test('today and yesterday go by the clock of the machine', () => {
  const at = new Date(2026, 2, 1, 0, 5);
  assert.deepEqual(['2026-03-02', '2026-03-01', '2026-02-28', '2026-02-27', ''].map((date) => isRecent(date, at)), [false, true, true, false, false]);
});

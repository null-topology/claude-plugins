/** What an edit of a handoff tells the session, through the built hook with a stand-in for the worker. */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterTool } from '../../src/hook/after-tool.ts';
import { isRecent } from '../../src/hook/hint.ts';
import { catchUp } from '../../src/store/sync.ts';
import { all, openDatabase, put } from '../store/support.ts';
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

  test('leaves out standing work, related tasks and the file itself', async () => {
    const text: Written = { ...fresh, related: ['ledger', '2026-03-07-untitled'] };
    const session = await sessionWith({
      [EARLIER]: earlier,
      'p/.seamless/handoffs/2026-03-05-log.md': { ...earlier, task: 'log', date: '2026-03-05', status: 'active', standing: true },
      'p/.seamless/handoffs/2026-03-06-ledger.md': { ...earlier, task: 'ledger', date: '2026-03-06' },
      'p/.seamless/handoffs/2026-03-07-untitled.md': { ...earlier, task: '', date: '2026-03-07' },
      [`p/clone/.seamless/handoffs/${day()}-payments.md`]: text,
      [`q/.seamless/handoffs/${day()}-payments.md`]: text,
    });
    assert.deepEqual(named(told(await session.write(newFile(session), handoff(text)))), ['refunds']);
  });

  test('is silent, and done, when nothing is close enough', async () => {
    const session = await sessionWith({ [EARLIER]: { ...earlier, lists: { need: ['Roses want water before noon in summer.'] } } });
    const file = newFile(session);
    silent(await session.write(file, handoff(fresh)));
    assert.deepEqual(session.marks(file), [1, 0, 0]);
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
    session.database((db) => db.prepare("INSERT INTO lease VALUES ('vectors', 'other', ?)").run(Date.now() + 50_000));
    const file = newFile(session);
    const result = await session.write(file, handoff(fresh));
    assert.deepEqual(named(told(result)), ['refunds']);
    assert.ok(result.ms < 5000);
    const missing = 'SELECT 1 FROM sentence WHERE hash NOT IN (SELECT hash FROM vector)';
    assert.ok(session.database((db) => all(db, missing)).length > 0, 'the vectors are left to the other one');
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

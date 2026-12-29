/** What a session start says, and what a session sees in both the hint and the count. */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { LIMIT_MS } from '../../src/hook/catch-up.ts';
import { sessionStart } from '../../src/hook/session-start.ts';
import { rebuild } from '../../src/store/rebuild.ts';
import { catchUp } from '../../src/store/sync.ts';
import { openDatabase, put } from '../store/support.ts';
import { installPlugin } from './plugin.ts';
import { about, addWorker, day, FIRST_START, handoff, Session, silent, started, told } from './session.ts';

const plugin = addWorker(await installPlugin());

describe('the first start', () => {
  test('is announced once, to the user alone', async () => {
    const session = new Session(plugin);
    silent(await session.start('resume'));
    assert.deepEqual(started(await session.start()), { first: true, user: '', session: undefined });
    silent(await session.start());
    silent(await session.start('clear'));
  });

  test('is left by a session that sees its own project only to the first one that sees all', async () => {
    const session = new Session(plugin, { SEAMLESS_ANCESTORS: '0' });
    silent(await session.start());
    delete session.env['SEAMLESS_ANCESTORS'];
    assert.equal(started(await session.start()).first, true);
    silent(await session.start());
  });

  test('is announced also when a tool call made the database', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    assert.equal(started(await session.start('clear')).first, true);
    silent(await session.start());
  });

  test('is announced by one of two sessions that start at once', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    const firsts = (await Promise.all([session.start(), session.start()])).map((result) => started(result).first);
    assert.deepEqual(firsts.sort(), [false, true]);
  });

  test('is announced after a rebuild only when it was not before', async () => {
    for (const before of [true, false]) {
      const session = new Session(plugin);
      silent(await session.write(join(session.dir, 'a.md')));
      if (before) assert.equal(started(await session.start()).first, true);
      assert.equal((await rebuild(session.settings, 0)).state, 'done');
      assert.equal(started(await session.start()).first, !before);
      silent(await session.start());
    }
  });

  test('waits while the memory cannot work, and when its time is over', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    put(join(session.dataDir, 'rebuilding'), '');
    assert.match(started(await session.start()).user, /^seamless: the handoff memory is not working: /);
    const settings = { ...session.settings };
    assert.deepEqual(await sessionStart({ source: 'resume' }, settings, Date.now() + 5000), {});
    const other = new Session(plugin);
    assert.deepEqual(await sessionStart({ source: 'startup' }, other.settings, Date.now() - 1), {});
    assert.equal(started(await other.start()).first, true);
  });
});

describe('the count', () => {
  test('goes to the user and to the session, below the introduction', async () => {
    const session = new Session(plugin);
    put(join(session.dir, `${day(14)}-a.md`), handoff({ date: day(14) }));
    put(join(session.dir, `${day(13)}-b.md`), handoff({ date: day(13), status: 'frozen' }));
    put(join(session.dir, '2026-01-02-c.md'), '# An older one\n');
    put(join(session.home, '.seamless/handoffs/not-seen.md'), handoff({}));
    const line = 'Unfinished tasks: 2 here, 1 of them untouched for 14 days or more. 1 task here has no valid status.';
    const result = await session.start();
    assert.equal(JSON.parse(result.out).systemMessage, `${FIRST_START}\n${line}`);
    assert.deepEqual(started(result), { first: true, user: line, session: line });
    assert.deepEqual(started(await session.start('clear')), { first: false, user: line, session: line });
  });

  /** What a start says while each look at the clock takes it `step` milliseconds further. */
  async function startWithClock(session: Session, step: number) {
    const original = Date.now;
    let now = original();
    Date.now = () => (now += step);
    try {
      return await sessionStart({ source: 'startup' }, session.settings, now + 20_000);
    } finally {
      Date.now = original;
    }
  }

  test('says so when the catch-up ran out of time', async () => {
    const session = new Session(plugin);
    put(join(session.dir, 'a.md'), handoff({}));
    session.database((db) => catchUp(db, [session.dir], Infinity));
    for (let i = 10; i < 40; i++) put(join(session.dir, `z${i}.md`), handoff({ status: 'done' }));
    const { context } = await startWithClock(session, LIMIT_MS / 10);
    assert.equal(context, 'Unfinished tasks: 1 here. Not all handoffs were read in time.');
  });

  test('waits for the next start when the catch-up meets a lock', async () => {
    const session = new Session(plugin);
    put(join(session.dir, 'a.md'), handoff({}));
    session.database((db) => catchUp(db, [session.dir], Infinity));
    put(join(session.dir, 'b.md'), handoff({ task: 'b' }));
    const db = openDatabase(session.settings);
    db.exec('BEGIN IMMEDIATE');
    // The clock stands still, so that the time cannot be up.
    assert.deepEqual(await startWithClock(session, 0), {});
    db.exec('ROLLBACK');
    db.close();
    assert.deepEqual(started(await session.start()), { first: true, user: 'Unfinished tasks: 2 here.', session: 'Unfinished tasks: 2 here.' });
  });
});

/** Handoff directories below the home of a session that starts in w/p, by name. */
const PLACES = {
  here: 'w/p/.seamless/handoffs',
  below: 'w/p/sub/.seamless/handoffs',
  above: 'w/.seamless/handoffs',
  alike: 'w/p2/.seamless/handoffs',
  elsewhere: 'q/.seamless/handoffs',
  box: 'n/box/notes',
  nextBox: 'n/two/notes',
  agent: 'agent/workspace/handoffs',
} as const;
type Place = keyof typeof PLACES;

interface Seen {
  readonly own: readonly Place[];
  readonly above?: readonly Place[];
}
const NEAR: Seen = { own: ['here', 'below'], above: ['above'] };
const BOX: Seen = { own: ['box'] };

/** Variables by name, a path below the home as ~/..., and what the session then sees as its own and above. */
const SETUPS: readonly (readonly [Record<string, string>, Seen])[] = [
  [{}, NEAR],
  [{ SEAMLESS_HANDOFF_DIR: '~/n/box/notes' }, BOX],
  [{ SEAMLESS_HANDOFF_DIR: '~/n/box/notes', SEAMLESS_SEARCH_ROOT: '~/n' }, { own: ['box', 'nextBox'] }],
  [{ SEAMLESS_HANDOFF_DIR: '~/n/box/notes', SEAMLESS_SEARCH_ROOT: '~/n/box/notes' }, BOX],
  [{ SEAMLESS_HANDOFF_DIR: '~/n/box/notes', SEAMLESS_SEARCH_ROOT: '~/n/two' }, BOX],
  [{ SEAMLESS_HANDOFF_DIR: '~/n/box/notes', AGENT_WORKING_DIR: '/agent' }, BOX],
  [{ SEAMLESS_SEARCH_ROOT: '~/n' }, NEAR],
  [{ AGENT_WORKING_DIR: '/agent' }, { own: ['agent', 'here', 'below'], above: ['above'] }],
];

describe('what a session does not see changes neither hint nor count', () => {
  /** A session in w/p with one open task and one without a status in each of `places`. */
  function world(places: readonly Place[], env: Record<string, string>): Session {
    const session = new Session(plugin, { SEAMLESS_DATA_DIR: '~/data' });
    const absolute = (value: string): string => value.replace(/^\/agent/, join(session.home, 'agent'));
    for (const [name, value] of Object.entries(env)) session.env[name] = absolute(value);
    session.env['CLAUDE_PROJECT_DIR'] = join(session.home, 'w/p');
    const dirs = places.map((place) => join(session.home, PLACES[place]));
    dirs.forEach((dir, i) => {
      const name = places[i]!;
      put(join(dir, `${day(1)}-${name}.md`), handoff({ task: name, date: day(1), lists: { ...about('payment'), decision: [`Use the table of ${name} for each key.`] } }));
      put(join(dir, `2026-01-02-old-${name}.md`), `# Old ${name}\n`);
    });
    session.addModel();
    session.database((db) => {
      catchUp(db, dirs, Infinity);
      db.exec("INSERT INTO meta VALUES ('announced', '1')");
    });
    return session;
  }
  /** Both texts, with the home directory taken out. */
  async function texts(session: Session, writes: Place): Promise<{ count: string; hint: string }> {
    const count = started(await session.start()).user;
    const file = join(session.home, PLACES[writes], `${day()}-new.md`);
    const hint = told(await session.write(file, handoff({ task: 'new', lists: about('payment') })));
    return { count, hint: hint.replaceAll(session.home, '~') };
  }

  for (const ancestors of [undefined, '', '1', '0']) {
    test(`SEAMLESS_ANCESTORS ${ancestors === undefined ? 'unset' : `"${ancestors}"`}`, async () => {
      await Promise.all(SETUPS.map(async ([variables, near]) => {
        const env = ancestors === undefined ? variables : { ...variables, SEAMLESS_ANCESTORS: ancestors };
        const what = JSON.stringify(env);
        const limited = ancestors === '0';
        const above = limited ? [] : (near.above ?? []);
        const all = Object.keys(PLACES) as Place[];
        const other = limited ? [] : all.filter((place) => !near.own.includes(place) && !above.includes(place));
        const { count, hint } = await texts(world(all, env), near.own[0]!);

        const parts = [`${near.own.length} here`, ...(above.length ? [`${above.length} above`] : []), ...(other.length ? [`${other.length} in other projects`] : [])];
        const unclear = near.own.length === 1 ? '1 task here has' : `${near.own.length} tasks here have`;
        assert.equal(count, `Unfinished tasks: ${parts.join('; ')}. ${unclear} no valid status.`, what);

        const group = (places: readonly Place[], heading: (place: Place) => string): void => {
          const shown = places.filter((place) => hint.includes(`\n- ${place}, `));
          assert.equal(shown.length, Math.min(3, places.length), `${what}\n${hint}`);
          for (const place of shown) {
            const upTo = hint.slice(0, hint.indexOf(`\n- ${place}, `));
            assert.equal(upTo.split('\n').findLast((line) => /^(own|above|another project: .*)$/.test(line)), heading(place), `${what}\n${hint}`);
          }
        };
        group(near.own, () => 'own');
        group(above, () => 'above');
        group(other, (place) => `another project: ~/${PLACES[place].replace('/.seamless/handoffs', '')}`);
        assert.equal(hint.match(/^- /gm)?.length, Math.min(3, near.own.length) + above.length + Math.min(3, other.length), what);

        if (limited) assert.deepEqual(await texts(world(near.own, env), near.own[0]!), { count, hint }, what);
      }));
    });
  }
});

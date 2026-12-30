import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DIMENSIONS, GROUPS, type Group, type Lists } from '../../src/contract.ts';
import { resolveScope, type Scope } from '../../src/scope.ts';
import { readSettings, type Environment } from '../../src/settings.ts';
import { rankSearch, rankSimilar, type Query, type Ranked } from '../../src/search/rank.ts';
import { visibleTasks } from '../../src/search/tasks.ts';
import { readWords, scoreWords } from '../../src/search/words.ts';
import type { DatabaseSync } from '../../src/store/sqlite.ts';
import { addHandoff, addVector, memoryDatabase, type FixtureHandoff } from '../fixtures.ts';

const H = '/.seamless/handoffs';
const scopeOf = (env: Environment = {}, start = '/h/u/p'): Scope => resolveScope(readSettings({ HOME: '/h/u', ...env }, start));
const all = () => true;
const OWN = `/h/u/p${H}`;

const padded = (...values: number[]): number[] => [...values, ...new Array<number>(DIMENSIONS - values.length).fill(0)];
const unit = (...values: number[]): Float32Array => {
  const length = Math.hypot(...values);
  return Float32Array.from(padded(...values), (value) => value / length);
};
/** A direction whose cosine with `unit(1)` is `cosine`. */
const at = (cosine: number): number[] => padded(cosine, Math.sqrt(1 - cosine * cosine));

const names = (ranked: ReadonlyMap<Group, readonly Ranked[]>, group: Group = 'own') =>
  (ranked.get(group) ?? []).map((hit) => hit.file.file.slice(11, -3));

function similar(db: DatabaseSync, query: Query, scope = scopeOf()) {
  return rankSimilar(db, visibleTasks(db, scope, all), query);
}

/** Repeatable numbers from 0 to 1. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe('words', () => {
  const next = random(7);
  const vocabulary = ['worker', 'workers', 'retry', 'queue', 'payment', 'cache', 'index', 'migrating', 'the', 'refund'];
  const text = (length: number) => Array.from({ length }, () => vocabulary[Math.floor(next() ** 2 * vocabulary.length)]).join(' ');
  const handoffs: FixtureHandoff[] = Array.from({ length: 60 }, (_, i) => ({
    path: `${i % 3 === 0 ? OWN : `/h/u/q${H}`}/2026-01-01-n${i}.md`,
    title: text(3),
    body: text(Math.floor(next() * 400)),
    lists: { need: [text(12)], work: [text(1 + Math.floor(next() * 20))] },
  }));

  for (const table of ['page', 'brief'] as const) {
    test(`${table}: the scores are those of bm25 in an index of the asked files alone`, () => {
      const whole = memoryDatabase();
      const ids = new Map(handoffs.map((handoff) => [handoff.path, addHandoff(whole, handoff)]));
      // As the store does with a file that changed: bm25() keeps counting the deleted rows.
      const gone = addHandoff(whole, { path: '/h/u/z/gone.md', body: text(9000), lists: { need: [text(3000)] } });
      for (const name of ['page', 'brief']) whole.prepare(`DELETE FROM ${name} WHERE rowid = ?`).run(gone);

      const alone = memoryDatabase();
      const own = handoffs.filter(({ path }) => path.startsWith(OWN));
      const expected = new Map<number, number>();
      const pathOf = new Map(own.map((handoff) => [addHandoff(alone, handoff), handoff.path]));
      const rows = alone.prepare(`SELECT rowid AS id, bm25(${table}) AS score FROM ${table} WHERE ${table} MATCH ?`)
        .all('"workers" OR "worker" OR "retry" OR "cache" OR "refund" OR "absent"') as unknown as { id: number; score: number }[];
      for (const { id, score } of rows) expected.set(ids.get(pathOf.get(id)!)!, -score);

      const index = readWords(whole, table, 'Workers worker RETRY, cache-refund absent worker');
      const scores = scoreWords(index, own.map(({ path }) => ids.get(path)!));
      assert.ok(expected.size > 5);
      assert.deepEqual([...scores.keys()].sort(), [...expected.keys()].sort());
      for (const [id, score] of scores) assert.ok(Math.abs(score - expected.get(id)!) < 1e-9, `${score} ${expected.get(id)}`);
    });
  }
});

describe('rankSimilar by words', () => {
  test('orders by words, takes all four labels, and leaves out what shares no word', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `${OWN}/2026-01-01-one.md`, lists: { work: ['Add retries to a worker.'] } });
    addHandoff(db, { path: `${OWN}/2026-01-02-two.md`, lists: { work: ['Add retries to a payment worker.'], setting: ['Involves Go.'] } });
    addHandoff(db, { path: `${OWN}/2026-01-03-none.md`, lists: { work: ['Draw icons.'] } });
    addHandoff(db, { path: `${OWN}/2026-01-04-old.md`, title: 'Kafka', keyPoints: ['kafka lag'], body: 'worker payment retries' });
    for (const day of [5, 6, 7]) addHandoff(db, { path: `${OWN}/2026-01-0${day}-filler${day}.md`, lists: { work: ['Paint walls.'] } });
    const ranked = similar(db, { lists: { work: ['Fix payment retries in a worker.'] } });
    assert.deepEqual(names(ranked), ['two', 'one']);
    assert.equal(ranked.get('own')?.[0]?.closeness, undefined);
    assert.deepEqual(names(similar(db, { lists: { setting: ['Involves Kafka.'] } })), ['old', 'two']);
    assert.deepEqual(names(similar(db, { lists: { finding: ['Kafka'], decision: ['Kafka'] } })), []);
  });

  test('ties go to the newer date, then the path', () => {
    const db = memoryDatabase();
    for (const file of ['2026-01-01-c', '2026-01-02-b', '2026-01-02-a', '2026-01-01-d']) {
      addHandoff(db, { path: `${OWN}/${file}.md`, lists: { work: ['Move a queue.'] } });
    }
    assert.deepEqual(names(similar(db, { lists: { work: ['queue'] } })), ['a', 'b', 'c', 'd']);
  });

  test('ties go the same way across directories and tasks, in whatever order the tasks come', () => {
    const db = memoryDatabase();
    const add = (project: string, file: string, task = '') =>
      addHandoff(db, { path: `${project}${H}/${file}.md`, task, lists: { work: ['Move a queue.'] } });
    add('/h/u/s', '2026-01-02-a');
    add('/h/u/q', '2026-01-02-b');
    add('/h/u/q', '2026-01-03-c');
    add('/h/u/r', '2026-01-01-d', 'd');
    add('/h/u/r', '2026-01-02-d', 'd');
    const tasks = visibleTasks(db, scopeOf(), all);
    for (const given of [tasks, [...tasks].reverse()]) {
      const hits = rankSimilar(db, given, { lists: { work: ['queue'] } }).get('other')!;
      assert.deepEqual(hits.map(({ file }) => file.path.replace(H, '').slice(5, -3)), [
        'q/2026-01-03-c', 'q/2026-01-02-b', 'r/2026-01-02-d', 's/2026-01-02-a',
      ]);
    }
  });

  test('the subject counts by words', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `${OWN}/2026-01-01-a.md`, lists: { need: ['A payment is lost.'] } });
    assert.deepEqual(names(similar(db, { lists: { subject: ['Payments.'], need: ['Nothing alike.'] } })), ['a']);
  });

  test('a query has at most 120 different words of three or more characters', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `${OWN}/2026-01-01-a.md`, lists: { need: ['ab abc target'] } });
    const found = (text: string) => names(similar(db, { lists: { need: [text] } })).length === 1;
    const others = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(' ');
    assert.ok(found(`${others(119)} target`));
    assert.ok(!found(`${others(120)} target`));
    assert.ok(found(`${others(119)} Word1 WORD2 is it target`), 'a word counts once, a shorter one not at all');
    assert.ok(found('abc'));
    assert.ok(!found('ab'));
  });

  test('odd queries neither throw nor return everything', () => {
    const db = memoryDatabase();
    for (let i = 1; i < 6; i++) addHandoff(db, { path: `${OWN}/2026-01-0${i}-n${i}.md`, title: 'word', lists: { work: ['Move a queue behind the wall.'] } });
    addHandoff(db, { path: `${OWN}/2026-01-07-target.md`, title: 'target', body: 'unique', lists: { work: ['Tune a unique target.'] } });
    const tasks = visibleTasks(db, scopeOf(), all);
    const count = (text: string, vector?: Float32Array) => [
      rankSimilar(db, tasks, { lists: { work: [text] }, ...(vector && { vectors: new Map([[text, vector]]) }) }).get('own')?.length ?? 0,
      rankSearch(db, tasks, text, vector).get('own')?.length ?? 0,
    ];
    for (const text of ['', '   ', '"', '""', '*', '(', 'a b', 'is it up', 'a* OR (', '-', '^', '\0', '\u{1f600}', '\ud800', '; DROP TABLE handoff']) {
      assert.deepEqual(count(text), [0, 0], JSON.stringify(text));
    }
    for (const text of ['"unique', 'unique*', 'unique AND', 'NOT unique', 'title: unique', '{title body}: unique', 'NEAR(unique, 2)', "unique'); --", '^unique + "']) {
      assert.deepEqual(count(text), [1, 1], text);
    }
    const thousands = Array.from({ length: 5000 }, (_, i) => `word${i}`).join(' ');
    assert.deepEqual(count(thousands), [0, 0]);
    assert.deepEqual(count(`unique ${thousands}`), [1, 1]);
    assert.deepEqual(count(`${thousands} unique`), [0, 0]);
    addVector(db, 'Tune a unique target.', at(0.5));
    assert.deepEqual(count(' ?! ', unit(1)), [0, 0]);
    assert.deepEqual(rankSimilar(db, tasks, { lists: {} }), new Map());
    assert.deepEqual(rankSimilar(db, [], { lists: { work: ['unique'] } }), new Map());
  });
});

describe('rankSimilar by words and meaning', () => {
  const need = 'Alpha is lost.';
  const work = 'Repair the beta.';
  const lists: Partial<Lists> = { need: [need], work: [work], setting: ['Involves gamma.'] };

  test('closeness is the mean over the sentences of the best match, setting left out', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `${OWN}/2026-01-01-a.md`, lists: { subject: ['s1'], finding: ['s2'], decision: ['s3'] } });
    addVector(db, 's1', padded(1));
    addVector(db, 's2', padded(0, 1));
    addVector(db, 's3', padded(0, 0, 1));
    const vectors = new Map([[need, unit(0.6, 0.8)], [work, unit(0, 0, 1)], ['Involves gamma.', unit(0, 0, 0, 1)]]);
    const [hit] = similar(db, { lists, vectors }).get('own') ?? [];
    assert.ok(Math.abs(hit!.closeness! - 0.9) < 1e-6);
    vectors.delete('Involves gamma.');
    assert.ok(Math.abs(similar(db, { lists, vectors }).get('own')![0]!.closeness! - 0.9) < 1e-6);
    vectors.set('Gamma.', unit(0.3, 0, 0, Math.sqrt(0.91)));
    const withSubject = similar(db, { lists: { ...lists, subject: ['Gamma.'] }, vectors }).get('own')![0]!;
    assert.ok(Math.abs(withSubject.closeness! - 0.7) < 1e-6, 'the subject counts as the others do');
  });

  test('a file of which one sentence has no vector counts as one without', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `${OWN}/2026-01-01-a.md`, lists: { need: ['s1 alpha', 's2'] } });
    addHandoff(db, { path: `${OWN}/2026-01-02-b.md`, lists: { need: ['s1', 's3'] } });
    addVector(db, 's1 alpha', padded(1));
    addVector(db, 's1', padded(1));
    const query = { lists: { need: ['Alpha'] }, vectors: new Map([['Alpha', unit(1)]]) };
    const [hit, ...more] = similar(db, query).get('own')!;
    assert.deepEqual([hit?.task.name, hit?.closeness, hit?.closest, more.length], ['2026-01-01-a', undefined, undefined, 0]);
    addVector(db, 's2', padded(0, 1));
    assert.ok(Math.abs(similar(db, query).get('own')![0]!.closeness! - 1) < 1e-6);
  });

  test('without a vector for every sentence only words count', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `${OWN}/2026-01-01-a.md`, lists: { subject: ['s1'] } });
    addVector(db, 's1', padded(1));
    assert.deepEqual(names(similar(db, { lists, vectors: new Map([[need, unit(1)]]) })), []);
  });

  /** Adds a file whose place in the order by words is set by `words`, by meaning by `cosine`. */
  const place = (db: DatabaseSync, name: string, day: number, words: number, cosine: number | undefined) => {
    const text = `${'alpha '.repeat(words)}${'filler '.repeat(9 - words)}${name}`;
    addHandoff(db, { path: `${OWN}/2026-01-0${day}-${name}.md`, lists: { need: [text] } });
    if (cosine !== undefined) addVector(db, text, at(cosine));
  };

  test('a file without vectors takes its rank by words twice', () => {
    const db = memoryDatabase();
    place(db, 'w0', 1, 5, 0.7);
    place(db, 'none', 2, 4, undefined);
    place(db, 'w2', 3, 3, 0.8);
    place(db, 'w3', 4, 2, 0.9);
    // More files, or a word in most of them would weigh nothing.
    for (const day of [5, 6, 7, 8, 9]) place(db, `f${day}`, day, 0, day / 100);
    // 1/10 + 1/12, 2/11, 1/13 + 1/10, 1/12 + 1/11: one rank more or less for `none` changes its place.
    const ranked = names(similar(db, { lists: { need: ['Alpha'] }, vectors: new Map([['Alpha', unit(1)]]) }));
    assert.deepEqual(ranked.slice(0, 4), ['w0', 'none', 'w3', 'w2']);
  });

  test('both orders are joined by 1 / (10 + rank)', () => {
    const db = memoryDatabase();
    const add = place.bind(undefined, db);
    // Order by words: w0 w1 w2 w3, then w4 without a hit. By meaning: w4 w3 w1 w0.
    add('w0', 1, 5, 0.1);
    add('w1', 2, 4, 0.2);
    add('w2', 3, 3, undefined);
    add('w3', 4, 2, 0.8);
    add('w4', 5, 0, 0.9);
    addHandoff(db, { path: `${OWN}/2026-01-06-neither.md`, lists: { need: ['Paint.'] } });
    const sum = (a: number, b: number) => 1 / (10 + a) + 1 / (10 + b);
    // The file with neither still has the first rank after the hits, as the newest.
    const expected = Object.entries({ w0: sum(0, 3), w1: sum(1, 2), w2: sum(2, 2), w3: sum(3, 1), w4: sum(5, 0) })
      .sort((a, b) => b[1] - a[1]).map(([name]) => name);
    const query = { lists: { need: ['Alpha'] }, vectors: new Map([['Alpha', unit(1)]]) };
    assert.deepEqual(names(similar(db, query)), expected);
  });

  test('a task stands where its best file stands and has the closeness of its closest', () => {
    const db = memoryDatabase();
    const add = (file: string, task: string, text: string, cosine: number) => {
      addHandoff(db, { path: `${OWN}/${file}.md`, task, lists: { need: [text] } });
      addVector(db, text, at(cosine));
    };
    add('2026-01-01-old', 'a', 'alpha alpha alpha', 0.7);
    add('2026-01-03-new', 'a', 'other text here', 0.9);
    add('2026-01-02-far', 'b', 'alpha text and much more of it', 0.2);
    for (const day of [4, 5, 6]) add(`2026-01-0${day}-c${day}`, `c${day}`, `paint ${day}`, 0);
    const ranked = similar(db, { lists: { need: ['Alpha'] }, vectors: new Map([['Alpha', unit(1)]]) }).get('own')!;
    assert.equal(ranked.length, 5);
    assert.equal(ranked[0]?.file.file, '2026-01-01-old.md');
    assert.equal(ranked[0]?.closest?.file, '2026-01-03-new.md');
    assert.equal(ranked[0]?.task.files[0]?.file, '2026-01-03-new.md');
    assert.ok(Math.abs(ranked[0]!.closeness! - 0.9) < 1e-6);
    assert.equal(ranked[1]?.closest, ranked[1]?.file);
  });

  test('a vector of another model or of a wrong size does not count', () => {
    const db = memoryDatabase();
    addHandoff(db, { path: `${OWN}/2026-01-01-a.md`, lists: { need: ['s1', 's2'] } });
    addVector(db, 's1', padded(1));
    addVector(db, 's2', padded(1));
    db.exec("UPDATE vector SET model = 'other' WHERE rowid = 1; UPDATE vector SET value = x'00' WHERE rowid = 2");
    assert.deepEqual(names(similar(db, { lists: { need: ['x'] }, vectors: new Map([['x', unit(1)]]) })), []);
  });
});

describe('rankSearch', () => {
  const db = memoryDatabase();
  addHandoff(db, { path: `${OWN}/2026-01-01-a.md`, task: 'a', body: 'The zebra is in the body.' });
  addHandoff(db, { path: `${OWN}/2026-01-02-a.md`, task: 'a', body: 'zebra zebra zebra' });
  addHandoff(db, { path: `${OWN}/2026-01-03-b.md`, title: 'Zebra', lists: { need: ['A striped horse is lost.'] } });
  addHandoff(db, { path: `${OWN}/2026-01-04-c.md`, title: 'Lion' });
  addVector(db, 'A striped horse is lost.', at(0.9));
  const tasks = visibleTasks(db, scopeOf(), all);

  test('finds words of the body and the title, and by meaning with the query as one sentence', () => {
    assert.deepEqual(rankSearch(db, tasks, 'zebra', undefined).get('own')?.map((hit) => hit.task.name).sort(), ['2026-01-03-b', 'a']);
    const byMeaning = rankSearch(db, tasks, 'pferd', unit(1)).get('own')!;
    assert.deepEqual(byMeaning.map((hit) => hit.task.name), ['2026-01-03-b']);
    assert.ok(Math.abs(byMeaning[0]!.closeness! - 0.9) < 1e-6);
  });

  test('looks only at files that pass', () => {
    const ranked = rankSearch(db, tasks, 'zebra', undefined, (file) => file.date === '2026-01-01').get('own')!;
    assert.deepEqual(ranked.map((hit) => hit.file.file), ['2026-01-01-a.md']);
    assert.deepEqual(rankSearch(db, tasks, 'zebra', undefined, () => false), new Map());
  });
});

describe('rankSearch leaves out what hardly matches', () => {
  /** Handoffs named n0, n1 ... by their bodies, each with its cosine to `unit(1)` or without a vector. */
  function library(...files: readonly (readonly [body: string, cosine?: number])[]): DatabaseSync {
    const db = memoryDatabase();
    files.forEach(([body, cosine], i) => {
      const lists = cosine === undefined ? {} : { need: [`sentence${i}`] };
      addHandoff(db, { path: `${OWN}/2026-01-${10 + i}-n${i}.md`, body, lists });
      if (cosine !== undefined) addVector(db, `sentence${i}`, at(cosine));
    });
    return db;
  }
  const find = (db: DatabaseSync, query: string, model: 'model' | 'no model' = 'model') =>
    names(rankSearch(db, visibleTasks(db, scopeOf(), all), query, model === 'model' ? unit(1) : undefined)).sort();
  const filler = (count: number, body = 'with the and for', cosine = 0.7) =>
    Array.from({ length: count }, () => [body, cosine] as const);

  test('a query about nothing that is stored finds nothing, also when common words are shared', () => {
    assert.deepEqual(find(library(...filler(20)), 'bread with rye and for the oven'), []);
    assert.deepEqual(find(library(...filler(20)), 'bread with rye and for the oven', 'no model'), []);
  });

  test('by meaning a file counts from 0.82 on, and not far behind the closest', () => {
    assert.deepEqual(find(library(['x', 0.83], ['x', 0.81]), 'lost charge'), ['n0']);
    assert.deepEqual(find(library(['x', 0.95], ['x', 0.91], ['x', 0.89]), 'lost charge'), ['n0', 'n1']);
  });

  test('a file with nearly all that the query says counts whatever its closeness, one with a part of it does not', () => {
    const db = library(['the worker loses a charge', 0.6], ['the worker loses a charge'], ['a worker', 0.6], ['a worker'], ...filler(20));
    assert.deepEqual(find(db, 'the worker loses the charge'), ['n0', 'n1']);
  });

  test('without the model the half of the words that says more is enough', () => {
    const db = library(['the worker loses a charge'], ['a charge is lost by some worker'], ['the shop'], ...filler(20));
    assert.deepEqual(find(db, 'the worker loses charge', 'no model'), ['n0', 'n1']);
  });

  test('the same holds with the model in a group where no file has a vector', () => {
    const old = Array.from({ length: 20 }, () => ['with the and for'] as const);
    assert.deepEqual(find(library(['the worker loses a charge'], ['a charge is lost by some worker'], ['the shop'], ...old), 'the worker loses charge'), ['n0', 'n1']);
  });

  test('a file with a vector beside files without one hides none of them', () => {
    const old = [['we chose a roofer for the boathouse'], ...Array.from({ length: 8 }, () => ['done, nothing is left'] as const)] as const;
    for (const query of ['boathouse roofer', 'roofer chosen for the boathouse', 'which firm did we choose for the boathouse']) {
      assert.deepEqual(find(library(...old), query), ['n0'], query);
      assert.deepEqual(find(library(...old, ['a greeting', 0.7]), query), ['n0'], query);
    }
  });

  test('with the model a file without a vector needs a quarter of what the query says', () => {
    const old = Array.from({ length: 20 }, () => ['with the and for'] as const);
    for (const db of [library(['a loaf'], ...old), library(['a loaf'], ...old, ['x', 0.7])]) {
      assert.deepEqual(find(db, 'a loaf of bread with rye flour from the oven'), []);
      assert.deepEqual(find(db, 'a loaf of bread with rye flour from the oven', 'no model'), ['n0']);
      assert.deepEqual(find(db, 'a loaf of bread'), ['n0']);
    }
  });

  test('a word that every file has is still found when the query says nothing else', () => {
    assert.equal(find(library(...filler(12, 'payment')), 'payment').length, 12);
  });

  test('a single name is looked up as it stands, and by meaning only when no file has it', () => {
    const db = library(
      ['reads checkout_url twice', 0.6], ['the url of a checkout', 0.95], ['host 10.20.0.7 is down', 0.6], ['7 of 10 hosts, 20 more', 0.95],
      ...filler(20),
    );
    assert.deepEqual(find(db, 'checkout_url'), ['n0']);
    assert.deepEqual(find(db, '`checkout_url`,'), ['n0']);
    assert.deepEqual(find(db, 'checkout-url', 'no model'), ['n0']);
    assert.deepEqual(find(db, '10.20.0.7'), ['n2']);
    assert.deepEqual(find(db, 'refund_url'), ['n1', 'n3']);
  });

  test('a name of many parts is not answered by a file that has the parts alone', () => {
    const parts = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'omicron', 'rho', 'sigma', 'tau', 'omega'];
    const db = library([`reads ${parts.join('_')}`, 0.6], [[...parts].reverse().join(' '), 0.95], ...filler(20));
    assert.deepEqual(find(db, parts.join('_')), ['n0']);
    assert.deepEqual(find(db, parts.join('_'), 'no model'), ['n0']);
  });

  test('a file exactly at the least part of the words is an answer', () => {
    // Equal weights: three of five words, then nine of ten.
    const few = library(['alpha beta gamma delta epsilon'], ['alpha beta gamma'], ['delta epsilon'], ...filler(8));
    assert.deepEqual(find(few, 'alpha beta gamma delta epsilon', 'no model'), ['n0', 'n1']);
    const numbers = Array.from({ length: 10 }, (_, i) => `${100 + i}`);
    const most = library([numbers.slice(0, 9).join(' '), 0], [numbers[9]!, 0], ['x', 0]);
    assert.deepEqual(find(most, numbers.join(' ')), ['n0']);
  });

  test('an apostrophe makes no name', () => {
    const db = library(['the worker does not lose charges', 0.6], ['x', 0.6], ...filler(20));
    assert.deepEqual(find(db, "worker's charges"), ['n0']);
  });
});

describe('what a session cannot see', () => {
  const dirs = [
    `/h/u/p/s${H}`, `/h/u/p/s/deep${H}`, `/h/u/p${H}`, `/h/u/p/s2${H}`, '/w/main', '/w/main/x', '/w/keeper',
    '/box/workspace/handoffs',
  ];
  const next = random(3);
  const vocabulary = ['worker', 'retry', 'queue', 'payment', 'cache', 'index', 'token', 'refund', 'lock', 'render'];
  const handoffs = dirs.flatMap((dir) => Array.from({ length: 12 }, (_, i): FixtureHandoff & { cosine: number } => ({
    path: `${dir}/2026-01-${10 + i}-n${i}.md`,
    task: `t${i % 8}`,
    cosine: next(),
    body: Array.from({ length: Math.floor(next() * 90) }, () => vocabulary[Math.floor(next() * 10)]).join(' '),
    lists: { need: [`${dir} ${i} ${Array.from({ length: 6 }, () => vocabulary[Math.floor(next() ** 2 * 10)]).join(' ')}`] },
  })));
  function databaseOf(kept: (dir: string) => boolean) {
    const db = memoryDatabase();
    for (const handoff of handoffs) {
      if (!kept(handoff.path.slice(0, handoff.path.lastIndexOf('/')))) continue;
      addHandoff(db, handoff);
      if (handoff.cosine > 0.3) addVector(db, handoff.lists!.need![0]!, at(handoff.cosine));
    }
    return db;
  }
  const flat = (ranked: ReadonlyMap<Group, readonly Ranked[]>, group: Group) =>
    (ranked.get(group) ?? []).map((hit) => [hit.file.path, hit.task.files.length, hit.closeness]);

  const places: readonly Environment[] = [
    {}, { SEAMLESS_HANDOFF_DIR: '/w/main' }, { SEAMLESS_SEARCH_ROOT: '/w' }, { AGENT_WORKING_DIR: '/box' },
    { SEAMLESS_HANDOFF_DIR: '/w/main', SEAMLESS_SEARCH_ROOT: '/w' },
    { SEAMLESS_HANDOFF_DIR: '/w/main', SEAMLESS_SEARCH_ROOT: '/w/main' },
    { SEAMLESS_HANDOFF_DIR: '/w/main', SEAMLESS_SEARCH_ROOT: '/w/keeper' },
  ];
  test('changes neither order, count nor closeness of a group', () => {
    const whole = databaseOf(() => true);
    const text = 'payment worker retry the queue';
    let compared = 0;
    for (const place of places) {
      for (const ancestors of ['0', undefined, '', '1']) {
        const scope = scopeOf({ ...place, SEAMLESS_ANCESTORS: ancestors }, '/h/u/p/s');
        const tasks = visibleTasks(whole, scope, all);
        for (const vector of [undefined, unit(1)]) {
          const query: Query = { lists: { need: [text] }, ...(vector && { vectors: new Map([[text, vector]]) }) };
          const inWhole = [rankSimilar(whole, tasks, query), rankSearch(whole, tasks, text, vector)];
          for (const group of GROUPS) {
            const seen = new Set(tasks.filter((task) => task.group === group).map((task) => task.dir));
            if (ancestors === '0' && group !== 'own') assert.equal(seen.size, 0);
            const alone = databaseOf((dir) => seen.has(dir));
            const only = visibleTasks(alone, scope, all);
            const inAlone = [rankSimilar(alone, only, query), rankSearch(alone, only, text, vector)];
            for (const i of [0, 1]) {
              assert.deepEqual(flat(inWhole[i]!, group), flat(inAlone[i]!, group), JSON.stringify({ place, ancestors, group, i }));
              compared += flat(inWhole[i]!, group).length;
            }
          }
        }
      }
    }
    assert.ok(compared > 1000);
  });
});
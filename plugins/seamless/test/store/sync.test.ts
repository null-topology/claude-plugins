import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addHandoff, memoryDatabase } from '../fixtures.ts';
import { parseHandoff } from '../../src/store/parse.ts';
import { catchUp, forget, knownDirectories, storeFile } from '../../src/store/sync.ts';
import { all, put, temporary } from './support.ts';

const handoff = (task: string, ...sentences: string[]): string =>
  ['---', `task: ${task}`, 'status: active', 'tags: [one, two]', 'need:', ...sentences.map((s) => `  - ${s}`), '---', '', `# About ${task}`, '', `Body of ${task}.`].join('\n');

const files = (db: Parameters<typeof all>[0]): unknown[] => all(db, 'SELECT file FROM handoff ORDER BY file').map((row) => row['file']);
const hits = (db: Parameters<typeof all>[0], table: 'page' | 'brief', word: string): number =>
  all(db, `SELECT rowid FROM ${table} WHERE ${table} MATCH ?`, `"${word}"`).length;
const far = Infinity;

describe('storeFile', () => {
  test('stores what the fixtures of the other tests build by hand', () => {
    const dir = join(temporary(), 'h');
    const old = '---\nsummary: An older one\nkey_points:\n  - capped\ntags: [x, y]\n---\n# Old title\n';
    const contents = { '2026-03-04-a.md': handoff('a', 'The worker loses a charge.', 'The worker loses a charge.'), '2026-03-05-old.md': old };
    const mine = memoryDatabase();
    const theirs = memoryDatabase();
    for (const [file, content] of Object.entries(contents)) {
      const path = put(join(dir, file), content);
      assert.deepEqual(storeFile(mine, path), { id: Object.keys(contents).indexOf(file) + 1, added: true, changed: true });
      addHandoff(theirs, { ...parseHandoff(file, content), path });
    }
    const columns = 'id, dir, file, path, date, status, task, ticket, started, previous, next, standing, title, summary, tags, related, key_points';
    for (const sql of [`SELECT ${columns} FROM handoff`, 'SELECT * FROM sentence', 'SELECT id, path FROM dir']) {
      assert.deepEqual(all(mine, sql), all(theirs, sql));
    }
    for (const table of ['page', 'brief'] as const) {
      for (const word of ['worker', 'capped', 'two', 'x', 'title', 'body', 'older']) {
        assert.equal(hits(mine, table, word), hits(theirs, table, word), `${table} ${word}`);
      }
    }
  });

  test('replaces a changed file under the same id and leaves an unchanged one', () => {
    const db = memoryDatabase();
    const path = put(join(temporary(), '2026-03-04-a.md'), handoff('a', 'The first sentence.'));
    const { id } = storeFile(db, path)!;
    db.exec('UPDATE handoff SET compared = 1');
    assert.deepEqual(storeFile(db, path), { id, added: false, changed: false });
    writeFileSync(path, handoff('a', 'Another thought.'));
    assert.deepEqual(storeFile(db, path), { id, added: false, changed: true });
    assert.deepEqual(all(db, 'SELECT text FROM sentence'), [{ text: 'Another thought.' }]);
    assert.deepEqual([hits(db, 'page', 'first'), hits(db, 'brief', 'first'), hits(db, 'brief', 'another')], [0, 0, 1]);
    assert.deepEqual(all(db, 'SELECT compared FROM handoff'), [{ compared: 1 }]);
  });

  test('takes only regular, nonhidden *.md files', () => {
    const db = memoryDatabase();
    const dir = temporary();
    const real = put(join(dir, 'real.md'), 'x');
    symlinkSync(real, join(dir, 'link.md'));
    mkdirSync(join(dir, 'directory.md'));
    for (const name of ['.hidden.md', 'notes.txt']) put(join(dir, name), 'x');
    for (const name of ['.hidden.md', 'notes.txt', 'link.md', 'directory.md', 'missing.md']) {
      assert.equal(storeFile(db, join(dir, name)), undefined, name);
    }
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 1 });
    assert.deepEqual(files(db), ['real.md']);
  });

  test('the text of a handoff is data', () => {
    const db = memoryDatabase();
    const evil = `'); DROP TABLE handoff; -- "' \u0000 $(touch x) \`x\``;
    const stored = evil.replace('\u0000', '\uFFFD');
    const dir = temporary();
    storeFile(db, put(join(dir, `it's "a" $(x); --.md`), handoff(evil, evil)));
    assert.equal(all(db, 'SELECT text FROM sentence')[0]!['text'], stored);
    assert.equal(all(db, 'SELECT task FROM handoff')[0]!['task'], stored);
  });
});

describe('while it waits for the lock', () => {
  /** Runs `change` when the next transaction begins, as another process may. */
  const meanwhile = (db: Parameters<typeof all>[0], change: () => void): void => {
    const exec = db.exec.bind(db);
    db.exec = (sql) => {
      if (sql.startsWith('BEGIN')) {
        db.exec = exec;
        change();
      }
      exec(sql);
    };
  };

  test('a file that changes is stored with its latest content', () => {
    const db = memoryDatabase();
    const path = put(join(temporary(), 'a.md'), '# Early\n');
    meanwhile(db, () => writeFileSync(path, '# Late\n'));
    storeFile(db, path);
    assert.deepEqual(all(db, 'SELECT title FROM handoff'), [{ title: 'Late' }]);
  });

  test('a file that comes back stays, and so does one whose directory goes', () => {
    const db = memoryDatabase();
    const dir = join(temporary(), 'h');
    const path = put(join(dir, 'a.md'), '# A\n');
    catchUp(db, [dir], far);
    rmSync(path);
    meanwhile(db, () => put(path, '# A\n'));
    catchUp(db, [dir], far);
    assert.deepEqual(files(db), ['a.md']);
    rmSync(path);
    meanwhile(db, () => rmSync(dir, { recursive: true }));
    catchUp(db, [dir], far);
    assert.deepEqual(files(db), ['a.md']);
  });
});

describe('catchUp', () => {
  test('takes in new and changed files, removes deleted ones, and then has nothing to do', () => {
    const db = memoryDatabase();
    const dir = temporary();
    for (const task of ['a', 'b', 'c']) put(join(dir, `${task}.md`), handoff(task, `Sentence of ${task}.`));
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 3 });
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 0 });
    writeFileSync(join(dir, 'a.md'), handoff('a', 'Something longer than before.'));
    rmSync(join(dir, 'b.md'));
    renameSync(join(dir, 'c.md'), join(dir, 'd.md'));
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 2 });
    assert.deepEqual(files(db), ['a.md', 'd.md']);
    assert.deepEqual(all(db, 'SELECT count(*) AS n FROM sentence'), [{ n: 2 }]);
    assert.deepEqual([hits(db, 'page', 'b'), hits(db, 'brief', 'b')], [0, 0]);
  });

  test('sees a change of the same size by its time, older or newer', () => {
    const db = memoryDatabase();
    const dir = temporary();
    const path = put(join(dir, 'a.md'), handoff('a', 'One.'));
    catchUp(db, [dir], far);
    writeFileSync(path, handoff('a', 'Two.'));
    utimesSync(path, 1000, 1000);
    assert.equal(catchUp(db, [dir], far).stored, 1);
    utimesSync(path, 2000, 2000);
    assert.equal(catchUp(db, [dir], far).stored, 0, 'the time alone is no change');
    assert.deepEqual(all(db, 'SELECT mtime FROM handoff'), [{ mtime: statSync(path).mtimeMs }]);
  });

  test('keeps the rows of a directory that is missing as a whole', () => {
    const db = memoryDatabase();
    const dir = join(temporary(), 'disk/handoffs');
    put(join(dir, 'a.md'), 'x');
    catchUp(db, [dir], far);
    renameSync(join(dir, '..'), join(dir, '../../away'));
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 0 });
    assert.deepEqual(files(db), ['a.md']);
    assert.deepEqual(knownDirectories(db), [dir]);
  });

  test('ends at the deadline and goes on from there', () => {
    const db = memoryDatabase();
    const dir = temporary();
    for (let i = 0; i < 5; i++) put(join(dir, `2026-01-0${i + 1}-x.md`), `${i}`);
    assert.deepEqual(catchUp(db, [dir], Date.now()), { complete: false, stored: 0 });
    storeFile(db, join(dir, '2026-01-05-x.md'));
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 4 });
    assert.equal(all(db, 'SELECT file FROM handoff ORDER BY id')[1]!['file'], '2026-01-04-x.md', 'newest first');
  });

  test('a changed fields.jsonl counts as a change of every file, and lists in the front matter win', () => {
    const db = memoryDatabase();
    const dir = temporary();
    put(join(dir, 'old.md'), '# Old\n');
    put(join(dir, 'new.md'), handoff('new', 'Its own sentence.'));
    catchUp(db, [dir], far);
    const line = (file: string, text: string): string => JSON.stringify({ file, need: [text, 7, ' '], other: [text] });
    const side = join(dir, 'fields.jsonl');
    const texts = (): unknown[] => all(db, 'SELECT text FROM sentence ORDER BY text').map((row) => row['text']);

    put(side, [line('old.md', 'From the side.'), '{broken', 'null', '[]', '{"need":["x"]}', line('new.md', 'Not this one.'), line('gone.md', 'Nor this.')].join('\n'));
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 2 });
    assert.deepEqual(texts(), ['From the side.', 'Its own sentence.']);
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 0 });

    put(side, line('old.md', 'Changed at the side.'));
    assert.equal(storeFile(db, join(dir, 'old.md'))!.changed, true);
    assert.deepEqual(texts(), ['Changed at the side.', 'Its own sentence.']);
    assert.equal(catchUp(db, [dir], far).stored, 1, 'one stored file does not hide the change from the others');

    rmSync(side);
    assert.equal(catchUp(db, [dir], far).stored, 1);
    assert.deepEqual(texts(), ['Its own sentence.']);
  });
});

test('forget removes a directory and all below it, but not a neighbour with a longer name', () => {
  const db = memoryDatabase();
  const root = temporary();
  const dirs = ['p', 'p/sub', 'p2'].map((name) => join(root, name, '.seamless/handoffs'));
  for (const dir of dirs) put(join(dir, 'a.md'), handoff('a', 'A sentence.'));
  catchUp(db, dirs, far);
  assert.deepEqual(forget(db, join(root, 'p')), { dirs: 2, handoffs: 2 });
  assert.deepEqual(knownDirectories(db), [dirs[2]]);
  for (const table of ['handoff', 'sentence']) assert.deepEqual(all(db, `SELECT count(*) AS n FROM ${table}`), [{ n: 1 }]);
  assert.deepEqual([hits(db, 'page', 'sentence'), hits(db, 'brief', 'sentence')], [1, 1]);
});

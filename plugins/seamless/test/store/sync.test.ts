import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addHandoff, addVector, memoryDatabase } from '../fixtures.ts';
import { parseHandoff } from '../../src/store/parse.ts';
import { DATABASE_FILE } from '../../src/store/schema.ts';
import { catchUp, compact, forget, knownDirectories, storeFile } from '../../src/store/sync.ts';
import { all, openDatabase, put, settingsIn, temporary } from './support.ts';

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

  test('a file renamed in case only leaves one row, under its new name', () => {
    const db = memoryDatabase();
    const dir = temporary();
    put(join(dir, 'Retries.md'), handoff('a', 'One.'));
    catchUp(db, [dir], far);
    renameSync(join(dir, 'Retries.md'), join(dir, 'retries.md'));
    catchUp(db, [dir], far);
    assert.deepEqual(files(db), ['retries.md']);
    assert.equal(hits(db, 'page', 'one'), 1);
  });
});

describe('what is there but cannot be read', { skip: process.getuid?.() === 0 && 'root may read anything' }, () => {
  const texts = (db: Parameters<typeof all>[0]): unknown[] => all(db, 'SELECT text FROM sentence ORDER BY text').map((row) => row['text']);
  const side = (dir: string, file: string, text: string): string =>
    put(join(dir, 'fields.jsonl'), JSON.stringify({ file, need: [text] }));

  test('a fields.jsonl leaves the stored lists, and is read once it can be', () => {
    const db = memoryDatabase();
    const dir = temporary();
    const old = put(join(dir, 'old.md'), '# Old\n');
    const fields = side(dir, 'old.md', 'From the side.');
    catchUp(db, [dir], far);

    chmodSync(fields, 0);
    writeFileSync(old, '# Old\n\nMore of it.\n');
    put(join(dir, 'own.md'), handoff('own', 'Its own.'));
    put(join(dir, 'late.md'), '# Late\n');
    assert.equal(storeFile(db, old), undefined);
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 1 });
    assert.deepEqual(texts(db), ['From the side.', 'Its own.']);

    chmodSync(fields, 0o600);
    side(dir, 'late.md', 'Late from the side.');
    catchUp(db, [dir], far);
    assert.deepEqual(texts(db), ['Its own.', 'Late from the side.']);
    assert.equal(hits(db, 'page', 'more'), 1);
  });

  test('a handoff keeps its row, and the new fields.jsonl still reaches it later', () => {
    const db = memoryDatabase();
    const dir = temporary();
    const paths = ['a.md', 'b.md'].map((file) => put(join(dir, file), `# ${file}\n`));
    catchUp(db, [dir], far);

    side(dir, 'a.md', 'From the side.');
    chmodSync(paths[0]!, 0);
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 0 });
    assert.deepEqual(files(db), ['a.md', 'b.md']);
    assert.deepEqual(texts(db), []);

    chmodSync(paths[0]!, 0o600);
    assert.deepEqual(catchUp(db, [dir], far), { complete: true, stored: 1 });
    assert.deepEqual(texts(db), ['From the side.']);
  });
});

describe('forget', () => {
  test('removes a directory and all below it, but not a neighbour with a longer name', () => {
    const db = memoryDatabase();
    const root = temporary();
    const dirs = ['p', 'p/sub', 'p2'].map((name) => join(root, name, '.seamless/handoffs'));
    for (const dir of dirs) put(join(dir, 'a.md'), handoff('a', 'A sentence.', `Only in ${dir}.`));
    catchUp(db, dirs, far);
    for (const text of ['A sentence.', ...dirs.map((dir) => `Only in ${dir}.`)]) addVector(db, text, [1, 2]);
    assert.deepEqual(forget(db, join(root, 'p')), { dirs: 2, handoffs: 2, elsewhere: [] });
    assert.deepEqual(knownDirectories(db), [dirs[2]]);
    for (const [table, n] of [['handoff', 1], ['sentence', 2], ['vector', 2]]) {
      assert.deepEqual(all(db, `SELECT count(*) AS n FROM ${table}`), [{ n }], String(table));
    }
    assert.deepEqual([hits(db, 'page', 'sentence'), hits(db, 'brief', 'sentence')], [1, 1]);
  });

  /** A database that has the handoffs of p and p/sub, each by its path and by one through a link to p, and those of q. */
  const linked = () => {
    const root = temporary();
    symlinkSync(join(root, 'p'), join(root, 'link'));
    const at = (name: string): string => join(root, name, '.seamless/handoffs');
    for (const name of ['p', 'p/sub', 'q']) put(join(at(name), 'a.md'), '# A\n');
    const db = memoryDatabase();
    catchUp(db, ['p', 'p/sub', 'link', 'link/sub', 'q'].map(at), far);
    return { db, root, at };
  };

  test('goes by the place a path leads to, whichever way it was stored or is named', () => {
    for (const [named, others] of [['p', ['link', 'link/sub']], ['link', ['p', 'p/sub']], ['link/sub', ['p/sub']]] as const) {
      const { db, root, at } = linked();
      const result = forget(db, join(root, named))!;
      assert.deepEqual([...result.elsewhere].sort(), others.map(at).sort(), named);
      assert.equal(result.dirs, 2 * others.length);
      assert.equal(knownDirectories(db).length, 5 - result.dirs);
      assert.ok(knownDirectories(db).includes(at('q')));
    }
  });

  test('of a directory that is gone it knows only the path', () => {
    const { db, root, at } = linked();
    rmSync(join(root, 'p'), { recursive: true });
    assert.deepEqual(forget(db, join(root, 'p')), { dirs: 2, handoffs: 2, elsewhere: [] });
    assert.deepEqual(forget(db, join(root, 'link')), { dirs: 2, handoffs: 2, elsewhere: [] });
    assert.deepEqual(knownDirectories(db), [at('q')]);
  });

  test('takes another letter case where the disk does', (t) => {
    const { db, root, at } = linked();
    if (!existsSync(join(root, 'P'))) return t.skip('this disk tells letter cases apart');
    const { elsewhere, dirs } = forget(db, join(root, 'P/SUB'))!;
    assert.deepEqual([dirs, [...elsewhere].sort()], [2, [at('link/sub'), at('p/sub')]]);
  });

  test('with compact it leaves nothing of the text in the file', () => {
    const settings = settingsIn(temporary());
    const root = join(settings.home, 'work');
    // The word indexes leave out what a word shares with the one before, so its end is looked for.
    const secret = (): string => randomBytes(12).toString('hex');
    const gone = { few: [] as string[], rest: [] as string[] };
    const kept: string[] = [];
    for (let i = 0; i < 400; i++) {
      const part = i % 20 === 7 ? 'few' : 'rest';
      const [body, sentence, title] = [secret(), secret(), secret()] as const;
      put(join(root, part, '.seamless/handoffs', `2026-01-02-${title}.md`), `${handoff(title, `The ${sentence} fails.`)}\n${body} ${'more text '.repeat(100)}\n`);
      gone[part].push(body, sentence, title);
      if (part === 'rest') kept.push(body, sentence);
    }
    const dirs = ['few', 'rest'].map((part) => join(root, part, '.seamless/handoffs'));
    const db = openDatabase(settings);
    // One by one, as sessions do: the index then has many segments.
    for (const dir of dirs) for (const file of readdirSync(dir)) storeFile(db, join(dir, file));
    const file = join(settings.dataDir!, DATABASE_FILE);
    const traces = (words: readonly string[]): string[] => {
      const bytes = readFileSync(file, 'latin1');
      return words.filter((word) => bytes.includes(word.slice(8)));
    };
    // A word may lie across the border of two pages, but not many do.
    assert.ok(traces(gone.few).length > 50);

    assert.deepEqual(forget(db, join(root, 'few')), { dirs: 1, handoffs: 20, elsewhere: [] });
    assert.equal(compact(db), true);
    assert.deepEqual(traces([...gone.few, `12345678${dirs[0]}`]), []);
    for (const word of kept) assert.equal(hits(db, 'page', word), 1);
    for (const word of kept.filter((_, i) => i % 2 === 1)) assert.equal(hits(db, 'brief', word), 1);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);

    forget(db, root);
    assert.equal(compact(db), true);
    assert.deepEqual(traces([...gone.rest, `12345678${root}`]), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    db.close();
    assert.deepEqual(readdirSync(settings.dataDir!).sort(), [DATABASE_FILE, 'system']);
  });

  test('compact says when another process kept the lock', () => {
    const settings = settingsIn(temporary());
    const [db, other] = [openDatabase(settings), openDatabase(settings)];
    other.exec('BEGIN IMMEDIATE');
    assert.equal(compact(db), false);
    other.exec('COMMIT');
    assert.equal(compact(db), true);
    db.close();
    other.close();
  });
});

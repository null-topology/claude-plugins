import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { type } from 'node:os';
import { join } from 'node:path';
import { recordFailure } from '../../src/store/directory.ts';
import { rebuild } from '../../src/store/rebuild.ts';
import { DATABASE_FILE } from '../../src/store/schema.ts';
import { loadSqlite } from '../../src/store/sqlite.ts';
import { openStore, write } from '../../src/store/store.ts';
import { catchUp, knownDirectories, storeFile } from '../../src/store/sync.ts';
import type { Settings } from '../../src/settings.ts';
import { all, openDatabase, put, settingsIn, temporary } from './support.ts';

const fresh = (): { settings: Settings; dataDir: string; file: string } => {
  const settings = settingsIn(temporary());
  const dataDir = settings.dataDir!;
  return { settings, dataDir, file: join(dataDir, DATABASE_FILE) };
};
const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8);

/** Overwrites the middle of the database: the header stays, the tables are gone. */
function damage(file: string): void {
  const bytes = readFileSync(file);
  bytes.fill(0xa5, 4096);
  writeFileSync(file, bytes);
}

describe('openStore', () => {
  test('makes the directory, the guard and the database once, for the owner only', () => {
    const { settings, dataDir, file } = fresh();
    const before = process.umask();
    const first = openStore(settings);
    assert.ok(first.state === 'open' && first.created);
    const second = openStore(settings);
    assert.ok(second.state === 'open' && !second.created);
    assert.deepEqual(all(first.db, 'PRAGMA journal_mode'), [{ journal_mode: 'delete' }]);
    first.db.close();
    second.db.close();
    assert.deepEqual(readdirSync(dataDir).sort(), [DATABASE_FILE, 'system']);
    assert.equal(readFileSync(join(dataDir, 'system'), 'utf8'), `${type()}\n`);
    assert.deepEqual([mode(dataDir), mode(file), mode(join(dataDir, 'system'))], ['700', '600', '600']);
    assert.equal(process.umask(), before);
  });

  test('says why there is none', () => {
    const { settings, dataDir } = fresh();
    assert.equal(openStore({ ...settings, off: true }).state, 'off');
    assert.equal(openStore({ ...settings, dataDir: undefined }).state, 'no-directory');
    assert.ok(!existsSync(dataDir));
    put(dataDir, 'a file in the way');
    assert.equal(openStore(settings).state, 'failed');
  });

  test('without full-text search nothing is made', () => {
    const { settings, dataDir } = fresh();
    const original = process.getBuiltinModule;
    const missing = [
      () => undefined,
      () => ({ DatabaseSync: class { prepare() { return { get: () => undefined }; } close() {} } }),
    ];
    for (const replacement of missing) {
      try {
        process.getBuiltinModule = replacement as unknown as typeof original;
        assert.equal(openStore(settings).state, 'no-fts5');
      } finally {
        process.getBuiltinModule = original;
      }
    }
    assert.ok(!existsSync(dataDir));
  });

  test('on another system\'s directory it reads the guard and touches nothing', () => {
    const { settings, dataDir, file } = fresh();
    openDatabase(settings).close();
    writeFileSync(join(dataDir, 'system'), 'Plan9\n');
    // Opening it would fail with another state, and a journal of the other system would be rolled back.
    chmodSync(file, 0o000);
    writeFileSync(`${file}-journal`, 'hot');
    const before = readdirSync(dataDir).map((name) => [name, statSync(join(dataDir, name)).mtimeMs]);
    const original = process.getBuiltinModule;
    const opened: string[] = [];
    const sqlite = loadSqlite()!;
    try {
      process.getBuiltinModule = (() => ({
        DatabaseSync: class extends sqlite.DatabaseSync {
          constructor(path: string) {
            opened.push(path);
            super(path);
          }
        },
      })) as unknown as typeof original;
      assert.equal(openStore(settings).state, 'other-system');
    } finally {
      process.getBuiltinModule = original;
    }
    assert.deepEqual(opened, [':memory:']);
    recordFailure(settings, Object.assign(new Error('x'), { errcode: 11, errstr: 'x' }));
    assert.deepEqual(readdirSync(dataDir).map((name) => [name, statSync(join(dataDir, name)).mtimeMs]), before);
  });

  test('a database that was never finished gets its tables', () => {
    const { settings, dataDir, file } = fresh();
    put(join(dataDir, 'system'), `${type()}\n`);
    writeFileSync(file, '');
    const opened = openStore(settings);
    assert.ok(opened.state === 'open' && opened.created);
    opened.db.close();
  });

  test('damage stops the memory until a rebuild, and nothing is written', async () => {
    const { settings, dataDir, file } = fresh();
    const dir = join(settings.start, '.seamless/handoffs');
    put(join(dir, 'a.md'), '# A\n');
    openDatabase(settings).close();
    writeFileSync(file, 'this is no database '.repeat(500));
    assert.equal(openStore(settings).state, 'damaged');
    const bytes = readFileSync(file);
    assert.equal(openStore(settings).state, 'damaged');
    assert.deepEqual(readFileSync(file), bytes);
    assert.match(readFileSync(join(dataDir, 'seamless.log'), 'utf8'), /SQLite 26 file is not a database/);

    assert.deepEqual(await rebuild(settings, 0), { state: 'done', dirs: undefined, stored: 0 });
    openDatabase(settings).close();
  });

  test('damage met at work stops the memory too', () => {
    const { settings, file } = fresh();
    const path = put(join(settings.start, 'a.md'), '# A\n');
    const db = openDatabase(settings);
    storeFile(db, path);
    db.close();
    damage(file);
    const again = openStore(settings);
    if (again.state === 'open') {
      writeFileSync(path, '# B\n');
      assert.throws(() => storeFile(again.db, path), (error) => recordFailure(settings, error) === 'damaged');
      again.db.close();
    }
    assert.equal(openStore(settings).state, 'damaged');
  });
});

describe('write', () => {
  test('waits for the lock, one second at most, and changes nothing without it', () => {
    const { settings } = fresh();
    const one = openDatabase(settings);
    const two = openDatabase(settings);
    one.exec('BEGIN IMMEDIATE');
    const start = Date.now();
    assert.equal(write(two, () => assert.fail('must not run')), undefined);
    assert.ok(Date.now() - start > 700 && Date.now() - start < 2500);
    one.exec('COMMIT');
    assert.equal(write(two, () => 7), 7);
    one.close();
    two.close();
  });

  test('gives up when a reader keeps the commit waiting, and rolls back', () => {
    const { settings } = fresh();
    const reader = openDatabase(settings);
    const writer = openDatabase(settings);
    const add = (key: string) => () => writer.prepare("INSERT INTO meta VALUES (?, '')").run(key);
    reader.exec('BEGIN; SELECT count(*) FROM meta');
    assert.equal(write(writer, add('a')), undefined);
    reader.exec('COMMIT');
    assert.ok(write(writer, add('b')));
    assert.deepEqual(all(reader, 'SELECT key FROM meta'), [{ key: 'b' }]);
    reader.close();
    writer.close();
  });

  test('rolls back and throws what the work throws', () => {
    const { settings } = fresh();
    const db = openDatabase(settings);
    const work = (): never => {
      db.exec("INSERT INTO meta VALUES ('a', '')");
      throw new Error('mine');
    };
    assert.throws(() => write(db, work), /mine/);
    assert.deepEqual(all(db, 'SELECT * FROM meta'), []);
    db.close();
  });
});

describe('the log', () => {
  test('stays below 1 MB and holds no text of a handoff', () => {
    const { settings, dataDir } = fresh();
    openDatabase(settings).close();
    const log = join(dataDir, 'seamless.log');
    writeFileSync(log, 'x'.repeat(999_990));
    try {
      JSON.parse('secret sentence');
    } catch (error) {
      assert.equal(recordFailure(settings, error), 'failed');
    }
    recordFailure(settings, Object.assign(new Error('fts5: syntax error near "secret"'), { errcode: 1, errstr: 'SQL logic error' }));
    const text = readFileSync(log, 'utf8');
    assert.ok(text.length < 2000);
    assert.match(text, /SyntaxError/);
    assert.match(text, /SQLite 1 SQL logic error/);
    assert.doesNotMatch(text, /secret/);
    assert.equal(text.trimEnd().split('\n').length, 2);
  });
});

describe('rebuild', () => {
  const filled = () => {
    const place = fresh();
    const dirs = ['a', 'b'].map((name) => join(place.settings.home, name, '.seamless/handoffs'));
    for (const dir of dirs) put(join(dir, 'x.md'), `# In ${dir}\n`);
    const db = openDatabase(place.settings);
    catchUp(db, dirs, Infinity);
    db.close();
    return { ...place, dirs };
  };

  test('takes the directories over, a missing one included, and keeps everybody out meanwhile', async () => {
    const { settings, dataDir, file, dirs } = filled();
    rmSync(dirs[1]!, { recursive: true });
    writeFileSync(`${file}-journal`, '');
    const running = rebuild(settings, 200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(openStore(settings).state, 'rebuilding');
    assert.deepEqual(await running, { state: 'done', dirs: 2, stored: 1 });
    assert.deepEqual(readdirSync(dataDir).sort(), [DATABASE_FILE, 'system']);
    const db = openDatabase(settings);
    assert.deepEqual(knownDirectories(db), dirs);
    assert.deepEqual(all(db, 'SELECT path FROM handoff'), [{ path: join(dirs[0]!, 'x.md') }]);
    db.close();
  });

  test('stays away from a running one and takes over from a dead one', async () => {
    const { settings, dataDir } = filled();
    const mark = join(dataDir, 'rebuilding');
    writeFileSync(mark, String(process.ppid));
    assert.deepEqual(await rebuild(settings, 0), { state: 'rebuilding' });
    assert.ok(existsSync(mark));
    writeFileSync(mark, '');
    assert.equal(openStore(settings).state, 'rebuilding');
    assert.equal((await rebuild(settings, 0)).state, 'done');
    openDatabase(settings).close();
  });

  test('never runs on another system\'s directory', async () => {
    const { settings, dataDir, file } = filled();
    writeFileSync(join(dataDir, 'system'), 'Plan9');
    const bytes = readFileSync(file);
    assert.deepEqual(await rebuild(settings, 0), { state: 'other-system' });
    assert.deepEqual(readFileSync(file), bytes);
    assert.ok(!existsSync(join(dataDir, 'rebuilding')));
  });
});

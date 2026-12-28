import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { type } from 'node:os';
import { dirname, join } from 'node:path';
import { obstacle, recordFailure } from '../../src/store/directory.ts';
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

const ROOT = process.getuid?.() === 0 && 'root may write anywhere';

/** Runs `work` while the function `name` of node:fs is `replacement`. */
function withFs<T>(name: 'mkdirSync', replacement: (...args: never[]) => unknown, work: () => T): T {
  const original = fs[name];
  try {
    fs[name] = replacement as unknown as typeof original;
    syncBuiltinESMExports();
    return work();
  } finally {
    fs[name] = original;
    syncBuiltinESMExports();
  }
}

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
    const second = openStore(settings);
    assert.ok(first.state === 'open' && second.state === 'open');
    assert.deepEqual(all(second.db, 'SELECT * FROM meta'), [], 'who made the tables is not announced here');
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
    assert.equal(obstacle(dataDir), undefined);
    assert.ok(!existsSync(dataDir));
    put(dataDir, 'a file in the way');
    for (const blocked of [settings, { ...settings, dataDir: join(dataDir, 'below') }]) {
      assert.equal(openStore(blocked).state, 'not-writable');
      assert.equal(obstacle(blocked.dataDir!), 'not-writable');
    }
  });

  test('without the right to write there it says so, whatever is already there', { skip: ROOT }, () => {
    const { settings, dataDir, file } = fresh();
    const parent = dirname(dataDir);
    const states = (): unknown[] => [openStore(settings).state, obstacle(dataDir)];
    const without = (path: string, rights: number): unknown[] => {
      const before = statSync(path).mode;
      chmodSync(path, rights);
      try {
        return states();
      } finally {
        chmodSync(path, before);
      }
    };
    const denied = ['not-writable', 'not-writable'];
    mkdirSync(parent, { recursive: true });
    assert.deepEqual(without(parent, 0o500), denied);
    assert.ok(!existsSync(dataDir));
    mkdirSync(dataDir);
    assert.deepEqual(without(dataDir, 0o500), denied);
    assert.deepEqual(without(dataDir, 0o000), denied);
    assert.deepEqual(readdirSync(dataDir), []);
    openDatabase(settings).close();
    assert.deepEqual(without(dataDir, 0o500), denied);
    assert.equal(without(file, 0o400)[0], 'not-writable');
    openDatabase(settings).close();
  });

  test('a disk that is full passes by itself', () => {
    const { settings } = fresh();
    const full = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC', syscall: 'mkdir' });
    const state = withFs('mkdirSync', () => { throw full; }, () => openStore(settings).state);
    assert.equal(state, 'failed');
  });

  test('of two systems that claim a new directory at once, the later one leaves it alone', () => {
    const { settings, dataDir, file } = fresh();
    const guard = join(dataDir, 'system');
    const { mkdirSync: original } = fs;
    const state = withFs(
      'mkdirSync',
      (path: string, options: object) => {
        original(path, options);
        writeFileSync(guard, 'Plan9\n');
      },
      () => openStore(settings).state,
    );
    assert.equal(state, 'other-system');
    assert.equal(readFileSync(guard, 'utf8'), 'Plan9\n');
    assert.deepEqual(readdirSync(dataDir), ['system']);
    assert.ok(!existsSync(file));
  });

  test('a lock is no damage', () => {
    const { settings, dataDir } = fresh();
    const other = openDatabase(settings);
    other.exec('BEGIN EXCLUSIVE');
    assert.equal(openStore(settings).state, 'busy');
    assert.deepEqual(readdirSync(dataDir).filter((name) => name === 'damaged'), []);
    other.exec('ROLLBACK');
    other.close();
    openDatabase(settings).close();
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
    const db = openDatabase(settings);
    assert.deepEqual(knownDirectories(db), []);
    db.close();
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

  describe('keeps the mark of the introduction', () => {
    const ANNOUNCED = [{ key: 'announced', value: '1' }];
    const announce = (settings: Settings): void => {
      const db = openDatabase(settings);
      db.prepare("INSERT INTO meta VALUES ('announced', '1')").run();
      db.close();
    };
    const rebuilt = async (settings: Settings): Promise<unknown[]> => {
      assert.equal((await rebuild(settings, 0)).state, 'done');
      const db = openDatabase(settings);
      const meta = all(db, 'SELECT * FROM meta');
      db.close();
      return meta;
    };

    test('as it was in the old file, or none without one', async () => {
      const { settings, file } = filled();
      assert.deepEqual(await rebuilt(settings), []);
      announce(settings);
      assert.deepEqual(await rebuilt(settings), ANNOUNCED);
      rmSync(file);
      assert.deepEqual(await rebuilt(settings), []);
      writeFileSync(file, '');
      assert.deepEqual(await rebuilt(settings), []);
    });

    test('also when only another part of the old file is damaged', async () => {
      for (const before of [false, true]) {
        const { settings, file } = filled();
        if (before) announce(settings);
        const db = openDatabase(settings);
        const [page] = all(db, "SELECT rootpage, page_size FROM sqlite_schema, pragma_page_size WHERE name = 'dir'") as { rootpage: number; page_size: number }[];
        db.close();
        const bytes = readFileSync(file);
        bytes.fill(0xa5, (page!.rootpage - 1) * page!.page_size, page!.rootpage * page!.page_size);
        writeFileSync(file, bytes);
        assert.deepEqual(await rebuilt(settings), before ? ANNOUNCED : [], `announced before: ${before}`);
      }
    });

    test('and sets it when the old file is too damaged to tell', async () => {
      const { settings, file } = filled();
      damage(file);
      assert.deepEqual(await rebuilt(settings), ANNOUNCED);
    });
  });

  test('leaves a file alone that somebody still has open for work', async () => {
    const { settings, dataDir, file } = filled();
    const bytes = readFileSync(file);
    const other = openDatabase(settings);
    for (const lock of ['BEGIN EXCLUSIVE', 'BEGIN IMMEDIATE', 'BEGIN; SELECT count(*) FROM dir']) {
      other.exec(lock);
      assert.deepEqual(await rebuild(settings, 0), { state: 'busy' }, lock);
      other.exec('COMMIT');
      assert.deepEqual(readFileSync(file), bytes);
      assert.deepEqual(readdirSync(dataDir).sort(), [DATABASE_FILE, 'seamless.log', 'system']);
    }
    other.close();
    assert.deepEqual(await rebuild(settings, 0), { state: 'done', dirs: 2, stored: 2 });
  });

  test('throws away what an interrupted one left', async () => {
    const { settings, dataDir, file } = filled();
    writeFileSync(`${file}.new`, 'half a database '.repeat(500));
    writeFileSync(`${file}.new-journal`, 'half a journal');
    assert.deepEqual(await rebuild(settings, 0), { state: 'done', dirs: 2, stored: 2 });
    assert.deepEqual(readdirSync(dataDir).sort(), [DATABASE_FILE, 'system']);
  });

  test('of two that take over one mark, the earlier one stops', async () => {
    const { settings, dataDir, file } = filled();
    const mark = join(dataDir, 'rebuilding');
    writeFileSync(mark, '');
    const bytes = readFileSync(file);
    const running = rebuild(settings, 50);
    assert.equal(readFileSync(mark, 'utf8'), String(process.pid));
    writeFileSync(mark, 'the later one');
    assert.deepEqual(await running, { state: 'rebuilding' });
    assert.equal(readFileSync(mark, 'utf8'), 'the later one');
    assert.deepEqual(readFileSync(file), bytes);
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

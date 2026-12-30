import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { environment, installPlugin, run, type Result } from '../hook/plugin.ts';
import { openDatabase, put, settingsIn, temporary } from '../store/support.ts';

const plugin = await installPlugin();

/** Two projects below `root`, the second with a handoff directory in a subdirectory too. */
function place() {
  const root = temporary();
  for (const dir of ['one/.seamless/handoffs', 'two/.seamless/handoffs', 'two/sub/.seamless/handoffs']) {
    put(join(root, dir, 'a.md'), '---\nneed:\n  - A sentence.\n---\n');
  }
  mkdirSync(join(root, 'home'));
  const cli = (args: string[], env: Record<string, string> = {}): Promise<Result> =>
    run([process.execPath, join(plugin, 'dist/cli.js'), ...args], { env: environment(join(root, 'home'), env), cwd: root });
  return { root, cli };
}

async function says(result: Promise<Result>, code: number, text: RegExp): Promise<void> {
  const { code: actual, out, err } = await result;
  assert.equal(actual, code, out + err);
  assert.match(code === 0 ? out : err, text);
}

test('wrong usage ends with 2', async () => {
  const { root, cli } = place();
  for (const args of [[], ['nonsense'], ['import'], ['forget'], ['forget', 'a', 'b'], ['rebuild', 'x'], ['status', 'x']]) {
    await says(cli(args), 2, /^Usage: /);
  }
  await says(cli(['--help']), 0, /^Usage: /);
  assert.ok(!existsSync(join(root, 'home/.local')));
});

test('import, status and forget', async () => {
  const { root, cli } = place();
  await says(cli(['status']), 0, /Nothing is stored yet/);
  assert.ok(!existsSync(join(root, 'home/.local')));
  await says(cli(['import', 'one']), 0, /^1 new or changed handoff stored from 1 directory\.$/m);
  await says(cli(['import', root]), 0, /^2 new or changed handoffs stored from 3 directories\.$/m);
  await says(cli(['import', join(root, 'one'), join(root, 'nowhere')]), 1, /No such directory: .*nowhere/);
  renameSync(join(root, 'one'), join(root, 'gone'));
  const { out } = await cli(['status']);
  assert.match(out, /, 3 handoffs$/m);
  assert.match(out, /^Sentences: 1, 1 of them without a vector$/m);
  assert.match(out, /one\/\.seamless\/handoffs: 1, missing now$/m);
  await says(cli(['forget', 'two/']), 0, /^2 handoffs from 2 directories forgotten/m);
  await says(cli(['forget', join(root, 'one')], { SEAMLESS_MEMORY: 'off' }), 0, /^1 handoff from 1 directory forgotten/m);
  await says(cli(['status']), 0, /, 0 handoffs$/m);
});

test('a reader that leaves early, as `head` does, neither stops the work nor brings a stack trace', async () => {
  const { root, cli } = place();
  const child = spawn(process.execPath, [join(plugin, 'dist/cli.js'), 'import', root], {
    env: environment(join(root, 'home')), cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.destroy();
  let err = '';
  child.stderr.on('data', (chunk: Buffer) => void (err += chunk.toString()));
  const [code] = await once(child, 'close');
  assert.deepEqual([code, err], [0, '']);
  await says(cli(['status']), 0, /, 3 handoffs$/m);
});

test('import takes a handoff directory itself, by name, by setting or by its index', async () => {
  const { root, cli } = place();
  await says(cli(['import', 'two/.seamless/handoffs']), 0, /^1 new .* 1 directory\.$/m);
  put(join(root, 'archive/a.md'), 'x');
  await says(cli(['import', 'archive']), 0, /No handoff directory in .*archive/);
  await says(cli(['import', 'archive'], { SEAMLESS_HANDOFF_DIR: join(root, 'archive') }), 0, /^1 new /m);
  put(join(root, 'indexed/a.md'), 'x');
  put(join(root, 'indexed/index.tsv'), 'date\tmodified\tstatus\ttask\tticket\n');
  await says(cli(['import', 'indexed']), 0, /^1 new /m);
});

const NOT_ROOT = { skip: process.getuid?.() === 0 && 'root may read and write anywhere' };

test('import goes down to any depth, into handoff directories too, but not through links', { timeout: 20_000 }, async () => {
  const { root, cli } = place();
  const deep = join(root, 'deep/a/b/c/d/e/f/g/h/i/j');
  const handoffs = join(deep, '.seamless/handoffs');
  const index = 'date\tmodified\tstatus\ttask\tticket\n';
  put(join(handoffs, 'a.md'), 'x');
  put(join(handoffs, 'review/a.md'), 'x');
  put(join(handoffs, 'review/index.tsv'), index);
  put(join(handoffs, 'review/sub/.seamless/handoffs/a.md'), 'x');
  // Not of ours, and those no walk goes into.
  put(join(handoffs, 'notes/a.md'), 'x');
  put(join(root, 'deep/handoffs/a.md'), 'x');
  for (const name of ['.git', 'node_modules', 'worktrees', '.worktrees', '.terraform', 'vendor']) {
    put(join(root, 'deep/a', name, '.seamless/handoffs/a.md'), 'x');
  }
  symlinkSync(root, join(deep, 'loop'));
  symlinkSync(handoffs, join(handoffs, 'again'));
  mkdirSync(join(root, 'deep/linked/.seamless'), { recursive: true });
  symlinkSync(join(root, 'one/.seamless/handoffs'), join(root, 'deep/linked/.seamless/handoffs'));

  await says(cli(['import', 'deep']), 0, /^3 new or changed handoffs stored from 3 directories\.$/m);
  const { out } = await cli(['status']);
  const listed = out.split('\n').filter((line) => line.endsWith(': 1')).map((line) => line.trim().slice(0, -3));
  assert.deepEqual(listed.sort(), [handoffs, join(handoffs, 'review'), join(handoffs, 'review/sub/.seamless/handoffs')]);
});

test('import names a directory on its way that it cannot read', NOT_ROOT, async () => {
  const { root, cli } = place();
  const closed = join(root, 'two/closed');
  mkdirSync(closed, 0);
  const { code, out, err } = await cli(['import', root]);
  chmodSync(closed, 0o700);
  assert.equal(code, 1);
  assert.match(out, /^3 new or changed handoffs stored from 3 directories\.$/m);
  assert.equal(err, `This directory cannot be read: ${closed}\nNot every directory was imported.\n`);
});

test('forget names what it found under another path of the same place', async () => {
  const { root, cli } = place();
  symlinkSync(join(root, 'two'), join(root, 'link'));
  await says(cli(['import', 'link/.seamless/handoffs', 'two']), 0, /^3 new/m);
  const { code, out } = await cli(['forget', 'two']);
  assert.equal(code, 0);
  assert.equal(out, [
    '3 handoffs from 3 directories forgotten. The files are untouched; a session that starts there or writes a handoff there stores them again.',
    'Among them, stored under another path of the same place:',
    `  ${root}/link/.seamless/handoffs`,
    '',
  ].join('\n'));
});

test('a directory is printed on one line, whatever its name', async () => {
  const { root, cli } = place();
  const [odd, shown] = ['a\n  /b\u001b[2J\u202e/handoffs', 'a\ufffd  /b\ufffd[2J\ufffd/handoffs'];
  put(join(root, odd, 'a.md'), 'x');
  await says(cli(['import', odd]), 0, /^1 new/m);
  const said = [(await cli(['status'])).out];
  said.push((await cli(['import', `${odd}/none`])).err, (await cli(['import', odd.replace('/handoffs', '/none')])).err);
  mkdirSync(join(root, odd.replace('/handoffs', '/empty')));
  said.push((await cli(['import', odd.replace('/handoffs', '/empty')])).out, (await cli(['forget', `${odd}/none`])).out);
  for (const text of said) {
    assert.doesNotMatch(text.replaceAll('\n', ''), /[\p{Cc}\p{Cf}]/u);
    assert.ok(text.includes(join(root, shown).replace('/handoffs', '/')), text);
  }
});

test('import names what it cannot read and takes in the rest', NOT_ROOT, async () => {
  const { root, cli } = place();
  const [named, below] = [join(root, 'one/.seamless/handoffs'), join(root, 'two/sub/.seamless/handoffs')];
  for (const dir of [named, below]) chmodSync(dir, 0);
  const { code, out, err } = await cli(['import', named, 'two']);
  for (const dir of [named, below]) chmodSync(dir, 0o700);
  assert.equal(code, 1);
  assert.match(out, /^1 new or changed handoff stored from 1 directory\.$/m);
  assert.deepEqual(err.trim().split('\n'), [
    `This directory cannot be read: ${named}`,
    `This directory cannot be read: ${below}`,
    'Not every directory was imported.',
  ]);
});

/** Lines for NODE_OPTIONS that replace the database class by a subclass with `members`. */
const databaseWith = (root: string, name: string, members: string): Record<string, string> => ({
  NODE_OPTIONS: `--import=${put(join(root, `${name}.mjs`), `
    const get = process.getBuiltinModule;
    const { DatabaseSync } = get('node:sqlite');
    process.getBuiltinModule = () => ({ DatabaseSync: class extends DatabaseSync {
      constructor(path) { super(path); this.path = path; }
      ${members}
    } });`)}`,
});

test('a long import lets go of the database in between', async () => {
  const { root, cli } = place();
  for (let i = 10; i < 22; i++) put(join(root, `many/handoffs/${i}.md`), `# ${i}\n`);
  // Every commit takes two seconds of a clock of its own.
  const slow = databaseWith(root, 'slow', `
    exec(sql) {
      super.exec(sql);
      if (sql === 'COMMIT') { const now = Date.now() + 2000; Date.now = () => now; }
    }
    close() {
      super.close();
      if (this.path !== ':memory:') process.stderr.write('closed\\n');
    }`);
  const { code, out, err } = await cli(['import', 'many/handoffs'], slow);
  assert.equal(code, 0, err);
  assert.match(out, /^12 new or changed handoffs stored from 1 directory\.$/m);
  assert.ok(err.split('closed').length - 1 >= 3, err);
});

test('forget says when the text may still be in the file, and removes it when repeated', async () => {
  const { root, cli } = place();
  const file = join(root, 'home/.local/share/seamless/handoffs-1.db');
  await says(cli(['import', root]), 0, /^3 new/m);
  const locked = databaseWith(root, 'locked', `
    exec(sql) {
      if (sql !== 'VACUUM') return super.exec(sql);
      const other = new DatabaseSync(this.path);
      other.exec('BEGIN IMMEDIATE');
      try { super.exec(sql); } finally { other.close(); }
    }`);
  const first = await cli(['forget', 'two'], locked);
  assert.equal(first.code, 1);
  assert.match(first.out, /^2 handoffs from 2 directories forgotten/m);
  assert.match(first.err, /no longer found, but its text may still be in the file\. Run the same command again/);
  await says(cli(['forget', 'two']), 0, /^Nothing is stored of .*\/two or below it\. "status" lists the directories something is stored of\.$/m);
  assert.ok(!readFileSync(file).includes(join(root, 'two')));
  assert.ok(readFileSync(file).includes(join(root, 'one')));
});

test('rebuild leaves a locked database as it is', { timeout: 60_000 }, async () => {
  const { root, cli } = place();
  const dataDir = join(root, 'home/.local/share/seamless');
  await says(cli(['import', root]), 0, /^3 new/m);
  const bytes = readFileSync(join(dataDir, 'handoffs-1.db'));
  const db = openDatabase(settingsIn(join(root, 'home')));
  db.exec('BEGIN EXCLUSIVE');
  await says(cli(['rebuild']), 1, /another process keeps the database locked; try again/);
  assert.deepEqual(readFileSync(join(dataDir, 'handoffs-1.db')), bytes);
  assert.deepEqual(readdirSync(dataDir).sort(), ['handoffs-1.db', 'seamless.log', 'system']);
  db.exec('ROLLBACK');
  db.close();
  await says(cli(['status']), 0, /, 3 handoffs$/m);
});

test('status names a data directory that cannot be made or written, and makes nothing', NOT_ROOT, async () => {
  const { root, cli } = place();
  const closed = join(root, 'closed');
  mkdirSync(closed, 0o500);
  put(join(root, 'file'), '');
  for (const dataDir of [closed, join(closed, 'a/b'), join(root, 'file/data')]) {
    const { code, err } = await cli(['status'], { SEAMLESS_DATA_DIR: dataDir });
    assert.equal(code, 1, dataDir);
    assert.ok(err.includes(`${dataDir} cannot be made or written; `), err);
    assert.doesNotMatch(err, /seamless\.log/);
  }
  assert.deepEqual(readdirSync(closed), []);
  await says(cli(['status'], { SEAMLESS_DATA_DIR: join(root, 'open/a') }), 0, /Nothing is stored yet/);
  assert.ok(!existsSync(join(root, 'open')));
});

test('switched off, only forget and status work', async () => {
  const { cli } = place();
  const off = { SEAMLESS_MEMORY: 'off' };
  for (const args of [['import', 'one'], ['rebuild'], ['model']]) await says(cli(args, off), 1, /SEAMLESS_MEMORY=off switches it off/);
  await says(cli(['status'], off), 0, /SEAMLESS_MEMORY=off/);
});

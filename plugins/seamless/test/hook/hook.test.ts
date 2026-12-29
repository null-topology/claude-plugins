import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATABASE_FILE } from '../../src/store/schema.ts';
import { all, openDatabase, put, settingsIn } from '../store/support.ts';
import { commandsWithoutNode, installPlugin, run, SYSTEM_PATH, type Result } from './plugin.ts';
import { QUIET, Session, silent, started, told } from './session.ts';

const plugin = await installPlugin();

/** The first start on a system, with nothing to say but that. */
const introduces = (result: Result): void => assert.deepEqual(started(result), { first: true, user: '', session: undefined });

/** The one line of a session start, which the user and the session both get. */
function line(result: Result): string {
  assert.deepEqual([result.code, result.err], [0, '']);
  const { systemMessage, hookSpecificOutput } = JSON.parse(result.out);
  assert.deepEqual(hookSpecificOutput, { hookEventName: 'SessionStart', additionalContext: systemMessage });
  assert.match(systemMessage, /^seamless: the handoff memory is not working: [^\n]+$/);
  return systemMessage;
}

describe('storing', () => {
  test('a written handoff is stored at once, a relative path from the directory of the event', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    put(join(session.dir, 'b.md'), QUIET);
    const input = { file_path: '.seamless/handoffs/b.md' };
    silent(await session.hook('tool', { hook_event_name: 'PostToolUse', cwd: session.project, tool_name: 'Edit', tool_input: input }));
    assert.deepEqual(session.stored(), ['p/.seamless/handoffs/a.md', 'p/.seamless/handoffs/b.md']);
  });

  test('only files of the session\'s scope count', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.home, 'q/.seamless/handoffs/a.md')));
    silent(await session.write(join(session.project, 'docs/handoffs.md')));
    assert.ok(!existsSync(session.dataDir), 'nothing to store makes no database');
    silent(await session.write(join(session.project, 'sub/.seamless/handoffs/a.md')));
    assert.deepEqual(session.stored(), ['p/sub/.seamless/handoffs/a.md']);
  });

  test('a write in another project counts once the database knows its directory', async () => {
    const session = new Session(plugin);
    const [known, unknown] = ['q', 'r'].map((name) => join(session.home, name, '.seamless/handoffs'));
    put(join(known!, 'a.md'), QUIET);
    assert.equal((await session.cli('import', known!)).code, 0);
    silent(await session.write(join(known!, 'a.md'), QUIET.replace('03-04', '03-05')));
    silent(await session.write(join(known!, 'b.md')));
    silent(await session.write(join(unknown!, 'a.md')));
    assert.deepEqual(session.stored(), ['q/.seamless/handoffs/a.md', 'q/.seamless/handoffs/b.md']);
    assert.deepEqual(session.database((db) => all(db, "SELECT date FROM handoff WHERE file = 'a.md'")), [{ date: '2026-03-05' }]);
  });

  test('a session is told nothing of a written handoff it may not see', async () => {
    const written = QUIET.replace('frozen', 'active').replace('standing: true\n', '');
    for (const [env, says] of [[{}, /Missing: subject, need, work\./], [{ SEAMLESS_ANCESTORS: '0' }, /^$/]] as const) {
      const session = new Session(plugin, env);
      const path = put(join(session.home, 'q/.seamless/handoffs/a.md'), QUIET);
      assert.equal((await session.cli('import', join(session.home, 'q'))).code, 0);
      assert.match(told(await session.write(path, written)), says);
      assert.deepEqual(session.database((db) => all(db, 'SELECT status FROM handoff')), [{ status: 'active' }]);
    }
  });

  test('a shell command that names handoffs brings the known directories of the session in line', async () => {
    const session = new Session(plugin);
    put(join(session.dir, 'a.md'), QUIET);
    put(join(session.project, 'sub/.seamless/handoffs/b.md'), QUIET);
    silent(await session.shell('ls'));
    assert.ok(!existsSync(session.dataDir));
    introduces(await session.start());
    put(join(session.dir, 'c.md'), QUIET);
    put(join(session.project, 'sub/.seamless/handoffs/b.md'), QUIET.replace('frozen', 'done'));
    put(join(session.project, 'new/.seamless/handoffs/d.md'), QUIET);
    silent(await session.shell('mv x .seamless/handoffs/c.md'));
    assert.deepEqual(session.stored(), ['p/.seamless/handoffs/a.md', 'p/.seamless/handoffs/c.md', 'p/sub/.seamless/handoffs/b.md']);
    assert.deepEqual(session.database((db) => all(db, "SELECT status FROM handoff WHERE file = 'b.md'")), [{ status: 'done' }]);
    rmSync(join(session.dir, 'a.md'));
    silent(await session.shell('rm .seamless/handoffs/a.md'));
    assert.deepEqual(session.stored(), ['p/.seamless/handoffs/c.md', 'p/sub/.seamless/handoffs/b.md']);
  });

  test('the hook after the command that forgets a directory does not bring it back', async () => {
    // The session's own directory, one below it and one of another project.
    for (const project of ['p', 'p/sub', 'q']) {
      for (const count of [0, 1, 2]) {
        const session = new Session(plugin);
        const dir = join(session.home, project, '.seamless/handoffs');
        mkdirSync(dir, { recursive: true });
        for (let i = 0; i < count; i++) put(join(dir, `${i}.md`), QUIET);
        assert.equal((await session.cli('import', dir)).code, 0);
        introduces(await session.start());
        assert.equal(session.stored().length, count);
        assert.equal((await session.cli('forget', dir)).code, 0);
        silent(await session.shell(`node "${join(plugin, 'dist/cli.js')}" forget ${dir}`));
        for (const table of ['handoff', 'dir', 'sentence', 'page', 'brief']) {
          assert.deepEqual(session.database((db) => all(db, `SELECT count(*) AS n FROM ${table}`)), [{ n: 0 }], `${project} ${count} ${table}`);
        }
      }
    }
  });

  test('a directory of SEAMLESS_HANDOFF_DIR is recognized by its path', async () => {
    const session = new Session(plugin, { SEAMLESS_HANDOFF_DIR: 'notes' });
    silent(await session.write(join(session.project, 'notes/a.md')));
    assert.deepEqual(session.stored(), ['p/notes/a.md']);
  });

  test('startup and /clear catch up, resume and compaction do not', async () => {
    const session = new Session(plugin);
    put(join(session.dir, 'a.md'), QUIET);
    for (const source of ['resume', 'compact']) silent(await session.start(source));
    assert.ok(!existsSync(session.dataDir));
    introduces(await session.start('clear'));
    assert.equal(session.stored().length, 1);
    put(join(session.dir, 'b.md'), QUIET);
    silent(await session.start());
    assert.equal(session.stored().length, 2);
  });

  test('input that is no event is ignored', async () => {
    const session = new Session(plugin);
    const events = ['handoffs', null, {}, { hook_event_name: 'toString' }, { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: null, x: 'handoffs' }];
    for (const event of events) {
      for (const kind of ['start', 'tool'] as const) silent(await session.hook(kind, event as object));
    }
    silent(await run(['sh', join(plugin, 'scripts/memory-hook.sh')], { env: session.env, cwd: session.project }));
  });
});

test('every hook works with an empty home, the smallest environment and the smallest handoff', async () => {
  const session = new Session(plugin);
  const smallest = '---\ndate: 2026-03-04\nstatus: active\nprevious: none\n---\n';
  const file = put(join(session.dir, '2026-03-04-a.md'), smallest);
  const common = { session_id: 'abc', transcript_path: join(session.home, 't.jsonl'), cwd: session.project };
  const events: Record<string, object> = {
    SessionStart: { source: 'startup' },
    PreToolUse: { tool_name: 'Write', tool_input: { file_path: file, content: smallest } },
    PostToolUse: { tool_name: 'Write', tool_input: { file_path: file, content: smallest } },
    UserPromptSubmit: { prompt: 'hello' },
    SessionEnd: { reason: 'clear' },
  };
  const { hooks } = JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(hooks).sort(), Object.keys(events).sort());
  const said: string[] = [];
  for (const [name, event] of Object.entries(events)) {
    for (const { type, command } of hooks[name].flatMap((group: { hooks: object[] }) => group.hooks)) {
      assert.equal(type, 'command');
      const result = await run(['sh', '-c', command], {
        env: { ...session.env, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PLUGIN_DATA: join(session.home, 'data') },
        cwd: session.project,
        input: { hook_event_name: name, ...common, ...event },
      });
      assert.deepEqual([result.code, result.err], [0, ''], command);
      assert.ok(result.ms < 10_000, `${command}: ${result.ms} ms`);
      if (result.out.startsWith('{')) JSON.parse(result.out);
      if (command.includes('memory-hook.sh')) said.push(result.out);
    }
  }
  const [start, tool, ...others] = said.map((out) => JSON.parse(out));
  assert.deepEqual(others, []);
  assert.match(start.systemMessage, /downloaded once\.\nUnfinished tasks: 1 here, 1 of them untouched for 14 days or more\.$/);
  assert.match(tool.hookSpecificOutput.additionalContext, /Missing: subject, need, work\./);
  assert.match(readFileSync(join(session.dir, 'index.tsv'), 'utf8'), /2026-03-04-a\.md/);
  assert.equal(session.stored().length, 1);
});

describe('when something is missing or broken', () => {
  test('no Node: one line at session start', async () => {
    const session = new Session(plugin, { PATH: commandsWithoutNode() });
    assert.match(line(await session.start()), /Node 22\.16 or later/);
    silent(await session.write(join(session.dir, 'a.md')));
    assert.ok(!existsSync(session.dataDir));
  });

  test('a Node that cannot even load the hook: the same line', async () => {
    const session = new Session(plugin);
    const bin = join(session.home, 'bin');
    put(join(bin, 'node'), '#!/bin/sh\necho "SyntaxError" >&2\nexit 1\n');
    chmodSync(join(bin, 'node'), 0o755);
    session.env['PATH'] = `${bin}:${SYSTEM_PATH}`;
    assert.match(line(await session.start()), /Node 22\.16 or later/);
    silent(await session.write(join(session.dir, 'a.md')));
  });

  test('Node without SQLite or without FTS5: one line at session start', async () => {
    const without = {
      sqlite: 'process.getBuiltinModule = () => undefined;',
      fts5: 'process.getBuiltinModule = () => ({ DatabaseSync: class { prepare() { return { get() {} } } close() {} } });',
    };
    for (const [name, patch] of Object.entries(without)) {
      const session = new Session(plugin);
      session.env['NODE_OPTIONS'] = `--import=${put(join(session.home, `${name}.mjs`), patch)}`;
      assert.match(line(await session.start()), /Node 22\.16 or later with full-text search .* this is Node v/);
      silent(await session.write(join(session.dir, 'a.md')));
      assert.ok(!existsSync(session.dataDir));
    }
  });

  test('SEAMLESS_MEMORY=off: silence, and nothing is made', async () => {
    for (const env of [{}, { PATH: commandsWithoutNode() }] as Record<string, string>[]) {
      const session = new Session(plugin, { SEAMLESS_MEMORY: 'off', ...env });
      silent(await session.start());
      silent(await session.write(join(session.dir, 'a.md')));
      assert.ok(!existsSync(session.dataDir));
    }
  });

  test('the data directory of another system: one line at session start, and no file is touched', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    writeFileSync(join(session.dataDir, 'system'), 'Plan9\n');
    const file = join(session.dataDir, DATABASE_FILE);
    writeFileSync(`${file}-journal`, 'hot');
    chmodSync(file, 0);
    const look = (): unknown => readdirSync(session.dataDir).map((name) => [name, statSync(join(session.dataDir, name)).mtimeMs]);
    const before = look();
    const said = line(await session.start());
    assert.match(said, /belongs to another operating system; set SEAMLESS_DATA_DIR/);
    silent(await session.write(join(session.dir, 'b.md')));
    silent(await session.shell('ls handoffs'));
    for (const command of [['status'], ['rebuild'], ['import', session.project], ['forget', session.project]]) {
      const result = await session.cli(...command);
      assert.equal(result.code, 1, command[0]);
      assert.match(result.err, /another operating system/);
    }
    assert.deepEqual(look(), before);
  });

  test('a locked database: silence, and the next catch-up repeats', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    const db = openDatabase(settingsIn(session.home));
    db.exec('BEGIN IMMEDIATE');
    const result = await session.write(join(session.dir, 'b.md'));
    silent(result);
    assert.ok(result.ms < 5000);
    silent(await session.start());
    db.exec('COMMIT');
    db.close();
    assert.equal(session.stored().length, 1);
    introduces(await session.start());
    assert.equal(session.stored().length, 2);
  });

  test('a directory that cannot be written: one line at session start that names it', { skip: process.getuid?.() === 0 && 'root may write anywhere' }, async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    chmodSync(session.dataDir, 0o500);
    silent(await session.write(join(session.dir, 'b.md')));
    const said = line(await session.start());
    assert.ok(said.includes(`${session.dataDir} cannot be made or written`), said);
    assert.doesNotMatch(said, /seamless\.log/);
    chmodSync(session.dataDir, 0o700);
    introduces(await session.start());
    assert.equal(session.stored().length, 2);
  });

  test('a directory that cannot be made: the same line', async () => {
    const session = new Session(plugin);
    const dataDir = join(put(join(session.home, 'file'), ''), 'data');
    session.env['SEAMLESS_DATA_DIR'] = dataDir;
    assert.ok(line(await session.start()).includes(`${dataDir} cannot be made or written`));
    silent(await session.write(join(session.dir, 'a.md')));
  });

  test('a rebuild at work, or one that was interrupted: one line that names it', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    writeFileSync(join(session.dataDir, 'rebuilding'), '');
    assert.match(line(await session.start()), /it is being rebuilt; if no rebuild is running, .* run node "[^"]+" rebuild\. Handoffs work without it\.$/);
    silent(await session.write(join(session.dir, 'b.md')));
    rmSync(join(session.dataDir, 'rebuilding'));
    assert.equal(session.stored().length, 1);
  });

  test('a damaged database: one line that names rebuild, which repairs it', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, 'a.md')));
    const file = join(session.dataDir, DATABASE_FILE);
    writeFileSync(file, 'no database '.repeat(1000));
    silent(await session.write(join(session.dir, 'b.md')));
    const said = line(await session.start());
    const command = /run (node "[^"]+" rebuild)\. Handoffs work without it\.$/.exec(said)?.[1];
    assert.ok(command, said);
    const result = await run(['sh', '-c', command], { env: session.env, cwd: session.project });
    assert.equal(result.code, 0, result.err);
    assert.ok(result.ms > 10_000, 'it waits for the others');
    silent(await session.start());
    assert.equal(session.stored().length, 2);
  });

  test('a hook killed while it waits for vectors has stored the text', async () => {
    const session = new Session(plugin);
    session.root = await installPlugin(`
      export const embed = async () => undefined;
      export const fillVectors = (settings, ms) => new Promise(() => setInterval(() => {}, ms));`);
    const result = await session.write(join(session.dir, 'a.md'), QUIET, 1500);
    assert.equal(result.signal, 'SIGKILL');
    assert.equal(session.stored().length, 1);
  });

  test('vectors get what is left of five seconds, after a shell command too', async () => {
    const session = new Session(plugin);
    session.root = await installPlugin(`
      import { appendFileSync } from 'node:fs';
      export const embed = async () => undefined;
      export const fillVectors = async (settings, ms) => appendFileSync(process.env.HOME + '/asked', ms + '\\n');`);
    const asked = (): number[] =>
      existsSync(join(session.home, 'asked')) ? readFileSync(join(session.home, 'asked'), 'utf8').trim().split('\n').map(Number) : [];
    put(join(session.dir, 'a.md'), QUIET);
    introduces(await session.start());
    put(join(session.dir, 'a.md'), QUIET.replace('frozen', 'done'));
    silent(await session.shell('mv x .seamless/handoffs/a.md'));
    assert.equal(asked().length, 1);
    silent(await session.shell('ls .seamless/handoffs'));
    assert.equal(asked().length, 1, 'nothing changed');
    silent(await session.write(join(session.dir, 'b.md')));
    assert.equal(asked().length, 2);
    assert.ok(asked().every((ms) => ms < 5000), `${asked()}`);
  });

  test('an unreadable front matter: stored with its name, the date of the name and its body', async () => {
    const session = new Session(plugin);
    silent(await session.write(join(session.dir, '2026-03-04-a.md'), '---\n{{{ : [\n\nstatus\nThe body speaks of ledgers.\n'));
    const db = openDatabase(settingsIn(session.home));
    assert.deepEqual(all(db, 'SELECT file, date, status, title FROM handoff'), [{ file: '2026-03-04-a.md', date: '2026-03-04', status: '', title: '' }]);
    assert.equal(all(db, "SELECT rowid FROM page WHERE page MATCH 'ledgers'").length, 1);
    db.close();
  });
});

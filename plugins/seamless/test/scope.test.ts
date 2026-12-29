import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groupOf, resolveScope, sessionDirectories, todayGroup, type Scope } from '../src/scope.ts';
import { readSettings, type Environment } from '../src/settings.ts';

const SCRIPTS = fileURLToPath(new URL('../scripts', import.meta.url));

const scopeOf = (env: Environment, start: string): Scope => resolveScope(readSettings(env, start));

/** The answers of in_handoff_scope in handoff-paths.sh for `dirs`. */
function shellAccepts(env: Record<string, string>, start: string, dirs: readonly string[]): boolean[] {
  const program = `script_dir=$1; . "$1/handoff-paths.sh"; resolve_handoff_scope "$2"; shift 2
    for d in "$@"; do if in_handoff_scope "$d"; then echo 1; else echo 0; fi; done`;
  const out = execFileSync('sh', ['-c', program, 'sh', SCRIPTS, start, ...dirs], {
    env: { PATH: process.env['PATH'], ...env },
    encoding: 'utf8',
  });
  return out.trim().split('\n').map((line) => line === '1');
}

describe('todayGroup', () => {
  const H = '/.seamless/handoffs';
  const dirs = [
    `/h/u/p${H}`, `/h/u/p/a${H}`, `/h/u/p/a/b/c/d/e${H}`, `/h/u/p/a/b/c/d/e/f${H}`, `/h/u/p/vendor/a${H}`,
    `/h/u/p/.worktrees/a${H}`, `/h/u/p/a/node_modules${H}`, `/h/u${H}`, `/h${H}`, H, `/h/u/q${H}`, `/h/u/pp${H}`,
    '/h/u/p/handoffs', '/h/u/p/.seamless', '/elsewhere/handoffs', `/elsewhere${H}`, '/box/workspace/handoffs',
    `/h/u/p/a\nb${H}`, `/h/u/p/a b${H}`, `/h/u/p/.git${H}`, `/h/u/p/vendored${H}`, '/',
  ];
  const starts = ['/h/u/p', '/h/u/p/', '/h/u', '/h', '/', '/h/u/p/vendor', '/h/u/p/a/../a/./b', '/elsewhere/x/y'];
  const variables: Record<string, string>[] = [
    {}, { SEAMLESS_ANCESTORS: '0' }, { SEAMLESS_ANCESTORS: '' }, { SEAMLESS_ANCESTORS: '1' },
    { SEAMLESS_HANDOFF_DIR: '/elsewhere/handoffs' }, { SEAMLESS_HANDOFF_DIR: '' }, { SEAMLESS_HANDOFF_DIR: 'handoffs' },
    { SEAMLESS_HANDOFF_DIR: '~/p/handoffs' }, { SEAMLESS_HANDOFF_DIR: '/elsewhere//handoffs/', SEAMLESS_ANCESTORS: '0' },
    { AGENT_WORKING_DIR: '/box' }, { AGENT_WORKING_DIR: '../box', SEAMLESS_ANCESTORS: '0' },
  ];

  test('accepts exactly what in_handoff_scope accepts', () => {
    let compared = 0;
    for (const home of [{ HOME: '/h/u' }, {}] as Record<string, string>[]) {
      for (const variable of variables) {
        for (const start of starts) {
          const env = { ...home, ...variable };
          const scope = scopeOf(env, start);
          const mine = dirs.map((dir) => todayGroup(scope, dir) !== undefined);
          assert.deepEqual(mine, shellAccepts(env, start, dirs), JSON.stringify({ env, start }));
          compared += dirs.length;
        }
      }
    }
    assert.equal(compared, 2 * 11 * 8 * 22);
  });
});

describe('groupOf', () => {
  const H = '/.seamless/handoffs';
  const home = { HOME: '/h/u' };
  const groups = (env: Environment, start: string, dirs: readonly string[]) =>
    dirs.map((dir) => groupOf(scopeOf({ ...home, ...env }, start), dir));
  const four = [`/h/u/p/s${H}`, `/h/u/p/s/deep${H}`, `/h/u/p${H}`, `/h/u/p/s2${H}`];

  test('own, above and other without SEAMLESS_ANCESTORS, and with any value but 0', () => {
    for (const value of [undefined, '', '1', 'no']) {
      assert.deepEqual(groups({ SEAMLESS_ANCESTORS: value }, '/h/u/p/s', four), ['own', 'own', 'above', 'other']);
    }
  });

  test('only own with 0', () => {
    assert.deepEqual(groups({ SEAMLESS_ANCESTORS: '0' }, '/h/u/p/s', four), ['own', 'own', undefined, undefined]);
  });

  test('a directory outside the walk is another project, or hidden with 0', () => {
    const dir = [`/h/u/p/s/vendor/x${H}`];
    assert.deepEqual(groups({}, '/h/u/p/s', dir), ['other']);
    assert.deepEqual(groups({ SEAMLESS_ANCESTORS: '0' }, '/h/u/p/s', dir), [undefined]);
  });

  test('SEAMLESS_HANDOFF_DIR alone is own, everything else another project', () => {
    const env = { SEAMLESS_HANDOFF_DIR: '/w/main' };
    const dirs = ['/w/main', '/w/main/x', '/w/keeper', `/h/u/p/s${H}`];
    assert.deepEqual(groups(env, '/h/u/p/s', dirs), ['own', 'other', 'other', 'other']);
    assert.deepEqual(groups({ ...env, SEAMLESS_ANCESTORS: '0' }, '/h/u/p/s', dirs), ['own', undefined, undefined, undefined]);
  });

  test('SEAMLESS_SEARCH_ROOT widens own when it contains the handoff directory or equals it', () => {
    const limited = { SEAMLESS_HANDOFF_DIR: '/w/main', SEAMLESS_ANCESTORS: '0' };
    const dirs = ['/w/main', '/w/main/x', '/w/keeper', '/w2/keeper'];
    const at = (root: string) => groups({ ...limited, SEAMLESS_SEARCH_ROOT: root }, '/h/u/p', dirs);
    assert.deepEqual(at('/w'), ['own', 'own', 'own', undefined]);
    assert.deepEqual(at('/w/main/'), ['own', 'own', undefined, undefined]);
    for (const ignored of ['/w/keeper', '/w/ma', '/w/main/x', '']) {
      assert.deepEqual(at(ignored), ['own', undefined, undefined, undefined], ignored);
    }
  });

  test('SEAMLESS_SEARCH_ROOT counts only together with SEAMLESS_HANDOFF_DIR', () => {
    assert.deepEqual(
      groups({ SEAMLESS_SEARCH_ROOT: '/h/u', SEAMLESS_ANCESTORS: '0' }, '/h/u/p/s', four),
      ['own', 'own', undefined, undefined],
    );
  });
});

describe('sessionDirectories', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'seamless-scope-')));
  after(() => rmSync(base, { recursive: true, force: true }));
  const H = '.seamless/handoffs';
  for (const dir of ['p', 'p/s', 'p/s/a/b/c/d/e', 'p/s/a/b/c/d/e/f', 'p/s/vendor/x', 'q', '.']) {
    mkdirSync(join(base, 'u', dir, H), { recursive: true });
  }
  const list = (env: Environment, start: string) => {
    const { dirs, complete } = sessionDirectories(scopeOf({ HOME: join(base, 'u'), ...env }, join(base, start)), Date.now() + 5000);
    assert.equal(complete, true);
    return dirs.map((dir) => dir.slice(base.length + 1).replace(`/${H}`, ''));
  };

  test('lists the location, the directories above below HOME, and those below', () => {
    assert.deepEqual(list({}, 'u/p/s'), ['u/p/s', 'u/p', 'u/p/s/a/b/c/d/e']);
    assert.deepEqual(list({ SEAMLESS_ANCESTORS: '0' }, 'u/p/s'), ['u/p/s', 'u/p/s/a/b/c/d/e']);
  });

  test('lists only SEAMLESS_HANDOFF_DIR when it is set', () => {
    assert.deepEqual(list({ SEAMLESS_HANDOFF_DIR: join(base, 'u/q', H) }, 'u/p/s'), ['u/q']);
  });

  test('takes a link at the startup directory and above, and only real directories below', () => {
    const away = join(base, 'away');
    mkdirSync(join(away, H), { recursive: true });
    const linked = (dir: string, target: string): void => {
      mkdirSync(join(base, 'l', dir, '..'), { recursive: true });
      symlinkSync(join(away, target), join(base, 'l', dir));
    };
    linked(H, H);
    linked('s/.seamless', '.seamless');
    linked(`s/one/${H}`, H);
    linked('s/two/.seamless', '.seamless');
    linked('s/three', '');
    mkdirSync(join(base, 'l/s/four', H), { recursive: true });
    assert.deepEqual(list({}, 'l/s'), ['l/s', 'l', 'l/s/four']);
    assert.deepEqual(list({ AGENT_WORKING_DIR: '/none' }, 'l/s'), ['l/s', 'l', 'l/s/four']);
  });

  test('says when the time ran out', () => {
    const scope = scopeOf({ HOME: join(base, 'u') }, join(base, 'u/p/s'));
    const { dirs, complete } = sessionDirectories(scope, Date.now() - 1);
    assert.equal(complete, false);
    assert.equal(dirs.length, 2);
  });
});

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FORGET_SCAN_MS, SESSION_FORGET_MS } from '../../src/session-lifetime.ts';
import { TICKET_TTL_MS } from '../../src/broker/tickets.ts';
import { missingDependencies, type SystemProbe } from '../../src/hooks/diagnostics.ts';
import { hookLogPath } from '../../src/hooks/log.ts';
import { exitTrapLine, pathLine, sessionStart, sharedDirLine, stateDirLine, SWEEP_AGE_MS } from '../../src/hooks/session-start.ts';
import { markTicket } from '../../src/coexist/markers.ts';
import { markerPath, registryPath, sharedSessionDir } from '../../src/coexist/paths.ts';
import { readEntry, writeEntry } from '../../src/coexist/registry.ts';
import { BRIDGE_NAME, lastSeenPath, sessionDir } from '../../src/paths.ts';
import { readSessionInfo, touchLastSeen } from '../../src/session-files.ts';
import { context as hookContext, OTHER_SESSION_ID, sandbox, selfEntry, SESSION_ID, type Sandbox } from './helpers.ts';
import type { HookInput } from '../../src/hooks/common.ts';
import type { Environment } from '../../src/paths.ts';

/** The bw these tests set through the bw_path setting; only the probe below knows it. */
const BW = '/opt/bitwarden-cli/bin/bw';

/** A hook context whose bw_path setting names BW, so a probe that knows BW finds bw. */
function context(stateDir: string, hookInput: HookInput, env: Environment = {}) {
  return hookContext(stateDir, hookInput, { BW_BRIDGE_BW_PATH: BW, ...env });
}

/** A probe that sees exactly the given files and executables, and BW unless `bw` is false. */
function probe(platform: NodeJS.Platform, files: readonly string[] = [], executables: readonly string[] = [], bw = true): SystemProbe {
  const known = (path: string): boolean => bw && path === BW;
  return {
    platform,
    isFile: (path) => known(path) || files.includes(path) || executables.includes(path),
    isExecutable: (path) => known(path) || executables.includes(path),
  };
}

const MAC_READY = probe('darwin', [], ['/usr/bin/osascript']);

let box: Sandbox;
let envFile: string;

beforeEach(() => {
  box = sandbox();
  envFile = join(box.root, 'claude-env.sh');
});

afterEach(() => {
  box.cleanup();
});

function input(sessionId: unknown = SESSION_ID) {
  return { hook_event_name: 'SessionStart', session_id: sessionId, transcript_path: '/t.jsonl', cwd: '/work', source: 'startup' };
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

describe('sessionStart: session directory and env lines', () => {
  test('creates the session directory 0700', () => {
    const out = sessionStart(context(box.stateDir, input(), { CLAUDE_ENV_FILE: envFile }), MAC_READY);
    assert.equal(out, undefined);
    assert.equal(mode(sessionDir(box.stateDir, SESSION_ID)), 0o700);
  });

  test('a file without a final newline gets one before the lines', () => {
    writeFileSync(envFile, 'export OTHER=1');
    sessionStart(context(box.stateDir, input(), { CLAUDE_ENV_FILE: envFile }), MAC_READY);
    assert.equal(
      readFileSync(envFile, 'utf8'),
      ['export OTHER=1', stateDirLine(box.stateDir), sharedDirLine(box.sharedDir), pathLine('/plugin-root'), exitTrapLine('/plugin-root'), ''].join('\n'),
    );
  });

  test('the lines quote a state directory holding a single quote and a plugin root holding expansions, and a shell sources them', () => {
    const quoted = sandbox("bw-bridge-it's-");
    try {
      const file = join(quoted.root, 'claude-env.sh');
      const root = '/plugins/a"b$c`d\\e';
      sessionStart({ ...context(quoted.stateDir, input(), { CLAUDE_ENV_FILE: file }), pluginRoot: root }, MAC_READY);
      const run = spawnSync('/bin/sh', ['-c', `. "$1"; printf '%s\\n%s\\n%s' "$BW_BRIDGE_STATE_DIR" "$CLAUDE_SECRET_BRIDGES_DIR" "$PATH"`, 'sh', file], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin' },
      });
      assert.equal(run.stdout, `${quoted.stateDir}\n${quoted.sharedDir}\n${root}/bin:/usr/bin:/bin`);
    } finally {
      quoted.cleanup();
    }
  });

  test('without CLAUDE_ENV_FILE the directory is still created and nothing fails', () => {
    assert.equal(sessionStart(context(box.stateDir, input(), {}), MAC_READY), undefined);
    assert.equal(existsSync(sessionDir(box.stateDir, SESSION_ID)), true);
    assert.equal(sessionStart(context(box.stateDir, input(), { CLAUDE_ENV_FILE: '' }), MAC_READY), undefined);
  });

  test('an invalid session id creates nothing and writes no line', () => {
    assert.equal(sessionStart(context(box.stateDir, input('../escape'), { CLAUDE_ENV_FILE: envFile }), MAC_READY), undefined);
    assert.equal(existsSync(envFile), false);
    assert.equal(existsSync(join(box.stateDir, 'escape')), false);
    assert.equal(sessionStart(context(box.stateDir, input(7), { CLAUDE_ENV_FILE: envFile }), MAC_READY), undefined);
    assert.equal(existsSync(envFile), false);
  });

  test('sweeps sessions not seen for more than 7 days, keeping recent ones and the current one', () => {
    const now = Date.parse('2026-10-28T12:00:00.000Z');
    touchLastSeen(box.stateDir, OTHER_SESSION_ID, now - SWEEP_AGE_MS - 60_000);
    touchLastSeen(box.stateDir, 'session-2222-test', now - SWEEP_AGE_MS + 60_000);
    touchLastSeen(box.stateDir, SESSION_ID, now - SWEEP_AGE_MS - 60_000);
    sessionStart(context(box.stateDir, input(), {}), MAC_READY, now);
    assert.equal(existsSync(sessionDir(box.stateDir, OTHER_SESSION_ID)), false);
    assert.equal(existsSync(sessionDir(box.stateDir, 'session-2222-test')), true);
    assert.equal(statSync(lastSeenPath(box.stateDir, SESSION_ID)).mtimeMs, now, 'the current session is marked live');
  });

  test('the sweep waits an hour longer than the broker: 7 d + 30 min ago is kept, 7 d + 1 h + 1 min ago is swept', () => {
    const now = Date.parse('2026-10-28T12:00:00.000Z');
    const day = 24 * 60 * 60 * 1000;
    const minute = 60_000;
    touchLastSeen(box.stateDir, 'session-2222-test', now - 7 * day - 30 * minute);
    touchLastSeen(box.stateDir, OTHER_SESSION_ID, now - 7 * day - 61 * minute);
    sessionStart(context(box.stateDir, input(), {}), MAC_READY, now);
    assert.equal(existsSync(sessionDir(box.stateDir, 'session-2222-test')), true);
    assert.equal(existsSync(sessionDir(box.stateDir, OTHER_SESSION_ID)), false);
  });

  test('the broker forgets a session before the sweep can remove its marker, even after a redeem late in a ticket\'s life', () => {
    // The broker's clock is its last request, which can follow the last hook by up to a ticket's lifetime,
    // and its scan finds a quiet session up to one scan interval after the forget age.
    const latest = SESSION_FORGET_MS + TICKET_TTL_MS + FORGET_SCAN_MS;
    assert.ok(latest < SWEEP_AGE_MS, `${SESSION_FORGET_MS} + ${TICKET_TTL_MS} + ${FORGET_SCAN_MS} < ${SWEEP_AGE_MS}`);
    assert.equal(SWEEP_AGE_MS, SESSION_FORGET_MS + 3_600_000);
  });

  test('a session directory without last-seen is swept by its own mtime', () => {
    const now = Date.parse('2026-10-28T12:00:00.000Z');
    const old = sessionDir(box.stateDir, OTHER_SESSION_ID);
    const recent = sessionDir(box.stateDir, 'session-2222-test');
    mkdirSync(old, { recursive: true });
    mkdirSync(recent, { recursive: true });
    const stale = new Date(now - SWEEP_AGE_MS - 60_000);
    const fresh = new Date(now - SWEEP_AGE_MS + 60_000);
    utimesSync(old, stale, stale);
    utimesSync(recent, fresh, fresh);
    sessionStart(context(box.stateDir, input(), {}), MAC_READY, now);
    assert.equal(existsSync(old), false);
    assert.equal(existsSync(recent), true);
  });

  test('a non-session entry in the sessions directory is left alone', () => {
    const stray = join(box.stateDir, 'sessions', 'not a session');
    mkdirSync(stray, { recursive: true });
    const stale = new Date(0);
    utimesSync(stray, stale, stale);
    sessionStart(context(box.stateDir, input(), {}), MAC_READY);
    assert.equal(existsSync(stray), true);
  });
});

describe('SessionStart env lines and session files', () => {
  test('appends the state directory, shared directory, PATH and exit-trap lines once', () => {
    const ctx = { ...context(box.stateDir, { ...input(), cwd: '/work/site' }, { CLAUDE_ENV_FILE: envFile }), pluginRoot: '/plugins/op bridge' };
    sessionStart(ctx, MAC_READY);
    sessionStart(ctx, MAC_READY);
    assert.equal(
      readFileSync(envFile, 'utf8'),
      [
        `export BW_BRIDGE_STATE_DIR='${box.stateDir}'`,
        `export CLAUDE_SECRET_BRIDGES_DIR='${box.sharedDir}'`,
        'export PATH="/plugins/op bridge/bin:$PATH"',
        "[ -f '/plugins/op bridge/bin/exit-trap.sh' ] && . '/plugins/op bridge/bin/exit-trap.sh'",
        '',
      ].join('\n'),
    );
  });

  test('without a plugin root only the state and shared directory lines are written', () => {
    sessionStart({ ...context(box.stateDir, input(), { CLAUDE_ENV_FILE: envFile }), pluginRoot: '' }, MAC_READY);
    assert.equal(readFileSync(envFile, 'utf8'), `${stateDirLine(box.stateDir)}\n${sharedDirLine(box.sharedDir)}\n`);
  });

  test('paths holding a line break still get each line once, and a shell sources them', () => {
    const broken = sandbox('bw-bridge-line\nbreak-');
    try {
      const file = join(broken.root, 'claude-env.sh');
      const root = '/plugins/op\nbridge';
      const ctx = { ...context(broken.stateDir, input(), { CLAUDE_ENV_FILE: file }), pluginRoot: root };
      sessionStart(ctx, MAC_READY);
      sessionStart(ctx, MAC_READY);
      assert.equal(readFileSync(file, 'utf8'), [stateDirLine(broken.stateDir), sharedDirLine(broken.sharedDir), pathLine(root), exitTrapLine(root), ''].join('\n'));
      const run = spawnSync('/bin/sh', ['-c', `. "$1"; printf '%s' "$BW_BRIDGE_STATE_DIR"; printf '%s' "$PATH" >&2`, 'sh', file], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin' },
      });
      assert.equal(run.stdout, broken.stateDir);
      assert.equal(run.stderr, `${root}/bin:/usr/bin:/bin`, 'one <root>/bin on PATH');
    } finally {
      broken.cleanup();
    }
  });

  test('pathLine escapes what a double-quoted string would expand', () => {
    assert.equal(pathLine('/a"b$c`d\\e'), 'export PATH="/a\\"b\\$c\\`d\\\\e/bin:$PATH"');
    assert.equal(stateDirLine("/it's"), "export BW_BRIDGE_STATE_DIR='/it'\\''s'");
    assert.equal(sharedDirLine("/it's"), "export CLAUDE_SECRET_BRIDGES_DIR='/it'\\''s'");
    assert.equal(exitTrapLine('/p'), "[ -f '/p/bin/exit-trap.sh' ] && . '/p/bin/exit-trap.sh'");
  });

  test('records the start directory and touches last-seen', () => {
    sessionStart(context(box.stateDir, { ...input(), cwd: '/work/site' }, {}), MAC_READY, 7_000_000);
    assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), { cwd: '/work/site', sharedDir: box.sharedDir });
    assert.equal(statSync(lastSeenPath(box.stateDir, SESSION_ID)).mtimeMs, 7_000_000);
  });

  test('records the shared directory whatever the cwd, keeping a start directory recorded before', () => {
    sessionStart(context(box.stateDir, { ...input(), cwd: '' }, {}), MAC_READY);
    assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), { sharedDir: box.sharedDir }, 'no cwd yet');
    sessionStart(context(box.stateDir, { ...input(), cwd: '/work/site' }, {}), MAC_READY);
    const moved = join(box.root, 'other-shared');
    sessionStart({ ...context(box.stateDir, { ...input(), cwd: undefined }, {}), sharedDir: moved }, MAC_READY);
    assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), { cwd: '/work/site', sharedDir: moved }, 'a resumed session in another environment');
  });

  test('the sweep keys on last-seen, not on the directory mtime', () => {
    const now = 100 * SWEEP_AGE_MS;
    touchLastSeen(box.stateDir, OTHER_SESSION_ID, now - SWEEP_AGE_MS - 1);
    const fresh = new Date(now);
    utimesSync(sessionDir(box.stateDir, OTHER_SESSION_ID), fresh, fresh);
    sessionStart(context(box.stateDir, input(), {}), MAC_READY, now);
    assert.equal(existsSync(sessionDir(box.stateDir, OTHER_SESSION_ID)), false);
  });
});

describe('SessionStart and the shared directory', () => {
  test('registers this bridge, 0700 directories, one shared line after two runs', () => {
    const env = { CLAUDE_ENV_FILE: envFile };
    sessionStart(context(box.stateDir, input(), env), MAC_READY);
    sessionStart(context(box.stateDir, input(), env), MAC_READY);
    assert.deepEqual(readEntry(box.sharedDir, SESSION_ID, BRIDGE_NAME), selfEntry(box.stateDir, env));
    assert.equal(mode(box.sharedDir), 0o700);
    assert.equal(mode(sharedSessionDir(box.sharedDir, SESSION_ID)), 0o700);
    const lines = readFileSync(envFile, 'utf8').split('\n');
    assert.equal(lines.filter((line) => line === sharedDirLine(box.sharedDir)).length, 1);
  });

  test('sweeps an old shared session directory and keeps a fresh one and the current one', () => {
    const now = Date.parse('2026-10-28T12:00:00.000Z');
    const stale = new Date(now - SWEEP_AGE_MS - 60_000);
    const fresh = new Date(now - SWEEP_AGE_MS + 60_000);
    const old = { bridge: '1password-bridge', socket: '/s/broker-v4.sock', v: 4, ticket_prefix: 'tkt_' };
    writeEntry(box.sharedDir, OTHER_SESSION_ID, old);
    markTicket(box.sharedDir, OTHER_SESSION_ID, '1password-bridge', 'tkt_aaaaaaaaaaaaaaaa');
    writeEntry(box.sharedDir, 'session-2222-test', old);
    for (const path of [
      registryPath(box.sharedDir, OTHER_SESSION_ID, '1password-bridge'),
      markerPath(box.sharedDir, OTHER_SESSION_ID, '1password-bridge'),
      join(sharedSessionDir(box.sharedDir, OTHER_SESSION_ID), 'bridges'),
      join(sharedSessionDir(box.sharedDir, OTHER_SESSION_ID), 'masked'),
      sharedSessionDir(box.sharedDir, OTHER_SESSION_ID),
      join(sharedSessionDir(box.sharedDir, 'session-2222-test'), 'bridges'),
      sharedSessionDir(box.sharedDir, 'session-2222-test'),
    ]) {
      utimesSync(path, stale, stale);
    }
    utimesSync(registryPath(box.sharedDir, 'session-2222-test', '1password-bridge'), fresh, fresh);
    sessionStart(context(box.stateDir, input(), {}), MAC_READY, now);
    assert.equal(existsSync(sharedSessionDir(box.sharedDir, OTHER_SESSION_ID)), false);
    assert.equal(existsSync(sharedSessionDir(box.sharedDir, 'session-2222-test')), true);
    assert.equal(existsSync(sharedSessionDir(box.sharedDir, SESSION_ID)), true);
  });

  test('a shared directory that cannot be created is logged, and the env lines are still written', () => {
    mkdirSync(box.root, { recursive: true });
    writeFileSync(box.sharedDir, '');
    sessionStart(context(box.stateDir, input(), { CLAUDE_ENV_FILE: envFile }), MAC_READY);
    assert.equal(
      readFileSync(envFile, 'utf8'),
      [stateDirLine(box.stateDir), sharedDirLine(box.sharedDir), pathLine('/plugin-root'), exitTrapLine('/plugin-root'), ''].join('\n'),
    );
    const steps = readFileSync(hookLogPath(box.stateDir), 'utf8')
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as Record<string, unknown>)['step']);
    assert.ok(steps.includes('shared'), steps.join(','));
    assert.ok(steps.includes('registry'), steps.join(','));
    assert.ok(existsSync(sessionDir(box.stateDir, SESSION_ID)));
  });
});

describe('sessionStart: diagnostics', () => {
  test('macOS with bw and osascript and no 1Password app: nothing', () => {
    assert.equal(sessionStart(context(box.stateDir, input(), {}), MAC_READY), undefined);
  });

  test('macOS without bw: systemMessage and additionalContext name the install command and the setting', () => {
    const out = sessionStart(hookContext(box.stateDir, input(), { PATH: '/usr/bin:/bin' }), probe('darwin', [], ['/usr/bin/osascript'], false));
    assert.ok(out?.systemMessage?.startsWith('bitwarden-bridge: '), out?.systemMessage);
    assert.ok(out?.systemMessage?.includes('npm install -g @bitwarden/cli'), out?.systemMessage);
    assert.ok(out?.systemMessage?.includes('bw_path'), out?.systemMessage);
    assert.ok(!/1password/i.test(out?.systemMessage ?? ''), out?.systemMessage);
    assert.equal(out?.hookSpecificOutput?.hookEventName, 'SessionStart');
    const ctx = out?.hookSpecificOutput?.additionalContext ?? '';
    assert.ok(ctx.includes(out?.systemMessage ?? '?'));
    assert.ok(ctx.includes('tickets cannot be issued or redeemed'), ctx);
  });

  test('bw on PATH, no setting: nothing', () => {
    const p = probe('darwin', [], ['/usr/bin/osascript', '/opt/tools/bw'], false);
    assert.equal(sessionStart(hookContext(box.stateDir, input(), { PATH: '/usr/bin:/opt/tools' }), p), undefined);
  });

  test('bw absent from PATH but set through CLAUDE_PLUGIN_OPTION_BW_PATH to an executable: no note', () => {
    const p = probe('darwin', [], ['/usr/bin/osascript', '/srv/cli/bw'], false);
    assert.equal(sessionStart(hookContext(box.stateDir, input(), { PATH: '/usr/bin', CLAUDE_PLUGIN_OPTION_BW_PATH: '/srv/cli/bw' }), p), undefined);
    assert.equal(sessionStart(hookContext(box.stateDir, input(), { PATH: '/usr/bin', BW_BRIDGE_BW_PATH: '/srv/cli/bw' }), p), undefined);
  });

  test('a setting left as an unsubstituted ${...} placeholder is no setting: bw on PATH is used, no note', () => {
    const p = probe('darwin', [], ['/usr/bin/osascript', '/opt/tools/bw'], false);
    const placeholder = '${user_config.bw_path}';
    assert.equal(sessionStart(hookContext(box.stateDir, input(), { PATH: '/opt/tools', CLAUDE_PLUGIN_OPTION_BW_PATH: placeholder }), p), undefined);
    assert.equal(sessionStart(hookContext(box.stateDir, input(), { PATH: '/opt/tools', BW_BRIDGE_BW_PATH: placeholder }), p), undefined);
  });

  test('the setting pointing at a missing file: the note names the setting, even with bw on PATH', () => {
    const p = probe('darwin', [], ['/usr/bin/osascript', '/usr/bin/bw'], false);
    const out = sessionStart(hookContext(box.stateDir, input(), { PATH: '/usr/bin', CLAUDE_PLUGIN_OPTION_BW_PATH: '/srv/cli/missing-bw' }), p);
    assert.ok(out?.systemMessage?.includes('bw_path setting (/srv/cli/missing-bw)'), out?.systemMessage);
    assert.ok(out?.systemMessage?.includes('npm install -g @bitwarden/cli'), out?.systemMessage);
    assert.ok(out?.hookSpecificOutput?.additionalContext?.includes('tickets cannot be issued or redeemed'));
  });

  test('a missing bw still lets session-start write its env lines', () => {
    const out = sessionStart(hookContext(box.stateDir, input(), { CLAUDE_ENV_FILE: envFile }), probe('darwin', [], ['/usr/bin/osascript'], false));
    assert.ok(out?.systemMessage?.includes('bw'), out?.systemMessage);
    assert.equal(
      readFileSync(envFile, 'utf8'),
      [stateDirLine(box.stateDir), sharedDirLine(box.sharedDir), pathLine('/plugin-root'), exitTrapLine('/plugin-root'), ''].join('\n'),
    );
  });

  test('macOS without osascript: the window backend is named; tickets can still be issued', () => {
    const out = sessionStart(context(box.stateDir, input(), {}), probe('darwin', [], []));
    assert.ok(out?.systemMessage?.includes('osascript'));
    assert.ok(!out?.systemMessage?.includes('bw_path'));
    const ctx = out?.hookSpecificOutput?.additionalContext ?? '';
    assert.ok(ctx.includes('tickets can be issued but not redeemed: every redeem needs the approval window'), ctx);
    assert.ok(!ctx.includes('cannot be issued'), ctx);
  });

  test('macOS without osascript and bw: tickets can be neither issued nor redeemed', () => {
    const out = sessionStart(hookContext(box.stateDir, input(), {}), probe('darwin', [], [], false));
    assert.ok(out?.systemMessage?.includes('osascript') && out.systemMessage.includes('npm install -g @bitwarden/cli'));
    const ctx = out?.hookSpecificOutput?.additionalContext ?? '';
    assert.ok(ctx.includes('tickets cannot be issued or redeemed'), ctx);
    assert.ok(!ctx.includes('can be issued but'), ctx);
  });

  test('Linux with zenity on PATH and bw: nothing', () => {
    const p = probe('linux', [], ['/opt/tools/zenity']);
    const env = { PATH: '/usr/local/bin::/opt/tools' };
    assert.deepEqual(missingDependencies({ ...env, BW_BRIDGE_BW_PATH: BW }, p), []);
    assert.equal(sessionStart(context(box.stateDir, input(), env), p), undefined);
  });

  test('Linux without zenity: the window backend is named; tickets can still be issued', () => {
    const p = probe('linux', [], []);
    const out = sessionStart(context(box.stateDir, input(), { PATH: '/usr/bin' }), p);
    assert.ok(out?.systemMessage?.includes('zenity'));
    assert.ok(!out?.systemMessage?.includes('bw_path'));
    const ctx = out?.hookSpecificOutput?.additionalContext ?? '';
    assert.ok(ctx.includes('tickets can be issued but not redeemed: every redeem needs the approval window'), ctx);
    assert.ok(!ctx.includes('cannot be issued'), ctx);
  });

  test('Linux without bw: the install command is named; tickets can be neither issued nor redeemed', () => {
    const p = probe('linux', [], ['/usr/bin/zenity'], false);
    const out = sessionStart(hookContext(box.stateDir, input(), { PATH: '/usr/bin' }), p);
    assert.ok(out?.systemMessage?.includes('npm install -g @bitwarden/cli'));
    assert.ok(!out?.systemMessage?.includes('zenity'));
    assert.ok(out?.hookSpecificOutput?.additionalContext?.includes('tickets cannot be issued or redeemed'));
  });

  test('another platform is reported as unsupported; tickets can be neither issued nor redeemed', () => {
    const out = sessionStart(context(box.stateDir, input(), {}), probe('win32'));
    assert.ok(out?.systemMessage?.includes('not supported'));
    assert.ok(out?.hookSpecificOutput?.additionalContext?.includes('not supported'));
    assert.ok(out?.hookSpecificOutput?.additionalContext?.includes('tickets cannot be issued or redeemed'));
  });

  test('diagnostics still run for an invalid session id', () => {
    const out = sessionStart(context(box.stateDir, input('../x'), {}), probe('win32'));
    assert.ok(out?.systemMessage?.includes('not supported'));
  });
});

import { describe, test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markTicket } from '../src/coexist/markers.ts';
import { markerDir } from '../src/coexist/paths.ts';

const TRAP = fileURLToPath(new URL('../bin/exit-trap.sh', import.meta.url));
const SESSION = 'session-0000-test';
const TICKET = 'tkt_aaaaaaaaaaaaaaaa';
const SHELLS = ['/bin/sh', 'dash', 'bash', 'zsh'];

function installed(shell: string): boolean {
  return spawnSync('sh', ['-c', `command -v ${shell}`]).status === 0;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `before`, sources the trap (`times` times), then runs `script`; stdout, stderr and the status apart. */
function run(shell: string, script: string, env: Record<string, string>, options: { before?: string; times?: number } = {}): Run {
  const sources = Array.from({ length: options.times ?? 1 }, () => '. "$1";').join(' ');
  const result = spawnSync(shell, ['-c', `${options.before ?? ''}\n${sources} ${script}`, 'exit-trap-test', TRAP], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ...env },
    encoding: 'utf8',
    // stdin stays closed: on a socket stdin with SHLVL below 2, bash takes itself for a remote
    // shell and reads the user's ~/.bashrc, whose output would land in stderr.
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

interface Box {
  shared: string;
  state: string;
  env: Record<string, string>;
  cleanup(): void;
}

/** A shared directory and a 0.3.0 state directory, both named in the environment, without markers. */
function box(): Box {
  const root = mkdtempSync(join(tmpdir(), 'op-trap-'));
  const shared = join(root, 'shared');
  const state = join(root, 'state');
  return {
    shared,
    state,
    env: { CLAUDE_SECRET_BRIDGES_DIR: shared, OP_BRIDGE_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: SESSION },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** The 0.3.0 marker: `<state>/sessions/<id>/masked`, a file. */
function legacyMarker(b: Box): string {
  const dir = join(b.state, 'sessions', SESSION);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'masked');
  writeFileSync(path, `${TICKET}\n`);
  return path;
}

const KEPT: Run = { status: 3, stdout: 'out\n', stderr: '' };
const TURNED: Run = { status: 0, stdout: 'out\n\n[exit 3]\n', stderr: '' };

describe('bin/exit-trap.sh', () => {
  for (const shell of SHELLS) {
    // Every case of a shell that is not installed is registered as skipped, so the report shows it.
    const skip = installed(shell) ? false : `${shell} not installed`;
    const test = (name: string, fn: () => void): void => {
      nodeTest(name, { skip }, fn);
    };

    test(`${shell}: without a session id the status is kept, markers or not`, () => {
      const b = box();
      try {
        markTicket(b.shared, SESSION, '1password-bridge', TICKET);
        legacyMarker(b);
        const env = { CLAUDE_SECRET_BRIDGES_DIR: b.shared, OP_BRIDGE_STATE_DIR: b.state };
        assert.deepEqual(run(shell, 'echo out; exit 3', env), KEPT);
      } finally {
        b.cleanup();
      }
    });

    test(`${shell}: a missing or empty masked directory keeps the status`, () => {
      const b = box();
      try {
        assert.deepEqual(run(shell, 'echo out; exit 3', b.env), KEPT, 'nothing exists');
        mkdirSync(join(b.shared, 'sessions', SESSION), { recursive: true });
        assert.deepEqual(run(shell, 'echo out; exit 3', b.env), KEPT, 'masked/ missing');
        mkdirSync(markerDir(b.shared, SESSION), { recursive: true });
        assert.deepEqual(run(shell, 'echo out; exit 3', b.env), KEPT, 'masked/ empty');
      } finally {
        b.cleanup();
      }
    });

    for (const bridge of ['1password-bridge', 'bitwarden-bridge']) {
      test(`${shell}: a marker of ${bridge} turns a failure into [exit N]`, () => {
        const b = box();
        try {
          markTicket(b.shared, SESSION, bridge, TICKET);
          assert.deepEqual(run(shell, 'echo out; exit 3', b.env), TURNED);
          const sharedOnly = { CLAUDE_SECRET_BRIDGES_DIR: b.shared, CLAUDE_CODE_SESSION_ID: SESSION };
          assert.deepEqual(run(shell, 'echo out; exit 3', sharedOnly), TURNED, 'without OP_BRIDGE_STATE_DIR');
          assert.deepEqual(run(shell, 'echo out', b.env), { status: 0, stdout: 'out\n', stderr: '' }, 'a success is untouched');
        } finally {
          b.cleanup();
        }
      });
    }

    test(`${shell}: the 0.3.0 marker alone turns a failure into [exit N]`, () => {
      const b = box();
      try {
        legacyMarker(b);
        assert.deepEqual(run(shell, 'echo out; exit 3', b.env), TURNED);
        const stateOnly = { OP_BRIDGE_STATE_DIR: b.state, CLAUDE_CODE_SESSION_ID: SESSION };
        assert.deepEqual(run(shell, 'echo out; exit 3', stateOnly), TURNED, 'without CLAUDE_SECRET_BRIDGES_DIR');
        assert.deepEqual(run(shell, 'echo out', b.env), { status: 0, stdout: 'out\n', stderr: '' }, 'a success is untouched');
      } finally {
        b.cleanup();
      }
    });

    test(`${shell}: a shared marker and the 0.3.0 marker together give one [exit N]`, () => {
      const b = box();
      try {
        markTicket(b.shared, SESSION, '1password-bridge', TICKET);
        legacyMarker(b);
        assert.deepEqual(run(shell, 'echo out; exit 3', b.env), TURNED);
      } finally {
        b.cleanup();
      }
    });

    test(`${shell}: sourcing the trap twice still gives one [exit N]`, () => {
      const b = box();
      try {
        markTicket(b.shared, SESSION, 'bitwarden-bridge', TICKET);
        assert.deepEqual(run(shell, 'echo out; exit 3', b.env, { times: 2 }), TURNED);
        assert.deepEqual(run(shell, 'echo out; exit 3', { ...b.env, CLAUDE_CODE_SESSION_ID: 'session-9999-none' }, { times: 2 }), KEPT, 'no marker');
      } finally {
        b.cleanup();
      }
    });

    test(`${shell}: a command that fails under set -e is treated the same way`, () => {
      const b = box();
      const script = 'set -e; echo out; false; echo after';
      try {
        assert.deepEqual(run(shell, script, b.env), { status: 1, stdout: 'out\n', stderr: '' }, 'no marker');
        markTicket(b.shared, SESSION, '1password-bridge', TICKET);
        assert.deepEqual(run(shell, script, b.env), { status: 0, stdout: 'out\n\n[exit 1]\n', stderr: '' }, 'marker');
      } finally {
        b.cleanup();
      }
    });

    test(`${shell}: a marker the command itself creates is seen at exit`, () => {
      const b = box();
      const dir = markerDir(b.shared, SESSION);
      try {
        assert.deepEqual(run(shell, `echo out; mkdir -p "${dir}" && touch "${dir}/1password-bridge"; exit 3`, b.env), TURNED);
      } finally {
        b.cleanup();
      }
    });

    test(`${shell}: a command that sets PATH to a directory without ls still gets [exit N]`, () => {
      const b = box();
      try {
        const empty = join(b.shared, 'empty-bin');
        mkdirSync(empty, { recursive: true });
        markTicket(b.shared, SESSION, '1password-bridge', TICKET);
        assert.deepEqual(run(shell, `PATH="${empty}"; echo out; exit 3`, b.env), TURNED);
      } finally {
        b.cleanup();
      }
    });

    if (shell === 'zsh') {
      test(`${shell}: with setopt nomatch, a missing or empty masked directory prints no glob error`, () => {
        const b = box();
        try {
          assert.deepEqual(run(shell, 'echo out; exit 3', b.env, { before: 'setopt nomatch' }), KEPT, 'masked/ missing');
          mkdirSync(markerDir(b.shared, SESSION), { recursive: true });
          assert.deepEqual(run(shell, 'echo out; exit 3', b.env, { before: 'setopt nomatch' }), KEPT, 'masked/ empty');
        } finally {
          b.cleanup();
        }
      });
    }

    if (shell === 'zsh' || shell === 'bash') {
      test(`${shell}: an alias of ls defined before sourcing does not count as a marker`, () => {
        const b = box();
        const before = shell === 'bash' ? "shopt -s expand_aliases\nalias ls='echo x'" : "alias ls='echo x'";
        try {
          mkdirSync(markerDir(b.shared, SESSION), { recursive: true });
          assert.deepEqual(run(shell, 'echo out; exit 3', b.env, { before }), KEPT);
        } finally {
          b.cleanup();
        }
      });
    }
  }
});

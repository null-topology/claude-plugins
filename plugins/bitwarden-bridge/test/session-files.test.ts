import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync, writeFileSync } from 'node:fs';
import { lastSeenPath, sessionInfoPath } from '../src/paths.ts';
import { readSessionInfo, touchLastSeen, writeSessionInfo } from '../src/session-files.ts';
import { sandbox, SESSION_ID } from './hooks/helpers.ts';

describe('session files', () => {
  test('touchLastSeen creates the file and moves its mtime', () => {
    const box = sandbox();
    try {
      touchLastSeen(box.stateDir, SESSION_ID, 1_000_000);
      assert.equal(statSync(lastSeenPath(box.stateDir, SESSION_ID)).mtimeMs, 1_000_000);
      touchLastSeen(box.stateDir, SESSION_ID, 2_000_000);
      assert.equal(statSync(lastSeenPath(box.stateDir, SESSION_ID)).mtimeMs, 2_000_000);
    } finally {
      box.cleanup();
    }
  });

  test('session.json keeps the start directory; a missing or broken file reads as empty', () => {
    const box = sandbox();
    try {
      assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), {});
      writeSessionInfo(box.stateDir, SESSION_ID, { cwd: '/work/repo' });
      assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), { cwd: '/work/repo' });
      for (const broken of ['{"cwd":', '', 'null', '{"cwd":5}']) {
        writeFileSync(sessionInfoPath(box.stateDir, SESSION_ID), broken);
        assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), {}, JSON.stringify(broken));
      }
    } finally {
      box.cleanup();
    }
  });

  test('session.json keeps the shared directory only when it is an absolute, normalized path', () => {
    const box = sandbox();
    try {
      writeSessionInfo(box.stateDir, SESSION_ID, { cwd: '/work/repo', sharedDir: '/state/claude-secret-bridges' });
      assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), { cwd: '/work/repo', sharedDir: '/state/claude-secret-bridges' });
      for (const bad of ['state/claude-secret-bridges', '/state/../claude-secret-bridges', '/state/claude-secret-bridges/', '/state//claude-secret-bridges', '', 5, null]) {
        writeFileSync(sessionInfoPath(box.stateDir, SESSION_ID), JSON.stringify({ cwd: '/work/repo', sharedDir: bad }));
        assert.deepEqual(readSessionInfo(box.stateDir, SESSION_ID), { cwd: '/work/repo' }, JSON.stringify(bad));
      }
    } finally {
      box.cleanup();
    }
  });

  test('the marker functions moved to the shared agreement', async () => {
    const mod: Record<string, unknown> = await import('../src/session-files.ts');
    for (const name of ['readMarker', 'markTicket', 'unmarkTickets']) assert.equal(mod[name], undefined, name);
  });
});

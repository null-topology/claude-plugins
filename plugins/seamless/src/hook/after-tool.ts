/** After a Write, an Edit or a shell command: takes the handoffs it touched into the database. */

import { fillVectors } from '../model/client.ts';
import { resolveScope, todayGroup } from '../scope.ts';
import { cleanPath, type Settings } from '../settings.ts';
import { recordFailure } from '../store/directory.ts';
import { openStore } from '../store/store.ts';
import { storeFile } from '../store/sync.ts';
import { catchUpSession } from './catch-up.ts';
import type { HookEvent, HookOutput } from './output.ts';

/** The handoff an edit went to, when the session's scope has it. */
function editedHandoff(event: HookEvent, settings: Settings): string | undefined {
  const named = event.tool_input?.file_path;
  if (typeof named !== 'string' || !named.endsWith('.md')) return undefined;
  const base = typeof event.cwd === 'string' ? event.cwd : settings.start;
  const path = cleanPath(named.startsWith('/') ? named : `${base}/${named}`);
  const dir = path.slice(0, path.lastIndexOf('/')) || '/';
  return todayGroup(resolveScope(settings), dir) === undefined ? undefined : path;
}

export async function afterTool(event: HookEvent, settings: Settings, deadline: number): Promise<HookOutput> {
  // A command is not parsed: it may have touched any of the session's directories.
  const shell = event.tool_name === 'Bash';
  const path = shell ? undefined : editedHandoff(event, settings);
  if (!shell && path === undefined) return {};

  const opened = openStore(settings);
  if (opened.state !== 'open') return {};
  const { db } = opened;
  try {
    if (path === undefined) {
      const { stored } = catchUpSession(db, resolveScope(settings), deadline);
      if (stored > 0) await fillVectors(settings, deadline - Date.now());
      return {};
    }
    const stored = storeFile(db, path);
    if (!stored?.changed) return {};
    await fillVectors(settings, deadline - Date.now());
    return {};
  } catch (error) {
    recordFailure(settings, error);
    return {};
  } finally {
    db.close();
  }
}

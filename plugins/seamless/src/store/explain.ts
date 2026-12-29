/** Says to a person why the memory does not work. */

import { defaultDataDir, type Settings } from '../settings.ts';
import type { Unavailable } from './directory.ts';

/**
 * What has to stand before a command that is to work on the same data directory: the variable may be
 * set for Claude Code only, and a shell without it means the default one.
 */
function variableFor({ dataDir, home }: Settings): string {
  if (dataDir === undefined || dataDir === defaultDataDir(home)) return '';
  return `SEAMLESS_DATA_DIR="${dataDir.replace(/["$`\\]/g, '\\$&')}" `;
}

/** One sentence without a full stop. `cli` is the path of the command line's bundle. */
export function explain(state: Unavailable, settings: Settings, cli: string): string {
  const command = `${variableFor(settings)}node "${cli}" rebuild`;
  switch (state) {
    case 'off':
      return 'SEAMLESS_MEMORY=off switches it off';
    case 'no-directory':
      return 'neither HOME nor SEAMLESS_DATA_DIR says where to keep it';
    case 'not-writable':
      return `${settings.dataDir} cannot be made or written; give this user the right to, or set SEAMLESS_DATA_DIR to another directory`;
    case 'no-fts5':
      return `it needs Node 22.16 or later with full-text search in its SQLite, and this is Node ${process.version}`;
    case 'other-system':
      return `${settings.dataDir} belongs to another operating system; set SEAMLESS_DATA_DIR to a directory of this one`;
    case 'rebuilding':
      return `it is being rebuilt; if no rebuild is running, one was interrupted: run ${command}`;
    case 'damaged':
      return `its database is damaged; to build it anew from the handoffs, run ${command}`;
    case 'busy':
      return 'another process keeps the database locked; try again';
    case 'failed':
      return `the database cannot be used; ${settings.dataDir}/seamless.log says more if it could be written`;
  }
}

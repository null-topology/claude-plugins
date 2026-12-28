/**
 * SQLite as built into Node. Loaded on demand: a Node without `node:sqlite` must get as far as
 * saying so, and a static import would end the process before the first line runs.
 */

import type * as Sqlite from 'node:sqlite';

export type { DatabaseSync } from 'node:sqlite';

/** The module, or undefined in a Node without it. Loading it prints no ExperimentalWarning. */
export function loadSqlite(): typeof Sqlite | undefined {
  const emitWarning = process.emitWarning;
  process.emitWarning = () => {};
  try {
    return process.getBuiltinModule?.('node:sqlite');
  } catch {
    return undefined;
  } finally {
    process.emitWarning = emitWarning;
  }
}

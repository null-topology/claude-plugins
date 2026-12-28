/** Temporary places and real files for the tests of the store, the hook and the command line. */

import { after } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readSettings, type Environment, type Settings } from '../../src/settings.ts';
import { openStore } from '../../src/store/store.ts';
import type { DatabaseSync } from '../../src/store/sqlite.ts';

/** A new directory that goes when the test file ends. */
export function temporary(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'seamless-test-')));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

/** Settings of a session in `<home>/p`, with the data directory below `home`. */
export const settingsIn = (home: string, env: Environment = {}): Settings =>
  readSettings({ HOME: home, ...env }, join(home, 'p'));

export function openDatabase(settings: Settings): DatabaseSync {
  const opened = openStore(settings);
  if (opened.state !== 'open') throw new Error(`not open: ${opened.state}`);
  return opened.db;
}

/** `count` rows of `SELECT ...`, as plain objects. */
export const all = (db: DatabaseSync, sql: string, ...values: string[]): Record<string, unknown>[] =>
  db.prepare(sql).all(...values).map((row) => ({ ...row }));

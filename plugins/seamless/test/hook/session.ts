/** A session with a home of its own, whose hooks run as Claude Code runs them. */

import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Lists, Status } from '../../src/contract.ts';
import { readSettings, type Settings } from '../../src/settings.ts';
import type { DatabaseSync } from '../../src/store/sqlite.ts';
import { hollowModel } from '../model/helpers.ts';
import { all, openDatabase, put, temporary } from '../store/support.ts';
import { environment, run, type Result } from './plugin.ts';

/** A handoff no hook has anything to say about. */
export const QUIET = '---\ndate: 2026-03-04\nstatus: frozen\nstanding: true\n---\n';

/** A session of the plugin at `root` in `<home>/p`; `env` goes on top of the smallest environment. */
export class Session {
  readonly home = temporary();
  readonly project = join(this.home, 'p');
  readonly dir = join(this.project, '.seamless/handoffs');
  readonly dataDir = join(this.home, '.local/share/seamless');
  readonly env: Record<string, string>;
  root: string;

  constructor(root: string, env: Record<string, string> = {}) {
    this.root = root;
    this.env = environment(this.home, env);
    mkdirSync(this.project);
  }

  get settings(): Settings {
    return readSettings(this.env, this.project);
  }

  hook(kind: 'start' | 'tool', event: object, killAfter?: number): Promise<Result> {
    return run(['sh', join(this.root, 'scripts/memory-hook.sh'), kind], { env: this.env, cwd: this.project, input: event, killAfter });
  }
  start(source = 'startup'): Promise<Result> {
    return this.hook('start', { hook_event_name: 'SessionStart', session_id: 's', cwd: this.project, source });
  }
  /** What follows a tool call that wrote `file`, without writing it. */
  edited(file: string, tool = 'Edit', killAfter?: number): Promise<Result> {
    const event = { hook_event_name: 'PostToolUse', session_id: 's', cwd: this.project, tool_name: tool, tool_input: { file_path: file } };
    return this.hook('tool', event, killAfter);
  }
  write(file: string, content = QUIET, killAfter?: number): Promise<Result> {
    return this.edited(put(file, content), 'Write', killAfter);
  }
  shell(command: string): Promise<Result> {
    return this.hook('tool', { hook_event_name: 'PostToolUse', session_id: 's', cwd: this.project, tool_name: 'Bash', tool_input: { command } });
  }
  cli(...args: string[]): Promise<Result> {
    return run([process.execPath, join(this.root, 'dist/cli.js'), ...args], { env: this.env, cwd: this.project });
  }

  database<T>(work: (db: DatabaseSync) => T): T {
    const db = openDatabase(this.settings);
    try {
      return work(db);
    } finally {
      db.close();
    }
  }
  /** Paths of the stored handoffs, below the home directory. */
  stored(): string[] {
    return this.database((db) =>
      all(db, 'SELECT path FROM handoff ORDER BY path').map((row) => String(row['path']).slice(this.home.length + 1)));
  }
  /** What the file has been told: compared, noted_fields, noted_outcome. */
  marks(file: string): unknown[] {
    const [row] = this.database((db) => all(db, 'SELECT compared, noted_fields, noted_outcome FROM handoff WHERE path = ?', file));
    return Object.values(row!);
  }
  /** Files that pass for the model, for a plugin with a stand-in for the worker. */
  addModel(): this {
    hollowModel(this.settings);
    return this;
  }
}

/** Puts the stand-in for the worker into an installed plugin. */
export function addWorker(root: string): string {
  copyFileSync(new URL('./word-worker.mjs', import.meta.url), join(root, 'dist/worker.js'));
  writeFileSync(join(root, 'dist/package.json'), '{"type":"module"}');
  return root;
}

export const silent = (result: Result): void => assert.deepEqual([result.code, result.out, result.err], [0, '', '']);

/** What a hook after a tool call said to the session. */
export function told(result: Result): string {
  assert.deepEqual([result.code, result.err], [0, '']);
  if (result.out === '') return '';
  const { systemMessage, hookSpecificOutput } = JSON.parse(result.out);
  assert.equal(systemMessage, undefined);
  assert.equal(hookSpecificOutput.hookEventName, 'PostToolUse');
  return hookSpecificOutput.additionalContext;
}

export const FIRST_START =
  'seamless: handoffs of all projects on this system can now be found from every session. SEAMLESS_ANCESTORS=0 limits a session to its own directory and below, SEAMLESS_MEMORY=off switches this off. A 34 MB language model is downloaded once.';

/** What a session start said. */
export function started(result: Result): { first: boolean; user: string; session: string | undefined } {
  assert.deepEqual([result.code, result.err], [0, '']);
  if (result.out === '') return { first: false, user: '', session: undefined };
  const { systemMessage, hookSpecificOutput } = JSON.parse(result.out);
  if (hookSpecificOutput) assert.equal(hookSpecificOutput.hookEventName, 'SessionStart');
  const lines: string[] = systemMessage.split('\n');
  const first = lines[0] === FIRST_START;
  return { first, user: lines.slice(first ? 1 : 0).join('\n'), session: hookSpecificOutput?.additionalContext };
}

/** The date `back` days ago on this machine's clock. */
export function day(back = 0): string {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((number) => String(number).padStart(2, '0')).join('-');
}

export interface Written {
  readonly task?: string;
  readonly ticket?: string;
  readonly date?: string;
  readonly status?: Status | '';
  readonly previous?: string;
  readonly next?: string;
  readonly standing?: boolean;
  readonly related?: readonly string[];
  readonly keyPoints?: readonly string[];
  readonly lists?: Partial<Lists>;
  readonly body?: string;
}

/** The text of a handoff. */
export function handoff({ lists: labelled, related, keyPoints, body = '', ...keys }: Written): string {
  const lists = { ...(keyPoints ? { key_points: keyPoints } : {}), ...labelled };
  const scalars = Object.entries({ date: day(), status: 'active', ...keys }).filter(([, value]) => value !== '');
  return [
    '---',
    ...scalars.map(([key, value]) => `${key}: ${value}`),
    ...(related ? [`related: [${related.join(', ')}]`] : []),
    ...Object.entries(lists).flatMap(([label, texts]) => [`${label}:`, ...texts.map((text) => `  - ${text}`)]),
    '---',
    '',
    '# A task',
    body,
    '',
  ].join('\n');
}

/** Lists that keep the rules, about `thing`: two of one thing are as close as can be. */
export const about = (thing: string): Partial<Lists> => ({
  subject: [`A ${thing} worker that handles every ${thing} order of a customer.`],
  need: [`The ${thing} worker loses its ${thing} when the provider times out.`],
  work: [`Add retries with exponential backoff for each failed ${thing} job.`],
});

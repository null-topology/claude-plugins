/** A home with handoff files, and the tools over them. */

import { join } from 'node:path';
import { DIMENSIONS } from '../../src/contract.ts';
import { createTools, type Answer, type ToolDeps } from '../../src/mcp/tools.ts';
import { readSettings, type Settings } from '../../src/settings.ts';
import { catchUp } from '../../src/store/sync.ts';
import { addVector } from '../fixtures.ts';
import { openDatabase, put, temporary } from '../store/support.ts';

export const CLI = '/plugin/dist/cli.js';
export const HANDOFFS = '.seamless/handoffs';

/** A vector whose cosine with `unit(1)` is `cosine`. */
export const unit = (cosine: number): number[] =>
  [cosine, Math.sqrt(1 - cosine * cosine), ...new Array<number>(DIMENSIONS - 2).fill(0)];

/** Answers every text with the same vector. */
export const embedAll: ToolDeps['embed'] = async (_settings, texts) => texts.map(() => Float32Array.from(unit(1)));
export const embedNone: ToolDeps['embed'] = async () => undefined;

export interface Note {
  readonly [key: string]: string | readonly string[] | undefined;
  readonly body?: string;
}

/** A handoff file with the keys of `note` as its front matter. */
export function handoff({ body = '# Title\n', ...keys }: Note): string {
  const lines = Object.entries(keys).flatMap(([key, value]) =>
    typeof value === 'string' ? [`${key}: ${value}`] : [`${key}:`, ...value!.map((item) => `  - ${item}`)]);
  return ['---', ...lines, '---', body].join('\n');
}

export class Home {
  readonly path: string = temporary();
  /** Where the session starts. */
  readonly start: string = join(this.path, 'work/app');

  /** Writes a handoff of `project`, a directory below the home, and returns its path. */
  write(project: string, file: string, note: Note | string): string {
    return put(join(this.path, project, HANDOFFS, file), typeof note === 'string' ? note : handoff(note));
  }

  settings(env: Record<string, string> = {}): Settings {
    return readSettings({ HOME: this.path, SEAMLESS_DATA_DIR: join(this.path, 'data'), ...env }, this.start);
  }

  /** Stores the handoffs of `projects`, and a vector for each text of `vectors`, by its cosine with the query. */
  store(projects: readonly string[], vectors: Record<string, number> = {}): void {
    const db = openDatabase(this.settings());
    try {
      catchUp(db, projects.map((project) => join(this.path, project, HANDOFFS)), Infinity);
      for (const [text, cosine] of Object.entries(vectors)) addVector(db, text, unit(cosine));
    } finally {
      db.close();
    }
  }

  async call(name: string, args: unknown, env: Record<string, string> = {}, embed = embedNone, caughtUp = true): Promise<Answer> {
    return createTools({ settings: this.settings(env), cli: CLI, embed, caughtUp: () => caughtUp }).call(name, args);
  }

  /** The lines of an answer that is no error, with `~` for the home. */
  async lines(name: string, args: unknown, env: Record<string, string> = {}, embed = embedNone): Promise<string[]> {
    const { text, isError } = await this.call(name, args, env, embed);
    if (isError) throw new Error(text);
    return text.replaceAll(this.path, '~').split('\n');
  }
}

/** The names of the tasks an answer lists, in its order. */
export const names = (lines: readonly string[]): string[] =>
  lines.flatMap((line) => /^- ([^,]+),/.exec(line)?.[1] ?? []);

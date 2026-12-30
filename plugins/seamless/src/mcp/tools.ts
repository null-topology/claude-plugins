/**
 * The tools `similar`, `search`, `history` and `unfinished`, and the server that offers them. Names,
 * descriptions and instructions are read by the model in every session, so they are short.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import manifest from '../../package.json' with { type: 'json' };
import { STATUSES } from '../contract.ts';
import { resolveScope, type Scope } from '../scope.ts';
import { quote } from '../search/present.ts';
import { isForeign } from '../search/words.ts';
import type { Settings } from '../settings.ts';
import { recordFailure, type Unavailable } from '../store/directory.ts';
import { explain } from '../store/explain.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { openStore } from '../store/store.ts';
import { history, MAX_LIMIT, search, similar, STILL_READING, unfinished } from './answers.ts';

const MAX_SENTENCES = 10;
const MAX_TEXT = 500;
const MAX_PATH = 4096;
/** Milliseconds for the vectors of one question. It takes about 500; then the words have to do. */
const EMBED_MS = 10_000;

export const INSTRUCTIONS =
  'Before you start a new task, call `similar` with one to three `need` and `work` sentences that describe it, to learn how earlier work on the same thing went. '
  + '`search` looks through the same handoffs of earlier sessions and wants its query in English, whatever language you work in.';

const hasWord = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

function isDay(text: string): boolean {
  const time = /^\d{4}-\d\d-\d\d$/.test(text) ? Date.parse(text) : NaN;
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(text);
}

// Conditions a schema could hold only as a pattern are checks of our own: not every client takes patterns.
const text = z.string().trim().max(MAX_TEXT, `must be at most ${MAX_TEXT} characters`);
const words = text.refine(hasWord, 'must hold a word');
const filter = text.min(1, 'must not be empty; leave it out instead').optional();
const day = z.string().refine(isDay, 'must be a date like 2026-01-31').optional();
const path = z
  .string('must be the absolute path of a handoff file')
  .max(MAX_PATH, `must be at most ${MAX_PATH} characters`)
  .refine((value) => value.startsWith('/'), 'must be absolute, as the other answers of these tools give it');
const sentences = z.array(words).max(MAX_SENTENCES, `must be at most ${MAX_SENTENCES} sentences`).optional();

function whole(min: number, max: number) {
  const message = `must be a whole number from ${min} to ${max}`;
  return z.number(message).int(message).min(min, message).max(max, message);
}
const limit = whole(1, MAX_LIMIT).default(5).describe('Most tasks per group (own, above, other projects), 1 to 20');

const FILTERS = ['query', 'status', 'ticket', 'task', 'project', 'since', 'until'] as const;

const SCHEMAS = {
  similar: z
    .strictObject({
      subject: sentences.describe('What is worked on, and what it is for: "A payment worker that charges customers for their orders."'),
      need: sentences.describe('What is wrong, missing or unknown: "The payment worker loses a charge when the provider times out."'),
      work: sentences.describe('What is to be done: "Add retries with backoff to a payment worker for failed charges."'),
      setting: sentences.describe('Technologies and environment: "Involves Go, a message queue and a payment API."'),
      path: path.optional().describe('Absolute path of the handoff of the present task, if there is one: its task is left out'),
      limit,
    })
    .refine(({ need, work }) => (need?.length ?? 0) + (work?.length ?? 0) > 0, 'give at least one sentence in `need` or `work`'),
  search: z
    .strictObject({
      query: words.optional().describe('What to look for, in English: a question or keywords of three letters or more. A single name or address, such as `checkout_url`, is looked up as it stands. Ticket keys and file names are found by `ticket` and `task`, not by this'),
      status: z.enum(STATUSES, `must be one of ${STATUSES.join(', ')}`).optional().describe('Status of the newest file of the task'),
      ticket: filter.describe('The whole ticket key, in upper or lower case'),
      task: filter.describe('A part of the task key or of the file name'),
      project: filter.describe('A part of the path of the project directory'),
      since: day.describe('First day, as 2026-01-31'),
      until: day.describe('Last day, as 2026-01-31'),
      limit,
    })
    .refine((args) => FILTERS.some((name) => args[name] !== undefined), `give at least one of ${FILTERS.join(', ')}`)
    .refine(({ since, until }) => !since || !until || since <= until, { path: ['since'], message: 'must not be later than `until`' }),
  history: z.strictObject({
    path: path.describe('Absolute path of any handoff file of the task'),
  }),
  unfinished: z.strictObject({
    older_than_days: whole(1, 36_500).optional().describe('Only tasks untouched for this many days or more'),
    without_status: z.boolean().default(false).describe('true: list instead the tasks whose newest file has no status, mostly old ones'),
    limit,
    skip: whole(0, 1_000_000).default(0).describe('Pass over so many tasks of each group, the longest untouched ones. An answer that leaves tasks out names the number that shows the next ones'),
  }),
} as const;

type ToolName = keyof typeof SCHEMAS;

const DESCRIPTIONS: Record<ToolName, string> = {
  similar:
    'Find earlier tasks like the one you are about to start. Call it before the first step of a new task, as soon as its scope is clear. '
    + 'Describe the task in short English sentences, at least one in `need` or `work`, each understandable alone and without names, dates or ticket keys. '
    + 'Returns, for this project, the directories above it and other projects, the closest tasks with date, status, path, decisions and findings. '
    + 'A closeness of 0.85 or more, in another project 0.87, usually means related work. Read the file of a close one before you repeat its work.',
  search:
    'Search the handoffs of earlier sessions by an English query, by status, ticket, task, project or date, or by several of these at once. '
    + 'Call it when the user refers to past work or you need to know what was done, decided or found. '
    + 'With a query it returns the best matching tasks, each with its path and, where a line of the file shares a word with the query, the best line with its number and heading; without one, all tasks that pass the filters, newest first, with their summaries.',
  history:
    'Show how one task went from day to day: its handoff files, newest first, with status, decisions and findings, and the summary of the newest file. '
    + 'Call it with a path from another answer before you continue or repeat that work.',
  unfinished:
    'List the tasks nobody has closed, the longest untouched first: those whose newest handoff is active, or frozen without a next one. '
    + 'Call it when the user asks what is still open or wants to tidy up.',
};

/** The JSON schema of the arguments, as a client sees it. */
function inputSchema(name: ToolName): Tool['inputSchema'] {
  const { $schema: _, ...schema } = z.toJSONSchema(SCHEMAS[name], { io: 'input' });
  return schema as Tool['inputSchema'];
}

export const TOOL_LIST: readonly Tool[] = (Object.keys(SCHEMAS) as ToolName[]).map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  inputSchema: inputSchema(name),
  annotations: { readOnlyHint: true },
}));

export interface ToolDeps {
  readonly settings: Settings;
  /** Path of the command line's bundle, for the advice to run it. */
  readonly cli: string;
  embed(settings: Settings, texts: readonly string[], timeoutMs: number): Promise<Float32Array[] | undefined>;
  /** Whether the handoffs that were there when the server started have been taken in. */
  caughtUp(): boolean;
}

export interface Answer {
  readonly text: string;
  readonly isError: boolean;
}

const UNKNOWN_PATH =
  'No handoff is known at this path. Give the absolute path of a handoff file, as another answer of these tools names it. '
  + 'A file written a moment ago may not be stored yet.';

/** Ends a call with a message for the model. */
class Refusal extends Error {}

function parse<S extends z.ZodType>(schema: S, args: unknown): z.output<S> {
  const parsed = schema.safeParse(args ?? {});
  if (parsed.success) return parsed.data;
  const { path: at, message } = parsed.error.issues[0]!;
  throw new Refusal(`Wrong arguments: ${quote([...(at.length > 0 ? [at.join('.')] : []), message].join(': '))}`);
}

export function createTools({ settings, cli, embed, caughtUp }: ToolDeps): { call(name: string, args: unknown): Promise<Answer> } {
  const scope = resolveScope(settings);

  const unavailable = (state: Unavailable): Refusal =>
    new Refusal(`The handoff memory does not work: ${explain(state, settings, cli)}. Until then, look through the handoff files themselves.`);

  /** Runs `work` on the database, open for no longer than that. */
  function withMemory<T>(work: (db: DatabaseSync, scope: Scope) => T): T {
    const opened = openStore(settings);
    if (opened.state !== 'open') throw unavailable(opened.state);
    try {
      return work(opened.db, scope);
    } catch (error) {
      throw unavailable(recordFailure(settings, error));
    } finally {
      opened.db.close();
    }
  }

  /** One vector per text, while the database is closed; undefined when they cannot be had. */
  async function vectorsOf(texts: readonly string[]): Promise<Float32Array[] | undefined> {
    // A memory that does not work has no use for them, and its directory may be another system's.
    withMemory(() => undefined);
    return embed(settings, texts, EMBED_MS);
  }

  /** What was just read from the database, marked when that does not hold everything yet. */
  const asOfNow = (answer: string): string => (caughtUp() ? answer : `${answer}\n${STILL_READING}`);

  const tools: Record<ToolName, (args: unknown) => string | Promise<string>> = {
    async similar(input) {
      const args = parse(SCHEMAS.similar, input);
      const texts = [...(args.subject ?? []), ...(args.need ?? []), ...(args.work ?? [])];
      const vectors = await vectorsOf(texts);
      const byText = vectors && new Map(texts.map((sentence, index) => [sentence, vectors[index]!]));
      return asOfNow(withMemory((db) => similar(db, scope, args, byText)));
    },
    async search(input) {
      const args = parse(SCHEMAS.search, input);
      const vectors = args.query === undefined || isForeign(args.query) ? undefined : await vectorsOf([args.query]);
      return asOfNow(withMemory((db) => search(db, scope, args, vectors?.[0])));
    },
    history(input) {
      const args = parse(SCHEMAS.history, input);
      const answer = withMemory((db) => history(db, scope, args.path));
      if (answer === undefined) throw new Refusal(asOfNow(UNKNOWN_PATH));
      return asOfNow(answer);
    },
    unfinished(input) {
      const args = parse(SCHEMAS.unfinished, input);
      return asOfNow(withMemory((db) => unfinished(db, scope, args)));
    },
  };

  return {
    async call(name, args) {
      if (!Object.hasOwn(tools, name)) throw new McpError(ErrorCode.InvalidParams, `Unknown tool ${quote(name)}`);
      try {
        return { text: await tools[name as ToolName](args), isError: false };
      } catch (error) {
        if (error instanceof Refusal) return { text: error.message, isError: true };
        throw error;
      }
    },
  };
}

/**
 * The server; making it does no I/O. When the memory cannot work here (`offered` is false) it has an
 * empty list of tools instead of none: a client asks for the list and takes a refusal for a failure.
 */
export function createServer(deps: ToolDeps, offered: boolean): Server {
  const tools = createTools(deps);
  const server = new Server(
    { name: 'seamless', version: manifest.version },
    { capabilities: { tools: {} }, ...(offered ? { instructions: INSTRUCTIONS } : {}) },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: offered ? [...TOOL_LIST] : [] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { text: answer, isError } = await tools.call(params.name, params.arguments);
    return { content: [{ type: 'text', text: answer }], isError };
  });
  return server;
}

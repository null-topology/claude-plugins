/**
 * The MCP tools `search`, `fields`, `issue_tickets` and `release`, and the
 * server that lists them with the usage contract as its instructions.
 *
 * Several sessions run at once; each has its own server process and the
 * broker is shared. The session and the agent a call belongs to are the
 * `session_id` and `agent_id` the plugin's PreToolUse hook writes into the
 * call's input: the server's own environment keeps the id it started with,
 * which is stale after `/clear`, and cannot tell agents apart.
 *
 * Tickets live in the broker; this server keeps no state. No answer and no
 * error message carries a value.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { isSessionId, TICKET_PREFIX } from '../paths.ts';
import {
  MAX_QUERY_LENGTH,
  MAX_REASON_LENGTH,
  MAX_TICKETS,
  MAX_VAULT_LENGTH,
  MIN_QUERY_LENGTH,
  TICKET_ID_PATTERN,
  type AgentRef,
  type FieldEntry,
  type ReleaseResult,
  type Request,
  type Response,
  type SearchHit,
} from '../protocol.ts';
import { sessionTitle } from '../store/title.ts';
import { VERSION, PROTOCOL_VERSION } from '../version.ts';
import { BrokerError, request, type RequestOptions } from './broker-client.ts';

export const TOOL_NAMES = ['search', 'fields', 'issue_tickets', 'release'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolDeps {
  readonly stateDir: string;
  readonly broker: RequestOptions;
}

export interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
}

export interface Tools {
  call(name: string, args: unknown): Promise<ToolResult>;
}

const HOOK_SET = "Set by the plugin's hook; leave unset";

const hookFields = {
  session_id: z.string().optional().describe(HOOK_SET),
  transcript_path: z.string().optional().describe(HOOK_SET),
  agent_id: z.string().optional().describe(HOOK_SET),
  agent_type: z.string().optional().describe(HOOK_SET),
  cwd: z.string().optional().describe(HOOK_SET),
};

// The longest `issue_tickets` reason lives in the protocol: the tool and the broker both check it.
export { MAX_REASON_LENGTH };

/** The most ticket ids one `release` takes. */
export const MAX_RELEASE_TICKETS = 50;

const SCHEMAS = {
  search: z.object({
    query: z
      .string()
      .trim()
      .min(MIN_QUERY_LENGTH, `must be at least ${MIN_QUERY_LENGTH} characters`)
      .max(MAX_QUERY_LENGTH, `must be at most ${MAX_QUERY_LENGTH} characters`)
      .describe(`Text to look for in item names, case-insensitive, ${MIN_QUERY_LENGTH}-${MAX_QUERY_LENGTH} characters. Never a secret value: values are not searched.`),
    vault: z
      .string()
      .min(1)
      .max(MAX_VAULT_LENGTH)
      .optional()
      .describe('Search one vault only: ~ for the personal vault, or an organization by name or id. All vaults when left out.'),
    fields: z.boolean().default(false).describe('Also match custom field names.'),
  }),
  fields: z.object({
    ref: z.string().min(1).describe('The item: bw://<vault>/<item>, each segment a name or an id; ~ is the personal vault.'),
    ...hookFields,
  }),
  issue_tickets: z.object({
    ref: z.string().min(1).describe('The field: bw://<vault>/<item>/<field path>. `fields` lists ready refs.'),
    reason: z
      .string()
      .regex(/\S/, 'must not be blank')
      .max(MAX_REASON_LENGTH, `must be at most ${MAX_REASON_LENGTH} characters`)
      .describe(`Why the value is needed, shown to the user in the approval window of every redeem. Be concrete; at most ${MAX_REASON_LENGTH} characters.`),
    count: z.number().int().min(1).max(MAX_TICKETS).default(1).describe(`How many one-use tickets to issue (1-${MAX_TICKETS}).`),
    ...hookFields,
  }),
  release: z.object({
    tickets: z
      .array(z.string().trim().regex(TICKET_ID_PATTERN, `must be a ticket id of this plugin (${TICKET_PREFIX}…)`))
      .min(1)
      .max(MAX_RELEASE_TICKETS)
      .describe('The ticket ids to release, as issue_tickets returned them.'),
    ...hookFields,
  }),
} as const;

const DESCRIPTIONS: Record<ToolName, string> = {
  search:
    'Find Bitwarden items whose name contains the query, case-insensitive; with fields: true also items with a custom field whose name contains it. Returns names and refs to pass to fields or issue_tickets, never a value, and opens no approval window; a search while the broker holds no session key (the first use, and the first after the idle window) may show a Touch ID prompt of Bitwarden Desktop. Values are never searched. Pass vault to narrow it. At most 100 hits and 60 s: when the 60 s pass before Bitwarden has listed the items, the search answers timeout; a search stopped after that (at 60 s, 100 hits or the answer size limit) returns a partial list. Use it to find the item the user means instead of guessing a ref.',
  fields:
    'List the fields of a Bitwarden item (bw://<vault>/<item>): field paths, labels, types, whether a value is masked in Bash output, and a ref to pass to issue_tickets. Shows no values and opens no window, like listing an item without revealing it. Use it only for an item the user named or a credential the user asked to find.',
  issue_tickets:
    'Claim one Bitwarden field for a stated purpose by issuing one-use tickets. Returns ticket ids and their expiry, never a value, and opens no window. A ticket belongs to the calling agent, is valid for 10 minutes and serves one use: put "$(bw-bridge redeem <ticket>)" inside the command that needs the value, and the user approves that use in a window that shows the command. ' +
    `The reason is shown in that window and is at most ${MAX_REASON_LENGTH} characters; a longer one is refused and no ticket is issued.`,
  release:
    'Release tickets: an unused ticket is voided, a used ticket\'s mask is dropped at once. A value delivered by several tickets stays masked until all of them are released. A ticket whose value is on its way to a running command ends used or voided and no longer masks that command\'s output, though another ticket of this session may still mask the same value. unmasked: at least one value the ticket held is no longer masked by any ticket, and copies of it written earlier to files or logs show it in plain text. mask_kept: every value the ticket held stays masked under another ticket of this session.',
};

const READ_ONLY: ReadonlySet<ToolName> = new Set(['search', 'fields']);

export const INSTRUCTIONS = [
  'bitwarden-bridge hands the value of a Bitwarden field to one approved command at a time and masks secret values in Bash output. The masking is a safety net against accidental exposure, not a barrier: deliberate evasion is out of scope, so never try to get around it.',
  '',
  '- A ref is bw://<vault>/<item> for an item and bw://<vault>/<item>/<field path> for a field, such as bw://~/Deploy server/login/password. ~ is the personal vault; an organization is named by its name or id. Each segment is a name or an id.',
  "- When you do not know an item's exact vault or name, find it with search (names only, no values, no approval window) instead of guessing a ref; add fields: true to match custom field names too. Then find the exact field path with fields (no values, no window): use the refs search and fields return as they are.",
  `- Call issue_tickets with the field ref and a concrete reason of at most ${MAX_REASON_LENGTH} characters. It returns ticket ids, never a value, and opens no window. A ticket belongs to the agent that issued it, is valid for 10 minutes and serves one use.`,
  `- Use "$(bw-bridge redeem <ticket>)" inside the command that needs the value, for example TOKEN="$(bw-bridge redeem ${TICKET_PREFIX}…)" && curl -H "Authorization: Bearer $TOKEN" …. The user approves that use in a window that shows the command. The value is printed once to the command's stdout. The plugin writes it nowhere (no file, no log); the broker keeps it in memory only while a mask holds it, to mask it.`,
  '- A call while the broker holds no session key (the first use, and the first after the idle window) may show a Touch ID prompt of Bitwarden Desktop; the user answers it. A redeem or a call that answers locked or not_logged_in waits for the user: the bridge uses the user\'s own bw login, and not_logged_in names the login command for the user to run in a terminal. Tell the user, and do not run it yourself.',
  '- A call that answers displaced reached the broker while the broker was exiting; make the call again.',
  '- Never echo, print, decode, encode or copy the value, and never write it to a file, a log or a message.',
  '- A command that contains "$(bw-bridge redeem …)" cannot be matched by prefix allow rules, so it may need the user\'s approval in default mode, besides the redeem window.',
  '- Do not hand ticket ids to other agents: their redeem is refused. A subagent issues its own tickets.',
  '- A redeem waits while another agent of this session is running a command, and fails with other_agent after 30 s; retry when that agent is done. A redeem that fails with expired, used, voided or unknown needs a new ticket.',
  `- Secret values show as <masked ticket=${TICKET_PREFIX}…> in Bash output. A secret shorter than 8 characters is delivered but not masked.`,
  '- Output of other tools (Read, Grep, MCP tools, Monitor and others) is not masked: use a value only inside Bash commands, do not open a file that may hold a value with another tool, and do not watch a command whose output can contain a value.',
  '- Do not print a value in a command that runs in the background (run_in_background, or moved there by the timeout): its output is read later through another tool and is not masked.',
  '- While a masked value exists in this session, a failed shell command normally ends with a line [exit N] and is reported as a success; read that line before treating a command as successful.',
  '- Do not set an EXIT trap (trap … EXIT) and do not use exec in a command that redeems a ticket.',
  '- When a mask gets in the way, call release with the ticket ids. A used ticket\'s mask is dropped at once, but a value delivered by several tickets stays masked until all of them are released. Release answers unmasked when at least one value the ticket held is no longer masked by any ticket (copies written earlier to files or logs then show it in plain text), mask_kept when every value it held stays masked under another ticket of this session.',
  '- If a warning says a value appeared unmasked, tell the user.',
].join('\n');

/** A refusal with a code; the answer is `<code>: <message>`. */
class ToolFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function parse<S extends z.ZodType>(schema: S, args: unknown): z.output<S> {
  const parsed = schema.safeParse(args ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue === undefined || issue.path.length === 0 ? 'arguments' : issue.path.join('.');
  throw new ToolFailure('invalid_arguments', `${field}: ${issue?.message ?? 'invalid'}`);
}

const NO_HOOK = "The plugin's PreToolUse hook sets it; check that the bitwarden-bridge hooks are enabled, then restart Claude Code.";

function liveSession(id: string | undefined): string {
  if (id === undefined || !isSessionId(id)) throw new ToolFailure('no_session', `No session id reached the server. ${NO_HOOK}`);
  return id;
}

function liveAgent(id: string | undefined, type: string | undefined): AgentRef {
  if (id === undefined || id === '') throw new ToolFailure('no_session', `No agent id reached the server. ${NO_HOOK}`);
  return type === undefined || type === '' ? { id } : { id, type };
}

function brokerFailure(response: Extract<Response, { ok: false }>): ToolFailure {
  return new ToolFailure(response.code, response.message);
}

/** What could end or hide a line of a tool's text: the C0 and C1 controls, U+2028 and U+2029. */
const LINE_BREAKING = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** `text` with each LINE_BREAKING character written as `\uXXXX`, so it stays on its line. */
export function escaped(text: string): string {
  return text.replace(LINE_BREAKING, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * A string taken from the vault or the account, as a tool's text shows it: JSON-quoted, and with
 * the characters JSON leaves as they are (DEL, the C1 controls, U+2028, U+2029) escaped too, so a
 * quote or a line break in it cannot forge a line of the answer. Refs, paths and messages that
 * hold such strings are shown `escaped`, unquoted.
 */
export function quoted(text: string): string {
  return escaped(JSON.stringify(text));
}

/** The answer of a successful `issue_tickets`. Names are quoted and refs escaped, so a quote or a line break in one cannot forge a line. */
export function ticketsText(r: Extract<Response, { op: 'issue_tickets' }>): string {
  const f = r.field;
  const q = quoted;
  const masking = f.masked
    ? 'a secret, masked in Bash output as <masked ticket=…>'
    : f.short
      ? 'a secret shorter than 8 characters: NOT masked'
      : 'not a secret: NOT masked';
  const noun = r.tickets.length === 1 ? 'ticket' : 'tickets';
  return [
    `Issued ${r.tickets.length} ${noun} for ${escaped(f.path)} (${masking}) of item ${q(f.item)} (${f.itemType}) in vault ${q(f.vault)}, ref ${escaped(f.ref)}, valid until ${r.expiresAt}, one use each:`,
    ...r.tickets.map((t) => `- ${t}`),
    `Redeem one inside the command that needs the value, for example TOKEN="$(bw-bridge redeem ${r.tickets[0] ?? '<ticket>'})" && … The user approves each redeem in a window that shows the command. Masking follows the value fetched at approve.`,
  ].join('\n');
}

const RELEASE_TEXT: Record<ReleaseResult['result'], string> = {
  voided: 'voided; it can no longer be redeemed',
  in_flight:
    "in flight; the value is on its way to the running command, the ticket will end used or voided, and it no longer masks that command's output; another ticket of this session may still mask the same value",
  unmasked:
    'mask dropped; at least one value this ticket held is no longer masked by any ticket, and copies of it written earlier to files or logs now show it in plain text',
  mask_kept: "this ticket's mask dropped; every value it held stays masked under another ticket of this session",
  final: 'not voided (already used, denied, expired or voided); it held no mask',
  unknown: 'not known to the broker (never issued, or the broker restarted); no mask is left for it',
  not_owner: 'belongs to another session; not released',
};

const CLASS_TEXT: Record<FieldEntry['cls'], string> = {
  secret: 'secret, masked in Bash output',
  plain: 'not a secret, NOT masked',
  short: 'secret shorter than 8 characters, NOT masked',
  hidden: 'hidden from this account by its organization, cannot be issued',
};

/** One field of `fields`; the label is quoted and the path and ref escaped, so a quote or a line break in them cannot forge a line. */
function fieldLine(field: FieldEntry): string {
  return `- ${escaped(field.path)} ${quoted(field.label)}: ${field.type}, ${CLASS_TEXT[field.cls]}; ref ${escaped(field.ref)}`;
}

/** Where an item sits beyond its vault, for `fields` and `search`. */
function placeText(folder: string | undefined, collections: readonly string[] | undefined): string {
  const q = quoted;
  const parts: string[] = [];
  if (folder !== undefined) parts.push(`folder ${q(folder)}`);
  if (collections !== undefined && collections.length > 0) parts.push(`collections ${collections.map((c) => q(c)).join(', ')}`);
  return parts.length === 0 ? '' : `, ${parts.join(', ')}`;
}

/**
 * One search hit with its canonical ref; names only, no value. Each name is quoted and each path
 * and ref escaped, so a quote or a line break in them cannot forge a line of the answer.
 */
function hitLine(hit: SearchHit): string {
  const q = quoted;
  const where = `item ${q(hit.item.name)} (${hit.item.type}) in vault ${q(hit.vault.name)}${placeText(hit.folder, hit.collections)}`;
  if (hit.field === undefined) return `- ${where}; ref ${escaped(hit.ref)}`;
  return `- field ${escaped(hit.field.path)} of ${where}; ref ${escaped(hit.field.ref)}`;
}

export function createTools(deps: ToolDeps): Tools {
  async function ask(req: Request): Promise<Exclude<Response, { ok: false }>> {
    const response = await request(req, deps.broker);
    if (!response.ok) throw brokerFailure(response);
    return response;
  }

  async function fields(args: unknown): Promise<string> {
    const input = parse(SCHEMAS.fields, args);
    const response = await ask({ v: PROTOCOL_VERSION, op: 'fields', ref: input.ref });
    if (response.op !== 'fields') throw new ToolFailure('internal', 'The broker answered another operation');
    const q = quoted;
    const lines = [
      `Item ${q(response.item.name)} (${response.item.type}) in vault ${q(response.vault.name)}${placeText(response.folder, response.collections)}; ref ${escaped(response.ref)}. Values are not shown; pass a field ref below to issue_tickets.`,
    ];
    if (response.reprompt) lines.push('The item has master password re-prompt on; the approval window shows it.');
    if (response.fields.length === 0) lines.push('The item has no field with a value.');
    for (const field of response.fields) lines.push(fieldLine(field));
    return lines.join('\n');
  }

  async function searchItems(args: unknown): Promise<string> {
    const input = parse(SCHEMAS.search, args);
    const req: Extract<Request, { op: 'search' }> = { v: PROTOCOL_VERSION, op: 'search', query: input.query, fields: input.fields };
    if (input.vault !== undefined) req.vault = input.vault;
    const response = await ask(req);
    if (response.op !== 'search') throw new ToolFailure('internal', 'The broker answered another operation');
    const scope = input.fields ? 'item or field names' : 'item names';
    const lines: string[] = [];
    if (response.results.length === 0) {
      // A partial search found nothing so far; it does not show that nothing matches.
      if (response.truncated) lines.push(`No match in ${scope} was found before the search stopped.`);
      else lines.push(`No match in ${scope}.`);
      if (!input.fields) lines.push('Try fields: true to match field names as well.');
    } else {
      const noun = response.results.length === 1 ? 'match' : 'matches';
      lines.push(`${response.results.length} ${noun} in ${scope}. Values are not shown; pass an item ref to fields, or a field ref to issue_tickets.`);
      for (const hit of response.results) lines.push(hitLine(hit));
    }
    if (response.truncated) {
      lines.push('The list is partial: the search stopped at the time limit, the hit limit or the answer size limit. Narrow the query or pass vault.');
    }
    return lines.join('\n');
  }

  async function issueTickets(args: unknown): Promise<string> {
    const input = parse(SCHEMAS.issue_tickets, args);
    const id = liveSession(input.session_id);
    const agent = liveAgent(input.agent_id, input.agent_type);
    const title = sessionTitle(input.transcript_path);
    const response = await ask({
      v: PROTOCOL_VERSION,
      op: 'issue_tickets',
      ref: input.ref,
      reason: input.reason.trim(),
      count: input.count,
      session: title === undefined ? { id } : { id, title },
      agent,
    });
    if (response.op !== 'issue_tickets') throw new ToolFailure('internal', 'The broker answered another operation');
    return ticketsText(response);
  }

  async function release(args: unknown): Promise<string> {
    const input = parse(SCHEMAS.release, args);
    const id = liveSession(input.session_id);
    const tickets = [...new Set(input.tickets.map((t) => t.trim()).filter((t) => t !== ''))];
    if (tickets.length === 0) throw new ToolFailure('invalid_arguments', 'tickets: no ticket id given');
    const response = await ask({ v: PROTOCOL_VERSION, op: 'release', session: id, tickets });
    if (response.op !== 'release') throw new ToolFailure('internal', 'The broker answered another operation');
    return response.results.map((r) => `- ${r.ticket}: ${RELEASE_TEXT[r.result]}.`).join('\n');
  }

  const handlers: Record<ToolName, (args: unknown) => Promise<string>> = {
    search: searchItems,
    fields,
    issue_tickets: issueTickets,
    release,
  };

  return {
    async call(name, args) {
      const handler = Object.hasOwn(handlers, name) ? handlers[name as ToolName] : undefined;
      if (handler === undefined) return { isError: true, text: `unknown_tool: ${name}` };
      try {
        return { isError: false, text: await handler(args) };
      } catch (err) {
        // A message can quote a vault or account string; escaped, it stays on its line.
        if (err instanceof ToolFailure) return { isError: true, text: `${err.code}: ${escaped(err.message)}` };
        if (err instanceof BrokerError) return { isError: true, text: `broker_${err.code}: ${escaped(err.message)}` };
        // An unexpected error may come from anywhere; its message is not echoed.
        const kind = err instanceof Error ? err.name : typeof err;
        return { isError: true, text: `internal: the bitwarden-bridge server failed (${kind})` };
      }
    },
  };
}

function inputSchema(schema: z.ZodType): Tool['inputSchema'] {
  const json = z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }) as Record<string, unknown>;
  return { ...json, type: 'object' };
}

export const TOOL_LIST: readonly Tool[] = TOOL_NAMES.map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  inputSchema: inputSchema(SCHEMAS[name]),
  annotations: { readOnlyHint: READ_ONLY.has(name) },
}));

/** The MCP server; construction does no I/O. */
export function createMcpServer(deps: ToolDeps): Server {
  const tools = createTools(deps);
  const server = new Server({ name: 'bitwarden-bridge', version: VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...TOOL_LIST] }));
  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const name = req.params.name;
    if (!(TOOL_NAMES as readonly string[]).includes(name)) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool ${JSON.stringify(name)}`);
    }
    const result = await tools.call(name, req.params.arguments);
    return { content: [{ type: 'text', text: result.text }], ...(result.isError ? { isError: true } : {}) };
  });
  return server;
}

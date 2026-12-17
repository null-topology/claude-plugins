/**
 * The broker protocol: one request per connection, one JSON line each way; a
 * `redeem` continues on its connection with the CLI's acknowledgements.
 *
 * A request carries `v: PROTOCOL_VERSION`; the socket name carries it too, so
 * brokers of two protocol versions never meet. Both sides check what they
 * read: `parseRequest` and `parseResponse` return a fresh value holding only
 * the known fields, or null for anything malformed.
 */

import type { Readable } from 'node:stream';
import type { FieldEntry, ItemDescription, SearchHit } from './broker/backend.ts';
import { ticketPattern } from './coexist/paths.ts';
import type { FieldClass } from './fields.ts';
import { isSessionId, TICKET_PREFIX } from './paths.ts';
import { PROTOCOL_VERSION } from './version.ts';

export type { FieldEntry, ItemDescription, SearchHit };

export interface SessionRef {
  id: string;
  title?: string;
}

/** The agent that issued a ticket: a subagent's `agent_id`, or `main`. */
export interface AgentRef {
  id: string;
  type?: string;
}

export type Request =
  | { v: typeof PROTOCOL_VERSION; op: 'status' }
  | { v: typeof PROTOCOL_VERSION; op: 'fields'; ref: string }
  // `query`: trimmed, MIN_QUERY_LENGTH to MAX_QUERY_LENGTH characters. `vault`: a vault segment as in a ref.
  // `fields`: match custom field names too.
  | { v: typeof PROTOCOL_VERSION; op: 'search'; query: string; vault?: string; fields?: boolean }
  | {
      v: typeof PROTOCOL_VERSION;
      op: 'issue_tickets';
      ref: string;
      reason: string;
      count: number;
      session: SessionRef;
      agent: AgentRef;
    }
  // Continues on the same connection with the CLI's acknowledgements (Ack).
  | { v: typeof PROTOCOL_VERSION; op: 'redeem'; ticket: string; session: string }
  // `tickets`: the ids in the bridge's marker file of the session (`masked/<bridge>` in the shared
  // directory); the broker must hold a mask for each of them.
  // `output`: a Bash command's `tool_response`, or the error text of a failed one.
  | { v: typeof PROTOCOL_VERSION; op: 'mask'; session: string; tickets: string[]; output: unknown }
  | { v: typeof PROTOCOL_VERSION; op: 'release'; session: string; tickets: string[] }
  | { v: typeof PROTOCOL_VERSION; op: 'end_session'; session: string };

/** The most tickets one `issue_tickets` creates. */
export const MAX_TICKETS = 5;

/**
 * The longest `issue_tickets` reason, in UTF-16 code units (`string.length`). The broker checks
 * it too, so a client that skips the tool cannot pass more.
 */
export const MAX_REASON_LENGTH = 500;

/** The shortest and the longest `search` query once trimmed, in UTF-16 code units (`string.length`). */
export const MIN_QUERY_LENGTH = 2;
export const MAX_QUERY_LENGTH = 200;

/** The longest `search` vault segment, in UTF-16 code units. */
export const MAX_VAULT_LENGTH = 200;

export const TICKET_ID_PATTERN = ticketPattern(TICKET_PREFIX);

/** The CLI's acknowledgements after a `redeem` answer carrying a value. */
export const ACKS = ['received', 'delivered', 'not_delivered'] as const;
export type AckOp = (typeof ACKS)[number];
export type Ack = { v: typeof PROTOCOL_VERSION; op: AckOp };

export const FAILURE_CODES = [
  'denied',
  'no_dialog',
  'not_found',
  'ambiguous',
  'bad_ref',
  'expired',
  'busy',
  'not_owner',
  'other_agent',
  'no_command',
  'unknown',
  'used',
  'voided',
  'field_gone',
  // The broker lost its socket path to another broker; broker-client reconnects and retries once.
  'displaced',
  'internal',
  // The Bitwarden backend (bw CLI): no usable bw, its login and lock state, a deadline, a field
  // the account may not view.
  'bw_missing',
  'bw_too_old',
  'not_logged_in',
  'locked',
  'timeout',
  'no_permission',
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

export type Failure = { ok: false; code: FailureCode; message: string };

/** What `issue_tickets` resolved, as a preview: the value fetched at approve decides masking. */
export interface FieldSummary {
  /** The field's canonical ref. */
  ref: string;
  vault: string;
  item: string;
  itemType: string;
  /** The canonical field path, such as `login/password`. */
  path: string;
  cls: FieldClass;
  masked: boolean;
  short: boolean;
}

// `in_flight`: the ticket was approved and its redeem still runs; it ends used or voided, never unused.
// `mask_kept`: the ticket's mask is gone, but every value it held stays masked under a ticket outside the call.
export const RELEASE_RESULTS = ['voided', 'in_flight', 'unmasked', 'mask_kept', 'final', 'unknown', 'not_owner'] as const;
export type ReleaseResult = { ticket: string; result: (typeof RELEASE_RESULTS)[number] };

export type Response =
  | {
      ok: true;
      op: 'status';
      /** The Bitwarden account of the unlocked vault; null while the broker holds no key. */
      account: { email: string; server: string } | null;
      /**
       * The nominal time the broker forgets its session key, the idle window after the last
       * request. The broker process may live past it: a live ticket or mask keeps it running.
       */
      exitsAt: string;
    }
  | ({ ok: true; op: 'fields' } & ItemDescription)
  // `truncated`: the hit cap, the deadline or the answer size stopped the list.
  | { ok: true; op: 'search'; results: SearchHit[]; truncated: boolean }
  | { ok: true; op: 'issue_tickets'; tickets: string[]; expiresAt: string; field: FieldSummary }
  | { ok: true; op: 'redeem'; value: string }
  // `known: false`: the broker lacks the mask of a requested ticket, or holds none for the session; `output` is the masked output when `changed`.
  // `missing`: the requested ids whose mask the broker does not hold (empty when `known`); only these may be released to stop withholding.
  | { ok: true; op: 'mask'; known: boolean; changed: boolean; output: unknown; missing: string[] }
  | { ok: true; op: 'release'; results: ReleaseResult[] }
  | { ok: true; op: 'end_session' }
  | Failure;

/** The longest line either side reads; a longer one is a FrameError. */
export const MAX_LINE_BYTES = 1024 * 1024;

/** The longest `mask` request or answer: it carries a whole Bash command output. */
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export class FrameError extends Error {
  readonly code = 'EFRAME';

  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

/** `message` as one protocol line: JSON (which never holds a raw newline) plus `\n`. */
export function encodeLine(message: Request | Response | Ack): string {
  return `${JSON.stringify(message)}\n`;
}

/**
 * The first line of `stream`, without its newline; null when the stream ends,
 * closes or fails first. Rejects with FrameError when no newline comes within
 * `maxBytes`. Bytes after the newline are left unread.
 */
export function readLine(stream: Readable, maxBytes: number = MAX_LINE_BYTES): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (settle: () => void): void => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('close', onEnd);
      stream.off('error', onEnd);
      stream.pause();
      settle();
    };
    const onData = (chunk: Buffer | string): void => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      const end = bytes.indexOf(0x0a);
      if (end >= 0 && size + end <= maxBytes) {
        chunks.push(bytes.subarray(0, end));
        finish(() => resolve(Buffer.concat(chunks).toString('utf8')));
        return;
      }
      size += end >= 0 ? end : bytes.length;
      if (size > maxBytes) {
        finish(() => reject(new FrameError(`No newline within ${maxBytes} bytes`)));
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = (): void => finish(() => resolve(null));
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('close', onEnd);
    stream.once('error', onEnd);
  });
}

export interface LineReader {
  /**
   * The next line without its newline; null once the stream ended, closed or failed.
   * Calls must not overlap: await each one before the next, or the earlier one may never settle.
   */
  next(): Promise<string | null>;
  /** Sets the limit for the line being read and every line after it, those already received included. */
  limit(maxBytes: number): void;
}

/**
 * Successive lines of `stream`, keeping the bytes after each newline for the
 * next call (`readLine` reads one line and drops the rest of its chunk).
 * `redeem` needs it: the CLI's acknowledgements can arrive in one chunk.
 * The broker reads a request under the `mask` limit, then lowers it.
 */
export function lineReader(stream: Readable, maxBytes: number = MAX_LINE_BYTES): LineReader {
  let max = maxBytes;
  const lines: string[] = [];
  let partial: Buffer[] = [];
  let partialSize = 0;
  let ended = false;
  let failure: FrameError | undefined;
  let wake: (() => void) | undefined;
  const notify = (): void => {
    const resolve = wake;
    wake = undefined;
    resolve?.();
  };
  const tooLong = (): void => {
    failure = new FrameError(`No newline within ${max} bytes`);
    stream.off('data', onData);
    stream.pause();
  };
  const onData = (chunk: Buffer | string): void => {
    let bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    for (let end = bytes.indexOf(0x0a); end >= 0; end = bytes.indexOf(0x0a)) {
      if (partialSize + end > max) {
        tooLong();
        notify();
        return;
      }
      partial.push(bytes.subarray(0, end));
      lines.push(Buffer.concat(partial, partialSize + end).toString('utf8'));
      partial = [];
      partialSize = 0;
      bytes = bytes.subarray(end + 1);
    }
    partial.push(bytes);
    partialSize += bytes.length;
    if (partialSize > max) tooLong();
    notify();
  };
  const onEnd = (): void => {
    ended = true;
    notify();
  };
  stream.on('data', onData);
  stream.once('end', onEnd);
  stream.once('close', onEnd);
  stream.once('error', onEnd);
  return {
    async next() {
      for (;;) {
        const line = lines.shift();
        // A line received under a higher limit is held to the current one.
        if (line !== undefined && Buffer.byteLength(line) > max) tooLong();
        else if (line !== undefined) return line;
        if (failure !== undefined) throw failure;
        if (ended) return null;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
    limit(bytes) {
      max = bytes;
      if (failure === undefined && partialSize > max) {
        tooLong();
        // A pending next() waits for bytes the paused stream will not deliver.
        notify();
      }
    },
  };
}

type Json = Record<string, unknown>;

function parseObject(line: string): Json | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  return isObject(value) ? value : null;
}

function isObject(v: unknown): v is Json {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

function isOptionalString(v: unknown): v is string | undefined {
  return v === undefined || typeof v === 'string';
}

function isSession(v: unknown): v is string {
  return isString(v) && isSessionId(v);
}

function isTicketId(v: unknown): v is string {
  return isString(v) && TICKET_ID_PATTERN.test(v);
}

/** A request line, checked; null when it is malformed or of another protocol version. */
export function parseRequest(line: string): Request | null {
  const m = parseObject(line);
  if (m === null || m['v'] !== PROTOCOL_VERSION) return null;
  const v = PROTOCOL_VERSION;
  switch (m['op']) {
    case 'status':
      return { v, op: 'status' };
    case 'fields': {
      const { ref } = m;
      return isString(ref) ? { v, op: 'fields', ref } : null;
    }
    case 'search': {
      const { query, vault, fields } = m;
      if (!isString(query) || !isOptionalString(vault)) return null;
      if (vault !== undefined && (vault.length < 1 || vault.length > MAX_VAULT_LENGTH)) return null;
      if (fields !== undefined && typeof fields !== 'boolean') return null;
      const trimmed = query.trim();
      if (trimmed.length < MIN_QUERY_LENGTH || trimmed.length > MAX_QUERY_LENGTH) return null;
      const req: Extract<Request, { op: 'search' }> = { v, op: 'search', query: trimmed };
      if (vault !== undefined) req.vault = vault;
      if (fields !== undefined) req.fields = fields;
      return req;
    }
    case 'issue_tickets': {
      const { ref, reason, count, session, agent } = m;
      if (!isString(ref) || !isString(reason)) return null;
      if (reason.length > MAX_REASON_LENGTH) return null;
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_TICKETS) return null;
      if (!isObject(session) || !isSession(session['id']) || !isOptionalString(session['title'])) return null;
      if (!isObject(agent) || !isString(agent['id']) || agent['id'] === '' || !isOptionalString(agent['type'])) return null;
      const title = session['title'];
      const type = agent['type'];
      return {
        v,
        op: 'issue_tickets',
        ref,
        reason,
        count,
        session: title === undefined ? { id: session['id'] } : { id: session['id'], title },
        agent: type === undefined ? { id: agent['id'] } : { id: agent['id'], type },
      };
    }
    case 'redeem': {
      const { ticket, session } = m;
      return isString(ticket) && isSession(session) ? { v, op: 'redeem', ticket, session } : null;
    }
    case 'mask': {
      const { session, tickets } = m;
      if (!isSession(session) || !Array.isArray(tickets) || !(tickets as unknown[]).every(isString) || !Object.hasOwn(m, 'output')) return null;
      return { v, op: 'mask', session, tickets: [...(tickets as string[])], output: m['output'] };
    }
    case 'release': {
      const { session, tickets } = m;
      if (!isSession(session) || !Array.isArray(tickets) || !(tickets as unknown[]).every(isString)) return null;
      return { v, op: 'release', session, tickets: [...(tickets as string[])] };
    }
    case 'end_session': {
      const { session } = m;
      return isSession(session) ? { v, op: 'end_session', session } : null;
    }
    default:
      return null;
  }
}

const FIELD_ENTRY_CLASSES: readonly FieldEntry['cls'][] = ['secret', 'plain', 'short', 'hidden'];
const FIELD_CLASSES: readonly FieldClass[] = ['secret', 'plain'];

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && (v as unknown[]).every(isString);
}

function parseVault(v: unknown): { id: string | null; name: string } | null {
  if (!isObject(v) || !(v['id'] === null || isString(v['id'])) || !isString(v['name'])) return null;
  return { id: v['id'], name: v['name'] };
}

function parseItemMeta(v: unknown): { id: string; name: string; type: string } | null {
  if (!isObject(v) || !isString(v['id']) || !isString(v['name']) || !isString(v['type'])) return null;
  return { id: v['id'], name: v['name'], type: v['type'] };
}

function parseEntry(v: unknown): FieldEntry | null {
  if (!isObject(v)) return null;
  const { path, ref, label, type, cls } = v;
  if (!isString(path) || !isString(ref) || !isString(label) || !isString(type)) return null;
  if (!FIELD_ENTRY_CLASSES.includes(cls as FieldEntry['cls'])) return null;
  return { path, ref, label, type, cls: cls as FieldEntry['cls'] };
}

function parseHit(v: unknown): SearchHit | null {
  if (!isObject(v)) return null;
  const { ref, folder, collections, field } = v;
  const vault = parseVault(v['vault']);
  const item = parseItemMeta(v['item']);
  if (!isString(ref) || vault === null || item === null || !isOptionalString(folder)) return null;
  if (collections !== undefined && !isStringArray(collections)) return null;
  const hit: SearchHit = { ref, vault, item };
  if (folder !== undefined) hit.folder = folder;
  if (collections !== undefined) hit.collections = [...collections];
  if (field === undefined) return hit;
  if (!isObject(field) || !isString(field['path']) || !isString(field['ref'])) return null;
  hit.field = { path: field['path'], ref: field['ref'] };
  return hit;
}

function parseDescription(m: Json): ItemDescription | null {
  const { ref, folder, collections, reprompt, fields } = m;
  const vault = parseVault(m['vault']);
  const item = parseItemMeta(m['item']);
  if (!isString(ref) || vault === null || item === null || !isOptionalString(folder)) return null;
  if (!isStringArray(collections) || typeof reprompt !== 'boolean' || !Array.isArray(fields)) return null;
  const entries: FieldEntry[] = [];
  for (const f of fields as unknown[]) {
    const entry = parseEntry(f);
    if (entry === null) return null;
    entries.push(entry);
  }
  const d: ItemDescription = { ref, vault, item, collections: [...collections], reprompt, fields: entries };
  if (folder !== undefined) d.folder = folder;
  return d;
}

function parseSummary(v: unknown): FieldSummary | null {
  if (!isObject(v)) return null;
  const { ref, vault, item, itemType, path, cls, masked, short } = v;
  if (!isString(ref) || !isString(vault) || !isString(item) || !isString(itemType) || !isString(path)) return null;
  if (!FIELD_CLASSES.includes(cls as FieldClass) || typeof masked !== 'boolean' || typeof short !== 'boolean') return null;
  return { ref, vault, item, itemType, path, cls: cls as FieldClass, masked, short };
}

/** A response line to a request of `op`, checked; null when malformed or answering another op. */
export function parseResponse(line: string, op: Request['op']): Response | null {
  const m = parseObject(line);
  if (m === null) return null;
  if (m['ok'] === false) {
    const { code, message } = m;
    return FAILURE_CODES.includes(code as FailureCode) && isString(message) ? { ok: false, code: code as FailureCode, message } : null;
  }
  if (m['ok'] !== true || m['op'] !== op) return null;
  switch (op) {
    case 'status': {
      const { account, exitsAt } = m;
      if (!isString(exitsAt)) return null;
      if (account === null) return { ok: true, op, account: null, exitsAt };
      if (!isObject(account) || !isString(account['email']) || !isString(account['server'])) return null;
      return { ok: true, op, account: { email: account['email'], server: account['server'] }, exitsAt };
    }
    case 'fields': {
      const d = parseDescription(m);
      return d === null ? null : { ok: true, op, ...d };
    }
    case 'search': {
      const { results, truncated } = m;
      if (!Array.isArray(results) || typeof truncated !== 'boolean') return null;
      const hits: SearchHit[] = [];
      for (const r of results as unknown[]) {
        const hit = parseHit(r);
        if (hit === null) return null;
        hits.push(hit);
      }
      return { ok: true, op, results: hits, truncated };
    }
    case 'issue_tickets': {
      const { tickets, expiresAt } = m;
      if (!Array.isArray(tickets) || !(tickets as unknown[]).every(isTicketId) || !isString(expiresAt)) return null;
      const field = parseSummary(m['field']);
      return field === null ? null : { ok: true, op, tickets: [...(tickets as string[])], expiresAt, field };
    }
    case 'redeem': {
      const value = m['value'];
      return isString(value) ? { ok: true, op, value } : null;
    }
    case 'mask': {
      const { known, changed, missing } = m;
      if (typeof known !== 'boolean' || typeof changed !== 'boolean' || !Object.hasOwn(m, 'output')) return null;
      if (!Array.isArray(missing) || !(missing as unknown[]).every(isString)) return null;
      return { ok: true, op, known, changed, output: m['output'], missing: [...(missing as string[])] };
    }
    case 'release': {
      const results = m['results'];
      if (!Array.isArray(results)) return null;
      const list: ReleaseResult[] = [];
      for (const r of results as unknown[]) {
        if (!isObject(r) || !isString(r['ticket'])) return null;
        const result = r['result'] as ReleaseResult['result'];
        if (!RELEASE_RESULTS.includes(result)) return null;
        list.push({ ticket: r['ticket'], result });
      }
      return { ok: true, op, results: list };
    }
    case 'end_session':
      return { ok: true, op };
  }
}

/** An acknowledgement line of the CLI; null for anything else, a closed stream included. */
export function parseAck(line: string | null): AckOp | null {
  if (line === null) return null;
  const m = parseObject(line);
  if (m === null || m['v'] !== PROTOCOL_VERSION) return null;
  const op = m['op'] as AckOp;
  return ACKS.includes(op) ? op : null;
}

export function encodeAck(op: AckOp): string {
  return encodeLine({ v: PROTOCOL_VERSION, op });
}

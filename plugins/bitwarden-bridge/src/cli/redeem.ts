/**
 * `bw-bridge redeem <ticket>`: asks the broker for a ticket's value and
 * prints it once to stdout, exactly, with no newline, after the user has
 * approved the use in the broker's window.
 *
 * One connection: the request; the broker's answer (the value or a failure);
 * `received`; the value written to stdout; `delivered` once the write went
 * through, or `not_delivered`. A dying CLI closes the socket and the broker
 * takes the close as the cancel, so there are no signal handlers. stderr gets
 * one line per failure and never a value.
 */

import type { Socket } from 'node:net';
import { isAbsolute } from 'node:path';
import type { Writable } from 'node:stream';
import { sharedDir } from '../coexist/paths.ts';
import { readEntry } from '../coexist/registry.ts';
import { BrokerError, brokerSocketPath, connectSocket } from '../mcp/broker-client.ts';
import { isSessionId, type Environment } from '../paths.ts';
import { encodeAck, encodeLine, lineReader, parseResponse, TICKET_ID_PATTERN, type AckOp } from '../protocol.ts';
import { PROTOCOL_VERSION } from '../version.ts';

export const EXIT_CODES = {
  usage: 2,
  denied: 10,
  expired: 11,
  busy: 12,
  not_owner: 13,
  other_agent: 14,
  no_command: 15,
  unknown: 16,
  used: 17,
  voided: 18,
  field_gone: 19,
  broker_down: 20,
  not_delivered: 21,
  not_set_up: 22,
  locked: 23,
  not_logged_in: 24,
  bw_missing: 25,
  bw_too_old: 26,
  no_permission: 27,
  peer_outdated: 28,
  timeout: 29,
  // 30 is retired: it was used once and is not given to another code.
} as const;

/**
 * Any other failure: no window backend, an internal error; and two of the
 * CLI's own, `untrusted` (the socket or its directory failed the owner and
 * mode check, nothing was sent) and `protocol` (an answer line that does not
 * parse).
 */
export const OTHER_FAILURE_EXIT = 1;

export const USAGE = 'usage: bw-bridge redeem <ticket>';

/**
 * BW_BRIDGE_STATE_DIR is missing from the shell: the SessionStart hook that
 * ran for this session was an older version's, or none ran.
 */
const NOT_SET_UP_MESSAGE =
  "BW_BRIDGE_STATE_DIR is not set, so this shell lacks the setup of the plugin's SessionStart hook (the session started or was cleared while an older version was loaded); nothing was sent and the ticket is unchanged: ask the user to run /reload-plugins and then /clear, or to restart the session";

/** Nobody answers on the socket, or the connection closed with no answer line. */
const BROKER_DOWN_MESSAGE = 'The bitwarden-bridge broker is not reachable; if it stopped, its tickets are gone: call issue_tickets for a new one';
const PROTOCOL_MESSAGE = 'The broker sent an answer bw-bridge does not understand';

/** The other secret bridge, whose registry entry shows it shares the masking agreement. */
const PEER_BRIDGE = '1password-bridge';

/**
 * 1password-bridge before 0.4.0 sets OP_BRIDGE_STATE_DIR but registers nothing, and its exit trap
 * does not see this bridge's marker, so the redeem stops before anything is sent.
 */
const PEER_OUTDATED_MESSAGE =
  '1password-bridge is active in this session in a version older than 0.4.0, which cannot mask Bitwarden values; nothing was sent and the ticket is unchanged: ask the user to update 1password-bridge to 0.4.0 or later, then run /reload-plugins and /clear';

/** The shared directory of the session's shell: the one SessionStart exported, else this environment's. */
function sessionSharedDir(env: Environment): string {
  const exported = env['CLAUDE_SECRET_BRIDGES_DIR'];
  return exported !== undefined && isAbsolute(exported) ? exported : sharedDir(env);
}

/** True when 1password-bridge runs in this session without its registry entry; a read error counts as no entry. */
function peerOutdated(env: Environment, session: string): boolean {
  const peerState = env['OP_BRIDGE_STATE_DIR'];
  if (peerState === undefined || peerState === '') return false;
  try {
    return readEntry(sessionSharedDir(env), session, PEER_BRIDGE) === undefined;
  } catch {
    return true;
  }
}

export interface CliIo {
  readonly env: Environment;
  readonly stdout: Writable;
  /** True when stdout is closed or the null device, where a value written would be lost. */
  stdoutDiscarded(): boolean;
  writeError(line: string): void;
}

function exitFor(code: string): number {
  return Object.hasOwn(EXIT_CODES, code) ? EXIT_CODES[code as keyof typeof EXIT_CODES] : OTHER_FAILURE_EXIT;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Writes `text`; true once the write callback reports success. The 'error'
 * listener stays for the whole write and after it: a failed write calls back
 * first and emits 'error' afterwards, and on process.stdout an 'error' without
 * a listener (EPIPE once the reader has gone) would kill the CLI before it
 * sends not_delivered and exits 21.
 */
function writeOut(out: Writable, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    out.on('error', () => resolve(false));
    try {
      out.write(text, (err) => resolve(err === null || err === undefined));
    } catch {
      resolve(false);
    }
  });
}

/**
 * Sends the last acknowledgement unless the broker has already gone, then
 * waits for the close. `closed` was created at connect time, so a close that
 * happened during the stdout write has already settled it.
 */
async function finish(socket: Socket, closed: Promise<void>, ack: AckOp): Promise<void> {
  if (!socket.destroyed) socket.end(encodeAck(ack));
  await closed;
}

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const failed = (code: string, message: string): number => {
    io.writeError(`bw-bridge: ${code}: ${oneLine(message)}`);
    return exitFor(code);
  };
  const ticket = argv[1];
  if (argv.length !== 2 || argv[0] !== 'redeem' || ticket === undefined || !TICKET_ID_PATTERN.test(ticket)) {
    io.writeError(USAGE);
    return EXIT_CODES.usage;
  }
  const session = io.env['CLAUDE_CODE_SESSION_ID'];
  if (session === undefined || session === '') {
    return failed('not_owner', 'CLAUDE_CODE_SESSION_ID is not set; run bw-bridge inside a Bash command of the Claude Code session that issued the ticket');
  }
  // The broker refuses a request with such an id, so nothing is sent; the message does not repeat it.
  if (!isSessionId(session)) {
    return failed('not_owner', 'CLAUDE_CODE_SESSION_ID is not a Claude Code session id; run bw-bridge inside a Bash command of the Claude Code session that issued the ticket');
  }
  // A write to the null device succeeds, so the CLI would confirm delivery of a
  // value nobody received; refusing before the connection leaves the ticket unused.
  if (io.stdoutDiscarded()) {
    return failed('usage', 'stdout is closed or /dev/null, so the value would be lost; nothing was sent: capture it with "$(bw-bridge redeem <ticket>)"');
  }
  // Bash commands never get CLAUDE_PLUGIN_DATA, so a default state directory would hold no broker
  // and the failure would read as broker_down. Such a shell also lacks the exit trap.
  const stateDir = io.env['BW_BRIDGE_STATE_DIR'];
  if (stateDir === undefined || stateDir === '') return failed('not_set_up', NOT_SET_UP_MESSAGE);
  if (peerOutdated(io.env, session)) return failed('peer_outdated', PEER_OUTDATED_MESSAGE);
  let socket: Socket;
  try {
    socket = await connectSocket(brokerSocketPath(stateDir, io.env));
  } catch (err) {
    // BrokerError `untrusted` names only the socket path and the failed check; nothing was sent.
    if (err instanceof BrokerError && err.code === 'untrusted') return failed('untrusted', err.message);
    return failed('broker_down', BROKER_DOWN_MESSAGE);
  }
  socket.on('error', () => {});
  // Listened for from the start: the broker may close while the value is being written to stdout.
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  const lines = lineReader(socket);
  socket.write(encodeLine({ v: PROTOCOL_VERSION, op: 'redeem', ticket, session }));
  // null: the connection closed or failed with no line. next() rejects only with FrameError, an
  // answer line too long to read, which is an answer bw-bridge does not understand.
  const line = await lines.next().catch(() => undefined);
  if (line === null) {
    socket.destroy();
    return failed('broker_down', BROKER_DOWN_MESSAGE);
  }
  const response = line === undefined ? null : parseResponse(line, 'redeem');
  // parseResponse already refuses an answer of another op; the op check narrows the type.
  if (response === null || (response.ok && response.op !== 'redeem')) {
    socket.destroy();
    return failed('protocol', PROTOCOL_MESSAGE);
  }
  if (!response.ok) {
    socket.destroy();
    return failed(response.code, response.message);
  }
  socket.write(encodeAck('received'));
  const written = await writeOut(io.stdout, response.value);
  await finish(socket, closed, written ? 'delivered' : 'not_delivered');
  return written
    ? 0
    : failed(
        'not_delivered',
        'Delivering the value to stdout failed; the ticket can be redeemed again while its 10 minutes last, unless it was released or the broker had stopped waiting for this redeem (then it is used)',
      );
}

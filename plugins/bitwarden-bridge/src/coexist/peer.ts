/**
 * One `mask` request to a bridge's broker, this bridge's or another's: the socket, protocol
 * version and ticket prefix come from the bridge's registry entry. The request and answer shape
 * is frozen by the agreement between the bridges; changing it needs a release of every bridge.
 * Identical in every bridge; it relies on `connectSocket` (src/mcp/broker-client.ts) and
 * `readLine` (src/protocol.ts), which every bridge keeps with the same signatures.
 */

import type { Socket } from 'node:net';
import { connectSocket } from '../mcp/broker-client.ts';
import { readLine } from '../protocol.ts';
import type { BridgeEntry } from './registry.ts';

export interface MaskAnswer {
  readonly known: boolean;
  readonly changed: boolean;
  readonly output: unknown;
  readonly missing: string[];
}

export type AskMask = (peer: BridgeEntry, session: string, tickets: readonly string[], output: unknown, timeoutMs: number) => Promise<MaskAnswer>;

/** Connects to a socket after its owner and mode check; `connectSocket` outside tests. */
export type ConnectSocket = (path: string) => Promise<Socket>;

/**
 * An error whose `code` the hook log may record: the code of a failure answer, `protocol` for an
 * answer of the wrong shape, `closed` or `timeout`. Its message never quotes the answer.
 */
function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function parseMaskAnswer(line: string): MaskAnswer {
  const m: unknown = JSON.parse(line);
  if (m === null || typeof m !== 'object' || Array.isArray(m)) throw coded('protocol', 'mask answer is not an object');
  const o = m as Record<string, unknown>;
  if (o['ok'] !== true) {
    const code = typeof o['code'] === 'string' ? o['code'] : 'unknown';
    throw coded(code, `mask failed: ${code}`);
  }
  if (o['op'] !== 'mask' || typeof o['known'] !== 'boolean' || typeof o['changed'] !== 'boolean' || !Object.hasOwn(o, 'output')) {
    throw coded('protocol', 'mask answer has the wrong shape');
  }
  const missing = o['missing'];
  if (!Array.isArray(missing) || !missing.every((x) => typeof x === 'string')) throw coded('protocol', 'mask answer has the wrong shape');
  return { known: o['known'], changed: o['changed'], output: o['output'], missing: [...(missing as string[])] };
}

export function socketAsk(maxBytes: number, connect: ConnectSocket = connectSocket): AskMask {
  return async (peer, session, tickets, output, timeoutMs) => {
    const late = (): Error => coded('timeout', `${peer.bridge} did not answer within ${timeoutMs} ms`);
    // No time left: no connection is made, nothing is written.
    if (timeoutMs <= 0) throw late();
    // One timer bounds the whole ask: connecting, writing and reading. A connection that
    // completes after the timer fired is destroyed at once.
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    let socket: Socket | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        socket?.destroy();
        reject(late());
      }, timeoutMs);
    });
    try {
      const work = (async () => {
        const s = await connect(peer.socket);
        if (timedOut) {
          s.destroy();
          throw late();
        }
        socket = s;
        s.on('error', () => {});
        s.write(`${JSON.stringify({ v: peer.v, op: 'mask', session, tickets: [...tickets], output })}\n`);
        return readLine(s, maxBytes);
      })();
      work.catch(() => {});
      const line = await Promise.race([work, expired]);
      if (line === null) throw coded('closed', `${peer.bridge} closed the connection without an answer`);
      try {
        return parseMaskAnswer(line);
      } catch (err) {
        if (err instanceof SyntaxError) throw coded('protocol', 'mask answer is not JSON');
        throw err;
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      socket?.destroy();
    }
  };
}

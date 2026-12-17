/**
 * Masking a Bash output with every bridge that holds a marker in the session, in bridge-name
 * order, each on the output of the one before. Every bridge's PostToolUse hook runs this same
 * chain, so all of them return the same output and the one Claude Code applies last cannot undo
 * another's masking. Identical in every bridge.
 */

import { withholdDeep } from '../mask/masker.ts';
import { readMarker, listMarkers } from './markers.ts';
import { ticketPattern } from './paths.ts';
import type { AskMask } from './peer.ts';
import { readEntry, type BridgeEntry } from './registry.ts';

export type ShortfallReason = 'unregistered' | 'unreadable' | 'missing' | 'failed';

export interface Shortfall {
  readonly bridge: string;
  readonly reason: ShortfallReason;
  readonly tickets: readonly string[];
}

export type ChainResult = { kind: 'none' } | { kind: 'masked'; output: unknown } | { kind: 'withheld'; shortfalls: Shortfall[] };

export interface ChainOptions {
  readonly shared: string;
  readonly session: string;
  /** This bridge's own entry, used for its own marker instead of reading the registry. */
  readonly self: BridgeEntry;
  readonly output: unknown;
  readonly ask: AskMask;
  /** Absolute end of the whole chain (ms, `now()`'s clock); the hook passes now + CHAIN_BUDGET_MS. */
  readonly deadline: number;
  now(): number;
  onError?(bridge: string, err: unknown): void;
}

/**
 * The chain's whole budget. Claude Code stops a PostToolUse hook after the timeout in
 * hooks.json (15 s); the chain must end before that, whatever the number of bridges.
 */
export const CHAIN_BUDGET_MS = 12_000;

export async function maskChain(o: ChainOptions): Promise<ChainResult> {
  let bridges: string[];
  try {
    bridges = listMarkers(o.shared, o.session);
  } catch (err) {
    o.onError?.('*', err);
    return { kind: 'withheld', shortfalls: [{ bridge: '*', reason: 'unreadable', tickets: [] }] };
  }
  if (bridges.length === 0) return { kind: 'none' };
  let output = o.output;
  let changed = false;
  const shortfalls: Shortfall[] = [];
  for (const bridge of bridges) {
    let entry: BridgeEntry | undefined;
    try {
      entry = bridge === o.self.bridge ? o.self : readEntry(o.shared, o.session, bridge);
    } catch (err) {
      o.onError?.(bridge, err);
      entry = undefined;
    }
    if (entry === undefined) {
      shortfalls.push({ bridge, reason: 'unregistered', tickets: [] });
      continue;
    }
    let tickets: string[] | undefined;
    try {
      tickets = readMarker(o.shared, o.session, bridge);
    } catch (err) {
      o.onError?.(bridge, err);
      shortfalls.push({ bridge, reason: 'unreadable', tickets: [] });
      continue;
    }
    if (tickets === undefined) continue;
    const pattern = ticketPattern(entry.ticket_prefix);
    if (tickets.length === 0 || !tickets.every((t) => pattern.test(t))) {
      shortfalls.push({ bridge, reason: 'unreadable', tickets: [] });
      continue;
    }
    const remaining = o.deadline - o.now();
    if (remaining <= 0) {
      shortfalls.push({ bridge, reason: 'failed', tickets });
      continue;
    }
    try {
      const answer = await o.ask(entry, o.session, tickets, output, remaining);
      if (!answer.known) {
        shortfalls.push({ bridge, reason: 'missing', tickets: answer.missing });
        continue;
      }
      if (answer.changed) {
        output = answer.output;
        changed = true;
      }
    } catch (err) {
      o.onError?.(bridge, err);
      shortfalls.push({ bridge, reason: 'failed', tickets });
    }
  }
  if (shortfalls.length > 0) return { kind: 'withheld', shortfalls };
  return changed ? { kind: 'masked', output } : { kind: 'none' };
}

function shortfallText(s: Shortfall): string {
  switch (s.reason) {
    case 'missing':
    case 'failed':
      return `${s.bridge}: call its release tool with ${s.tickets.length === 0 ? 'the tickets of this session' : s.tickets.join(', ')} to stop masking`;
    case 'unregistered':
      return `${s.bridge}: its masks cannot be reached in this session; the Bash output stays withheld until the session ends`;
    case 'unreadable':
      return s.bridge === '*'
        ? 'the masking markers of this session cannot be read; the Bash output stays withheld until the session ends'
        : `${s.bridge}: its masking marker cannot be read; the Bash output stays withheld until the session ends, or, when the marker is only empty, until its next redeem delivers a masked value`;
  }
}

export function withheldNote(shortfalls: readonly Shortfall[]): string {
  return `[secret bridges: output withheld, masking failed; ${shortfalls.map(shortfallText).join('; ')}]`;
}

/** `response` with every string replaced by `note`, keys and other values kept; the fixed Bash shape when it is too deep. */
export function withheldOutput(response: unknown, note: string): { output: unknown; fallback: boolean } {
  try {
    return { output: withholdDeep(response, note), fallback: false };
  } catch {
    return { output: { stdout: note, stderr: note, interrupted: false, isImage: false }, fallback: true };
  }
}

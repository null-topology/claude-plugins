/**
 * PostToolUse, for Bash only: keeps the board (the command ends, or goes on
 * in the background) and masks the command's output with every secret bridge
 * that holds a marker in the session (src/coexist/chain.ts): this bridge's
 * broker and the broker of every other registered bridge, each on the output
 * of the one before, so the hooks of all installed bridges return the same
 * output. A board failure is logged on its own and the output is still
 * masked. Any other tool is ignored, whatever the matcher in hooks.json lets
 * through: its output is not masked.
 *
 * With nothing to mask the hook returns nothing at all, never the original
 * output, so it cannot undo another bridge's rewrite. When masking fails (a
 * broker cannot be reached or lacks the mask of a ticket in its marker, as
 * after a restart, or a marker cannot be read), the output is withheld:
 * every string becomes a note saying which bridge's tickets to release, or
 * that the output stays withheld, and the keys, booleans, numbers and
 * discriminators stay, so the replacement still matches the Bash output
 * schema (Claude Code drops an `updatedToolOutput` that does not).
 */

import { CHAIN_BUDGET_MS, maskChain, withheldNote, withheldOutput } from '../coexist/chain.ts';
import { socketAsk, type AskMask } from '../coexist/peer.ts';
import { BRIDGE_NAME } from '../paths.ts';
import { MAX_OUTPUT_BYTES } from '../protocol.ts';
import { boardAfter } from './board-hooks.ts';
import { liveSessionId, type HookContext, type HookOutput } from './common.ts';
import { logHookError } from './log.ts';

function replaced(updatedToolOutput: unknown): HookOutput {
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput } };
}

/**
 * The hook log step for a bridge of the chain. A step holds lower-case
 * letters and dashes only (src/hooks/log.ts), so it names the kind of
 * bridge, not the bridge: this one, another one, or the marker directory.
 */
function maskStep(bridge: string): string {
  if (bridge === BRIDGE_NAME) return 'mask';
  return bridge === '*' ? 'marker' : 'mask-peer';
}

export async function postToolUse(ctx: HookContext, ask: AskMask = socketAsk(MAX_OUTPUT_BYTES)): Promise<HookOutput | undefined> {
  if (ctx.input['tool_name'] !== 'Bash') return undefined;
  try {
    boardAfter(ctx);
  } catch (err) {
    logHookError(ctx.stateDir, 'PostToolUse', 'board', err);
  }
  const id = liveSessionId(ctx.input);
  if (id === undefined) return undefined;
  const response = ctx.input['tool_response'];
  const result = await maskChain({
    shared: ctx.sharedDir,
    session: id,
    self: ctx.self,
    output: response,
    ask,
    deadline: Date.now() + CHAIN_BUDGET_MS,
    now: Date.now,
    onError: (bridge, err) => logHookError(ctx.stateDir, 'PostToolUse', maskStep(bridge), err),
  });
  if (result.kind === 'none') return undefined;
  if (result.kind === 'masked') return replaced(result.output);
  const { output, fallback } = withheldOutput(response, withheldNote(result.shortfalls));
  // Only a response nested too deep to walk falls back to the fixed Bash output shape.
  if (fallback) logHookError(ctx.stateDir, 'PostToolUse', 'withhold', new Error('response too deep'));
  return replaced(output);
}

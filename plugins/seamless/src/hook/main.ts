/**
 * Entry of `dist/hook.js`, started by scripts/memory-hook.sh with the event on stdin. Prints one
 * JSON object or nothing, and exits 0 whatever happens.
 */

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { readSettings } from '../settings.ts';
import { recordFailure } from '../store/directory.ts';
import { afterTool } from './after-tool.ts';
import type { HookEvent, HookOutput } from './output.ts';
import { sessionStart } from './session-start.ts';

/** For everything, from the start of the process; the timeout in hooks.json is 10 seconds. */
const LIMIT_MS = 5000;

const HANDLERS = { PostToolUse: afterTool, SessionStart: sessionStart } as const;

// Input that is no event, or a reader that has gone away: nothing to do and nobody to tell.
process.on('uncaughtException', () => process.exit(0));

const event = JSON.parse(readFileSync(0, 'utf8')) as HookEvent;
const name = event.hook_event_name as keyof typeof HANDLERS;
const start = process.env['CLAUDE_PROJECT_DIR'] || (typeof event.cwd === 'string' ? event.cwd : process.cwd());
const settings = readSettings(process.env, start);

if (Object.hasOwn(HANDLERS, name)) {
  let output: HookOutput = {};
  try {
    output = await HANDLERS[name](event, settings, performance.timeOrigin + LIMIT_MS);
  } catch (error) {
    recordFailure(settings, error);
  }
  const { context, message } = output;
  if (context !== undefined || message !== undefined) {
    const specific = context === undefined ? undefined : { hookEventName: name, additionalContext: context };
    process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: specific }));
  }
}

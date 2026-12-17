#!/usr/bin/env node
/**
 * A fake `bw` for the tests; it never talks to a server and holds no vault.
 *
 * It reads `$BITWARDENCLI_APPDATA_DIR/fake-scenario.json`, which maps a command key (the
 * arguments without `--response`, joined by spaces: `status`, `unlock --raw`, `list items`,
 * `get item <id>`, `--version`, ...) to one step or to an array of steps used in order, the
 * last one repeating. The index per key is kept in `fake-state.json` beside it. A step is
 * `{stdout?, stderr?, exit?, sleepMs?, requireKey?, ignoreTerm?}`: an object stdout is printed
 * as JSON; `requireKey` answers "Vault is locked." unless BW_SESSION equals it; `ignoreTerm`
 * makes SIGTERM do nothing. Unknown keys answer "Unknown fake command".
 *
 * Each run appends to `fake-calls.jsonl` a start record (pid, time, argv, the sorted names of
 * its environment variables, whether BW_SESSION is set, whether stdin is the null device) and,
 * unless it is killed first, an end record. No value of any variable is written.
 */

import { appendFileSync, existsSync, fstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.BITWARDENCLI_APPDATA_DIR;
const argv = process.argv.slice(2);

function answer(step) {
  if (step.stdout !== undefined) process.stdout.write(typeof step.stdout === 'string' ? step.stdout : JSON.stringify(step.stdout));
  if (step.stderr !== undefined) process.stderr.write(step.stderr);
  if (dir !== undefined) appendFileSync(join(dir, 'fake-calls.jsonl'), `${JSON.stringify({ event: 'end', pid: process.pid, at: Date.now() })}\n`);
  // No process.exit(): on a pipe stdout may still be flushing.
  process.exitCode = step.exit ?? 0;
}

function stdinIsNull() {
  try {
    const stdin = fstatSync(0);
    return stdin.isCharacterDevice() && stdin.rdev === statSync('/dev/null').rdev;
  } catch {
    return false;
  }
}

function pick() {
  if (dir === undefined) return undefined;
  const scenarioPath = join(dir, 'fake-scenario.json');
  const scenario = existsSync(scenarioPath) ? JSON.parse(readFileSync(scenarioPath, 'utf8')) : {};
  const key = argv.filter((a) => a !== '--response').join(' ');
  const entry = Object.hasOwn(scenario, key) ? scenario[key] : undefined;
  if (!Array.isArray(entry)) return entry;
  const statePath = join(dir, 'fake-state.json');
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  const index = state[key] ?? 0;
  state[key] = index + 1;
  writeFileSync(statePath, JSON.stringify(state));
  return entry[Math.min(index, entry.length - 1)];
}

const step = pick();
if (step?.ignoreTerm === true) process.on('SIGTERM', () => {});
if (dir !== undefined) {
  const start = {
    event: 'start',
    pid: process.pid,
    at: Date.now(),
    argv,
    // macOS adds __CF_USER_TEXT_ENCODING to every process's own environment at start, even
    // under `env -i`; the parent never passed it, so it is not part of what the runner sends.
    envNames: Object.keys(process.env).filter((name) => name !== '__CF_USER_TEXT_ENCODING').sort(),
    hasKey: process.env.BW_SESSION !== undefined,
    stdinNull: stdinIsNull(),
  };
  appendFileSync(join(dir, 'fake-calls.jsonl'), `${JSON.stringify(start)}\n`);
}

if (step === undefined) {
  answer({ stdout: { success: false, message: 'Unknown fake command' }, exit: 1 });
} else if (step.requireKey !== undefined && process.env.BW_SESSION !== step.requireKey) {
  answer({ stdout: { success: false, message: 'Vault is locked.' }, exit: 1 });
} else if (step.sleepMs !== undefined) {
  setTimeout(() => answer(step), step.sleepMs);
} else {
  answer(step);
}

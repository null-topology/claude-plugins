/** What the hook, the server and the command line ask of the worker, a short-lived process. */

import type { Settings } from '../settings.ts';

/**
 * One vector of length 1 per text, in order; undefined without the model, on an error or when
 * `timeoutMs` ran out. Never throws, and leaves no process behind.
 */
export async function embed(
  _settings: Settings,
  _texts: readonly string[],
  _timeoutMs: number,
): Promise<Float32Array[] | undefined> {
  return undefined;
}

/**
 * Has a worker add missing vectors to the database until none is left or `timeoutMs` ran out. Does
 * nothing while another process on the system fills. Returns how many are still missing, undefined
 * when that is unknown. Never throws, and leaves no process behind.
 */
export async function fillVectors(_settings: Settings, _timeoutMs: number): Promise<number | undefined> {
  return undefined;
}

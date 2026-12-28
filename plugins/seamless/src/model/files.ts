/** The files of the embedding model: where they lie, whether they are whole, the download. */

import type { Settings } from '../settings.ts';

/** Whether both files are in place with the pinned sizes. */
export function modelReady(_settings: Settings): boolean {
  return false;
}

export type Download = 'ready' | 'later' | 'failed';

/**
 * Makes sure the model is there. `later`: another process is at it, or the last attempt failed less
 * than a day ago; `force` skips that wait. Never throws.
 */
export async function downloadModel(_settings: Settings, _options: { readonly force?: boolean } = {}): Promise<Download> {
  return 'failed';
}

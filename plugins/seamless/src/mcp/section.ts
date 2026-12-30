/** Finds the place in a handoff file that answers a query. The word index has no text and no lines. */

import { lstatSync, readFileSync } from 'node:fs';
import { sharedWords } from '../search/words.ts';

/** The closing fence of the front matter stands on this line at the latest. */
const LAST_FENCE = 120;

export interface Place {
  /** From 1. */
  readonly line: number;
  /** The nearest heading at or above the line, without its marks; '' when there is none. */
  readonly heading: string;
  /** Whether the line belongs to the front matter. */
  readonly front: boolean;
  readonly text: string;
}

/**
 * The line of the file at `path` that shares the most words with `query`, by the tokenizer that
 * found the file, or those that weigh most by `weights`; of equal ones the first, and one of the
 * text before one of the front matter. Undefined when no line shares a word that weighs anything or
 * the file cannot be read.
 */
export function bestLine(path: string, query: string, weights?: ReadonlyMap<string, number>): Place | undefined {
  let content: string;
  try {
    // A link that took the file's place could lead out of what the session sees.
    if (!lstatSync(path).isFile()) return undefined;
    content = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  const lines = content.split('\n').map((line) => line.replace(/\r$/, ''));
  const fence = lines[0] === '---' ? lines.slice(0, LAST_FENCE).indexOf('---', 1) : -1;

  let best = -1;
  let most = 0;
  sharedWords(lines, query, weights).forEach((shared, index) => {
    const instead = shared === most && shared > 0 && best <= fence && index > fence;
    if (shared > most || instead) {
      best = index;
      most = shared;
    }
  });
  if (best < 0) return undefined;
  const front = best <= fence;
  return { line: best + 1, heading: front ? '' : headingAt(lines, fence + 1, best), front, text: lines[best]! };
}

/** The last heading in `lines` from `start` to `end`, both included, outside fenced code blocks. */
function headingAt(lines: readonly string[], start: number, end: number): string {
  let heading = '';
  let fence = '';
  for (const line of lines.slice(start, end + 1)) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== '') {
      if (mark?.[1]!.startsWith(fence) && mark[2]!.trim() === '') fence = '';
    } else if (mark && !(mark[1]!.startsWith('`') && mark[2]!.includes('`'))) {
      fence = mark[1]!;
    } else {
      const text = /^ {0,3}#{1,6}[ \t]+(.*)$/.exec(line)?.[1];
      if (text !== undefined) heading = text.trim().replace(/(^|[ \t])#+$/, '').trim();
    }
  }
  return heading;
}

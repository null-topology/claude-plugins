/** What a program can see wrong with the sentence lists of a handoff, as notes to the session. */

import { LABELS, type HandoffRow } from '../contract.ts';
import type { Sentence } from '../search/meaning.ts';
import { quote } from '../search/present.ts';

const MAX_NOTE = 600;
/** Characters of a file name and of a sentence, enough to find it. */
const MAX_NAME = 100;
const MAX_EXCERPT = 60;

const FEWEST_WORDS = 5;
const MOST_WORDS = 30;

const RULES = 'The rules are in the skill seamless:save under "The six lists".';

const MONTH =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const YEAR = '(?:19|20)\\d\\d';
// Not with dots when the year comes first: that is a version.
const DATE = new RegExp(
  [
    `(?<!\\d)${YEAR}([-/])(?:0?[1-9]|1[0-2])\\1(?:0?[1-9]|[12]\\d|3[01])(?!\\d)`,
    `(?<!\\d)(?:0?[1-9]|[12]\\d|3[01])([-/.])(?:0?[1-9]|[12]\\d|3[01])\\2${YEAR}(?!\\d)`,
    `\\b${MONTH} (?:${DAY}|${YEAR})\\b`,
    `\\b${DAY} ${MONTH}(?!\\p{L})`,
  ].join('|'),
  'u',
);

/**
 * A path on a machine. "/v1/orders" looks the same as one, so only what begins like a directory of
 * macOS, Linux or Windows counts, and "/home" and "/Users", which are also pages and resources,
 * only with something below the user.
 */
const PATH = new RegExp(
  '(?<![\\p{L}\\p{N}/.:_~-])(?<!\\b(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) )'
    + '(?:~/[\\w.]|[A-Za-z]:\\\\\\w|/(?:Users|home)/[^/\\s]+/[\\w.]'
    + '|/(?:Applications|Library|System|Volumes|private|root|etc|var|usr|opt|tmp|mnt|srv|proc|bin|sbin)/[\\w.])',
  'u',
);

/** Whether `text` names a ticket of a project that `ticket` names one of. */
function hasTicketKey(text: string, ticket: string): boolean {
  const projects = ticket.match(/\b[A-Za-z][A-Za-z0-9_]*(?=-\d+\b)/g) ?? [];
  return projects.some((project) => new RegExp(`\\b${project}-\\d+\\b`).test(text));
}

/** The rules `text` breaks, as what it "has". */
function flawsOf(text: string, ticket: string): string[] {
  const words = text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  return [
    ...(words < FEWEST_WORDS || words > MOST_WORDS ? [`${words} ${words === 1 ? 'word' : 'words'}`] : []),
    ...(DATE.test(text) ? ['a date'] : []),
    ...(PATH.test(text) ? ['an absolute path'] : []),
    ...(hasTicketKey(text, ticket) ? ['a ticket key'] : []),
  ];
}

/** Quoted text from the file, cut to `most` characters. */
function excerpt(text: string, most: number): string {
  const line = quote(text);
  return line.length <= most ? line : `${line.slice(0, most - 1).replace(/\p{Cs}$/u, '')}…`;
}

/**
 * For an active file that lacks a list every task has, or has a sentence that breaks a rule which
 * needs no understanding. `sentences` are all of the file, in order.
 */
export function fieldsNote(
  file: Pick<HandoffRow, 'file' | 'status' | 'ticket'>,
  sentences: readonly Sentence[],
): string | undefined {
  if (file.status !== 'active') return undefined;
  const missing = (['subject', 'need', 'work'] as const).filter((wanted) => !sentences.some(({ label }) => label === wanted));
  const broken = LABELS.flatMap((wanted) =>
    sentences.filter(({ label }) => label === wanted).flatMap(({ text }, i) => {
      const flaws = flawsOf(text, file.ticket);
      return flaws.length > 0 ? [`${wanted} ${i + 1} has ${flaws.join(', ')}: "${excerpt(text, MAX_EXCERPT)}".`] : [];
    }));
  if (missing.length === 0 && broken.length === 0) return undefined;

  let note = `seamless: the sentence lists of ${excerpt(file.file, MAX_NAME)} need a correction.`;
  if (missing.length > 0) note += ` Missing: ${missing.join(', ')}.`;
  for (const [i, line] of broken.entries()) {
    const left = broken.length - i - 1;
    const rest = (count: number): string =>
      `${count > 0 ? ` ${count} more ${count === 1 ? 'sentence breaks' : 'sentences break'} a rule.` : ''} ${RULES}`;
    if (`${note} ${line}${rest(left)}`.length > MAX_NOTE) return note + rest(left + 1);
    note += ` ${line}`;
  }
  return `${note} ${RULES}`;
}

/**
 * For a closed file that leaves nothing behind for similar work. One with a `next` was closed before:
 * the key is added to it when its task is resumed.
 */
export function outcomeNote(file: Pick<HandoffRow, 'file' | 'status' | 'next'>, sentences: readonly Sentence[]): string | undefined {
  if ((file.status !== 'done' && file.status !== 'dropped') || file.next !== '') return undefined;
  if (sentences.some(({ label }) => label === 'finding' || label === 'decision')) return undefined;
  return `seamless: ${excerpt(file.file, MAX_NAME)} is ${file.status} and has no finding and no decision. If something was found or chosen that `
    + `similar work would need, add a sentence for it. ${RULES}`;
}

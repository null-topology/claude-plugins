/** Hits as text for a session. What a handoff says is data here: it stays on its own line. */

import { GROUPS, type Group, type HandoffRow, type Label } from '../contract.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { cosine, queryVectors, sentenceReader, type Query, type Sentence } from './meaning.ts';
import type { Ranked } from './rank.ts';
import { sharedWords } from './words.ts';

const MAX_QUOTE = 300;

/**
 * Replaces each `<` that starts a tag: the text is put inside a frame of tags, which it must not be
 * able to close. Formatting characters behind it are looked through, since nobody sees them.
 */
const withoutTags = (text: string): string => text.replace(/<(?=\p{Cf}*(?: ?\/|\p{L}))/gu, '‹');

/**
 * Text from a handoff as one line of at most 300 characters, without tags and without control,
 * formatting and bidirectional characters.
 */
export function quote(text: string): string {
  const line = withoutTags(text.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/[\p{Cf}\p{Cs}]/gu, '')).trim();
  if (line.length <= MAX_QUOTE) return line;
  // The cut may leave the first half of a character that takes two units.
  return `${line.slice(0, MAX_QUOTE - 1).replace(/\p{Cs}$/u, '')}…`;
}

/**
 * The name of a task as `quote` gives it. One with other characters than names have stands in quotes,
 * so that it cannot pass for the date, the status and the path that follow it.
 */
export function taskName(name: string): string {
  const line = quote(name);
  return /^[\p{L}\p{Nd} ._-]+$/u.test(line) ? line : `"${line.replaceAll('"', "'")}"`;
}

/**
 * The tasks as a hint shows them, under the headings of their groups. A task that no longer fits
 * into `maxChars` is left out whole and counted in `left`.
 */
export function renderHits(
  db: DatabaseSync,
  hits: ReadonlyMap<Group, readonly Ranked[]>,
  query: Query,
  options: { readonly maxChars: number; readonly closeness: boolean },
): LaidOut {
  return layOut(
    new Map([...hits].map(([group, ranked]) => [group, ranked.map((hit) => entryOf(db, hit, query, options.closeness))])),
    options.maxChars,
  );
}

/** A task as `renderHits` shows it. */
export const entryOf = (db: DatabaseSync, hit: Ranked, query: Query, withCloseness: boolean): Entry =>
  ({ dir: hit.task.dir, lines: linesOf(db, hit, query, withCloseness) });

/** What is said of one task or file. The lines hold text from handoffs only as `quote` or `taskName` returns it. */
export interface Entry {
  readonly dir: string;
  readonly lines: readonly string[];
}

export interface LaidOut {
  readonly text: string;
  readonly shown: number;
  readonly left: number;
}

/**
 * Entries under the headings of their groups. One that no longer fits into `maxChars` is left out
 * whole and counted in `left`.
 */
export function layOut(entries: ReadonlyMap<Group, readonly Entry[]>, maxChars: number): LaidOut {
  let text = '';
  let shown = 0;
  let left = 0;
  let lastHeading = '';
  for (const group of GROUPS) {
    for (const entry of entries.get(group) ?? []) {
      const heading = group === 'other' ? `another project: ${onLine(projectOf(entry.dir))}` : group;
      const lines = [...(heading === lastHeading ? [] : [heading]), ...entry.lines];
      const longer = (text === '' ? '' : `${text}\n`) + lines.join('\n');
      if (longer.length > maxChars) {
        left++;
        continue;
      }
      text = longer;
      lastHeading = heading;
      shown++;
    }
  }
  return { text, shown, left };
}

/** The directory a session would start in, for a handoff directory at its usual place. */
export const projectOf = (dir: string): string => dir.replace(/\/\.seamless\/handoffs$/, '') || '/';

/**
 * A path as it is, since a changed one opens nothing. Only tags, what would break the line or change
 * the order in which it is read, and characters nobody sees are replaced. The two joiners stay: names
 * in some scripts and emoji need them.
 */
export const onLine = (path: string): string =>
  withoutTags(path.replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\ufffd'));

/** Date, status, `more` and path of a file. */
export const fileLine = (file: HandoffRow, ...more: string[]): string =>
  `${[quote(file.date) || 'no date', quote(file.status) || 'no status', ...more].join(', ')}: ${onLine(file.path)}`;

function linesOf(db: DatabaseSync, hit: Ranked, query: Query, withCloseness: boolean): string[] {
  const { task, closeness } = hit;
  const file = hit.closest ?? hit.file;
  const more = withCloseness && closeness !== undefined ? [`closeness ${closeness.toFixed(2)}`] : [];
  const lines = [`- ${taskName(task.name)}, ${fileLine(file, ...more)}`];
  const newest = task.files[0]!;
  if (newest !== file) lines.push(`  newest file, ${fileLine(newest)}`);

  const said = new Set<string>();
  const add = (word: string, texts: readonly string[], most: number): void => {
    const fresh = [...new Set(texts.map(quote))].filter((text) => !said.has(text)).slice(0, most);
    for (const text of fresh) {
      said.add(text);
      lines.push(`  ${word}: ${text}`);
    }
  };
  const [closest] = nearestSentences(db, file, query);
  if (closest) add('similar', [closest.text], 1);
  else if (file.summary !== '') add('summary', [file.summary], 1);

  // Findings and decisions are carried over from day to day and kept current, so an older file may
  // hold one that was replaced.
  const hasOutcome = db.prepare("SELECT 1 FROM sentence WHERE handoff = ? AND label IN ('decision', 'finding') LIMIT 1");
  const latest = task.files.find(({ id }) => hasOutcome.get(id));
  const outcome = latest ? nearestSentences(db, latest, query) : [];
  const textsOf = (wanted: Label) => outcome.filter(({ label }) => label === wanted).map(({ text }) => text);
  add('decided', textsOf('decision'), 3);
  add('found', textsOf('finding'), 2);
  return lines;
}

/**
 * The sentences of `file`, those closest to any sentence of the query first. Without vectors on
 * either side, those that share the most words with it.
 */
function nearestSentences(db: DatabaseSync, file: HandoffRow, query: Query): Sentence[] {
  const { sentences, vectors } = sentenceReader(db)(file.id);
  const asked = queryVectors(query);
  const near = vectors.length > 0 && asked.length > 0
    ? vectors.map((vector) => asked.reduce((most, other) => Math.max(most, cosine(vector, other)), -Infinity))
    : sharedWords(sentences.map(({ text }) => text), Object.values(query.lists).flat().join('\n'));
  return sentences
    .map((sentence, i) => ({ sentence, near: near[i]! }))
    .sort((a, b) => b.near - a.near)
    .map(({ sentence }) => sentence);
}

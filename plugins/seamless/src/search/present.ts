/** Hits as text for a session. What a handoff says is data here: it stays on its own line. */

import { GROUPS, MODEL_ID, type Group, type HandoffRow, type Label } from '../contract.ts';
import type { DatabaseSync } from '../store/sqlite.ts';
import { cosine, queryVectors, toVector, type Query } from './meaning.ts';
import type { Ranked } from './rank.ts';
import { wordsOf } from './words.ts';

const MAX_QUOTE = 300;

/**
 * Text from a handoff as one line of at most 300 characters, without control, formatting and
 * bidirectional characters. A `<` that starts a tag is replaced: the text is put inside a frame of
 * tags, which it must not be able to close.
 */
export function quote(text: string): string {
  const line = text
    .replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/[\p{Cf}\p{Cs}]/gu, '')
    .replace(/<(?= ?\/|\p{L})/gu, '‹')
    .trim();
  if (line.length <= MAX_QUOTE) return line;
  // The cut may leave the first half of a character that takes two units.
  return `${line.slice(0, MAX_QUOTE - 1).replace(/\p{Cs}$/u, '')}…`;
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
): { text: string; shown: number; left: number } {
  let text = '';
  let shown = 0;
  let left = 0;
  let lastHeading = '';
  for (const group of GROUPS) {
    for (const hit of hits.get(group) ?? []) {
      const heading = group === 'other' ? `another project: ${projectOf(hit.task.dir)}` : group;
      const lines = [...(heading === lastHeading ? [] : [heading]), ...linesOf(db, hit, query, options.closeness)];
      const longer = (text === '' ? '' : `${text}\n`) + lines.join('\n');
      if (longer.length > options.maxChars) {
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
const projectOf = (dir: string): string => onLine(dir.replace(/\/\.seamless\/handoffs$/, '') || '/');

/**
 * A path as it is, since a changed one opens nothing. Only what would break the line or change the
 * order in which it is read is replaced.
 */
const onLine = (path: string): string => path.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, '\ufffd');

const fileLine = (file: HandoffRow, ...more: string[]): string =>
  `${[quote(file.date) || 'no date', quote(file.status) || 'no status', ...more].join(', ')}: ${onLine(file.path)}`;

function linesOf(db: DatabaseSync, { task, file, closeness }: Ranked, query: Query, withCloseness: boolean): string[] {
  const named = withCloseness && closeness !== undefined ? [`closeness ${closeness.toFixed(2)}`] : [];
  const lines = [`- ${quote(task.name)}, ${fileLine(file, ...named)}`];
  const newest = task.files[0]!;
  if (newest !== file) lines.push(`  newest file, ${fileLine(newest)}`);

  const [closest, ...others] = nearestSentences(db, file, query);
  const add = (word: string, text: string): void => {
    lines.push(`  ${word}: ${quote(text)}`);
  };
  if (closest) add('similar', closest.text);
  else if (file.summary !== '') add('summary', file.summary);
  for (const { text } of others.filter(({ label }) => label === 'decision').slice(0, 3)) add('decided', text);
  for (const { text } of others.filter(({ label }) => label === 'finding').slice(0, 2)) add('found', text);
  return lines;
}

interface Sentence {
  readonly label: Label;
  readonly text: string;
}

/** The sentences of `file`, those closest to any sentence of the query first. */
function nearestSentences(db: DatabaseSync, file: HandoffRow, query: Query): Sentence[] {
  const vectors = queryVectors(query);
  const asked = new Set(wordsOf(Object.values(query.lists).flat().join('\n')));
  const rows = db.prepare(
    `SELECT s.label, s.text, v.value FROM sentence s LEFT JOIN vector v ON v.hash = s.hash AND v.model = ?
     WHERE s.handoff = ? ORDER BY s.id`,
  ).all(MODEL_ID, file.id) as unknown as (Sentence & { value: Uint8Array | null })[];
  return rows
    .map(({ label, text, value }) => {
      const stored = value && toVector(value);
      return {
        label,
        text,
        closeness: stored ? Math.max(-1, ...vectors.map((vector) => cosine(vector, stored))) : -1,
        // Tells sentences apart when there is no vector on one side or the other.
        shared: wordsOf(text).filter((word) => asked.has(word)).length,
      };
    })
    .sort((a, b) => b.closeness - a.closeness || b.shared - a.shared);
}

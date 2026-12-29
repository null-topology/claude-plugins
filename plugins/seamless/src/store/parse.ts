/**
 * Reads a handoff file. The grammar is the line grammar of scripts/handoff-index.sh, not YAML:
 * `summary: Retry payments: worker merged` is a valid value here. What does not fit it leaves its
 * field empty; nothing is an error. A test holds this file against that script.
 */

import { LABELS, STATUSES, type Handoff, type Label, type Lists } from '../contract.ts';

/** The closing fence stands on this line at the latest. */
const LAST_FENCE = 120;
/** Without a closing fence, keys are read up to this line. */
const LAST_KEY_UNFENCED = 40;

const ESCAPES: Readonly<Record<string, string>> = { '"': '"', '\\': '\\', t: '\t', n: '\n', r: '\r' };

const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t';

/** node:sqlite gives a text back only up to its first NUL. */
export const withoutNul = (text: string): string => text.replaceAll('\0', '\uFFFD');

/** Without spaces and tabs at both ends. A loop: /[ \t]+$/ takes quadratic time on long runs. */
function trim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isBlank(text[start])) start++;
  while (end > start && isBlank(text[end - 1])) end--;
  return text.slice(start, end);
}

/** Whether nothing but a comment follows a value. */
const isRest = (text: string): boolean => trim(text) === '' || /^[ \t]+#/.test(text);

/** Decodes the quoted scalar `text` starts with; undefined when its quote is never closed. */
function unquote(text: string): { value: string; rest: string } | undefined {
  const quote = text[0]!;
  let value = '';
  for (let i = 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === quote) {
      if (quote === '"' || text[i + 1] !== quote) return { value, rest: text.slice(i + 1) };
      value += quote;
      i++;
    } else if (c === '\\' && quote === '"') {
      const escaped = text[++i] ?? '';
      value += ESCAPES[escaped] ?? `\\${escaped}`;
    } else {
      value += c;
    }
  }
  return undefined;
}

/** A value that a comment may follow. An unquoted null is no value. */
function scalar(text: string): string {
  const value = trim(text);
  if (/^["']/.test(value)) {
    const quoted = unquote(value);
    return quoted && isRest(quoted.rest) ? quoted.value : '';
  }
  const comment = text.search(/[ \t]#/);
  const plain = trim(comment < 0 ? text : text.slice(0, comment));
  return plain === 'null' || plain === '~' ? '' : plain;
}

/** Free text: a "#" belongs to it, and so do quotes that do not enclose all of it. */
function freeText(text: string): string {
  const value = trim(text);
  if (/^["']/.test(value)) {
    const quoted = unquote(value);
    if (!quoted) return '';
    if (quoted.rest === '') return quoted.value;
  }
  return /^([|>][-+0-9]*|null|~)$/.test(value) ? '' : value;
}

/** A sentence: everything after "- ". Only quotes around the whole of it are taken off. */
function sentence(text: string): string {
  const value = trim(text);
  const quoted = /^["']/.test(value) ? unquote(value) : undefined;
  return quoted?.rest === '' ? trim(quoted.value) : value;
}

/** An unquoted list item; a nested list or map is none. */
function plainItem(text: string): string {
  const value = scalar(text);
  return /^[[{]/.test(value) ? '' : value;
}

/**
 * The items of "[a, b]" without its opening bracket; undefined when it is not well formed. Looks at
 * each character a fixed number of times: a list may be megabytes on one line, and it is read while
 * the database is locked.
 */
function flowItems(text: string): string[] | undefined {
  const items: string[] = [];
  const lastBracket = text.lastIndexOf(']');
  for (let start = 0; ; ) {
    let first = start;
    while (isBlank(text[first])) first++;
    let item: string | undefined;
    if (text[first] === '"' || text[first] === "'") {
      const quoted = unquote(text.slice(first));
      if (!quoted) return undefined;
      item = quoted.value;
      start = text.length - quoted.rest.length;
    }
    let end = start;
    while (end < text.length && text[end] !== ',' && text[end] !== ']') end++;
    if (lastBracket < end) return undefined;
    const between = text.slice(start, end);
    if (item === undefined) item = plainItem(between);
    else if (!isRest(between)) item = '';
    items.push(item);
    start = end + 1;
    if (text[end] === ']') return isRest(text.slice(start)) ? items : undefined;
  }
}

/** The day of a date or of a timestamp such as 2026-12-15T21:20:00Z; '' for anything else. */
function dayOf(text: string): string {
  const match =
    /^(\d{4}-\d\d-\d\d)(?:(?:[Tt]|[ \t]+)\d\d?:\d\d(?::\d\d(?:\.\d*)?)?[ \t]*(?:[Zz]|[-+]\d\d?(?::?\d\d)?)?)?$/.exec(text);
  return match?.[1] ?? '';
}

/** The day a file name starts with, or ends with in the older form handoff-<task>-<date>.md. */
function dayInName(file: string): string {
  const match = /^(\d{4}-\d\d-\d\d)-.+\.md$/s.exec(file) ?? /^handoff-.+-(\d{4}-\d\d-\d\d)\.md$/s.exec(file);
  return match?.[1] ?? '';
}

/** The first H1 outside a fenced code block. */
function titleOf(lines: readonly string[]): string {
  let fence = '';
  for (const line of lines) {
    const mark = /^ {0,3}(`+|~+)(.*)$/s.exec(line);
    if (fence !== '') {
      if (mark && mark[1]!.startsWith(fence) && trim(mark[2]!) === '') fence = '';
    } else if (mark && mark[1]!.length >= 3 && !(mark[1]!.startsWith('`') && mark[2]!.includes('`'))) {
      fence = mark[1]!;
    } else if (line.startsWith('# ')) {
      return trim(line.slice(2));
    }
  }
  return '';
}

const SCALARS = {
  summary: freeText,
  task: freeText,
  status: (text: string) => STATUSES.find((status) => status === scalar(text)) ?? '',
  date: (text: string) => dayOf(scalar(text)),
  started: (text: string) => dayOf(scalar(text)),
  ticket: scalar,
  previous: scalar,
  next: scalar,
  standing: scalar,
} as const;

/** The keys between the fences: the last usable value of a key counts. */
function readKeys(lines: readonly string[]): { values: Map<string, string>; lists: Map<string, string[]> } {
  const values = new Map<string, string>();
  const lists = new Map<string, string[]>(['tags', 'related', 'key_points', ...LABELS].map((key) => [key, []]));
  let open = '';
  for (const line of lines) {
    if (isBlank(line[0])) {
      const item = /^[ \t]+-(?=[ \t])/.exec(line);
      if (open === '' || !item) continue;
      const text = line.slice(item[0].length);
      const asLabel = open !== 'tags' && open !== 'related';
      const value = asLabel ? sentence(text) : /^[ \t]*["']/.test(text) ? scalar(text) : plainItem(text);
      if (value !== '') lists.get(open)!.push(value);
      continue;
    }
    if (line === '' || line.startsWith('#')) continue;
    open = '';
    const key = /^([A-Za-z_][A-Za-z0-9_-]*):/.exec(line)?.[1];
    if (key === undefined) continue;
    const text = line.slice(key.length + 1);
    if (lists.has(key)) {
      const value = trim(text);
      if (value.startsWith('[')) {
        const items = flowItems(value.slice(1));
        if (items) lists.set(key, items.filter((item) => item !== ''));
      } else if (isRest(text)) {
        lists.set(key, []);
        open = key;
      }
    } else if (Object.hasOwn(SCALARS, key)) {
      const value = SCALARS[key as keyof typeof SCALARS](text);
      if (value !== '') values.set(key, value);
    }
  }
  return { values, lists };
}

/**
 * The handoff in `content`, whose file is called `file`. `side` holds the lists that fields.jsonl
 * has for it; they count only when the front matter has none. Never throws.
 */
export function parseHandoff(file: string, content: string, side?: Partial<Lists>): Handoff {
  const raw = withoutNul(content).split('\n');
  const lines = raw.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  let keysEnd = 0;
  let titleStart = 0;
  let bodyStart = 0;
  if (lines[0] === '---') {
    const fence = lines.slice(0, LAST_FENCE).indexOf('---', 1);
    keysEnd = fence > 0 ? fence : LAST_KEY_UNFENCED;
    // As in the index: the line after the last key belongs to neither part.
    titleStart = fence > 0 ? fence + 1 : LAST_KEY_UNFENCED + 1;
    // Without a closing fence the lines read as keys may as well be text: their words are kept.
    bodyStart = fence > 0 ? fence + 1 : 1;
  }
  const { values, lists } = readKeys(lines.slice(1, Math.max(keysEnd, 1)));
  const value = (key: keyof typeof SCALARS): string => values.get(key) ?? '';

  const has = LABELS.some((label) => lists.get(label)!.length > 0);
  const listOf = (label: Label): string[] => (has ? lists.get(label)! : [...(side?.[label] ?? [])]);

  return {
    date: value('date') || dayInName(file),
    status: value('status') as Handoff['status'],
    task: value('task'),
    ticket: value('ticket'),
    started: value('started'),
    previous: value('previous'),
    next: value('next'),
    standing: value('standing') === 'true',
    title: titleOf(lines.slice(titleStart)),
    summary: value('summary'),
    tags: lists.get('tags')!,
    related: lists.get('related')!,
    keyPoints: lists.get('key_points')!,
    lists: Object.fromEntries(LABELS.map((label) => [label, listOf(label)])) as Lists,
    body: raw.slice(bodyStart).join('\n'),
  };
}

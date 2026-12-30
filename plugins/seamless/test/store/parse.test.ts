import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHandoff } from '../../src/store/parse.ts';
import { temporary } from './support.ts';

const FILE = '2026-03-04-payment-retries.md';
const document = (...lines: string[]): string => lines.join('\n');

test('a list on one line, well formed or not', () => {
  const tagsOf = (list: string): readonly string[] => parseHandoff(FILE, `---\ntags: ${list}\n---\n`).tags;
  const cases: Record<string, readonly string[]> = {
    '[a, b]': ['a', 'b'],
    '[ a b ,\tc ]  # why': ['a b', 'c'],
    '[]': [],
    '[a, , b,]': ['a', 'b'],
    '["a, ]b", \'it\'\'s\' , c]': ['a, ]b', "it's", 'c'],
    '["a" # x, b]': ['a', 'b'],
    '["a" x, b]': ['b'],
    '[a"b, c\'d]': ['a"b', "c'd"],
    '[[a], b]': [],
    '[{a: b}, c]': ['c'],
    '[a, b': [],
    '[a, "b]': [],
    '[a, b] c': [],
    '[a, b]#c': [],
    '[a, "b"': [],
    '["\\"", null, ~, "null"]': ['"', 'null'],
  };
  for (const [list, expected] of Object.entries(cases)) assert.deepEqual(tagsOf(list), expected, list);
});

test('a line of megabytes takes a moment', () => {
  const lines = [
    `tags: [${'a,'.repeat(1_000_000)}b]`, `tags: [${'"a", '.repeat(400_000)}b]`, `tags: [${'a,'.repeat(1_000_000)}`,
    `tags: [${' '.repeat(2_000_000)}`, `date: 2026-01-01${' '.repeat(2_000_000)}x`, `need: ${' '.repeat(2_000_000)}x`,
    `ticket: "a"${' '.repeat(2_000_000)}x`, `summary: ${' '.repeat(2_000_000)}`,
  ];
  for (const line of lines) {
    const start = performance.now();
    parseHandoff(FILE, `---\n${line}\n---\n`);
    const ms = performance.now() - start;
    assert.ok(ms < 1000, `${line.slice(0, 20)}: ${ms} ms`);
  }
});

test('a full front matter', () => {
  const handoff = parseHandoff(
    FILE,
    document(
      '---',
      'task: payment-retries',
      'ticket: ABC-123',
      'date: 2026-03-05T10:00:00Z',
      'started: 2026-03-04',
      'status: active                    # active | frozen | done | dropped',
      'previous: 2026-03-04-payment-retries.md',
      'standing: true  # a journal',
      'summary: Retry payments: worker merged, issue #4 open',
      'repos: [services/payments]',
      'tags: [payments, "a, b"]',
      'related:',
      '  - order-refunds  # the other one',
      'key_points:',
      '  - capped at 5 minutes: see #7',
      'subject:',
      '  - A payment worker that charges customers: one by one.',
      'need:',
      '  - "The worker loses a charge."',
      '  - The "worker" stops # never restarts',
      '  - ',
      'work:',
      '---',
      '',
      '# Payment retries ',
      '',
      'Text.',
    ),
  );
  assert.deepEqual(handoff, {
    date: '2026-03-05',
    status: 'active',
    task: 'payment-retries',
    ticket: 'ABC-123',
    started: '2026-03-04',
    previous: '2026-03-04-payment-retries.md',
    next: '',
    standing: true,
    title: 'Payment retries',
    summary: 'Retry payments: worker merged, issue #4 open',
    tags: ['payments', 'a, b'],
    related: ['order-refunds'],
    keyPoints: ['capped at 5 minutes: see #7'],
    lists: {
      subject: ['A payment worker that charges customers: one by one.'],
      need: ['The worker loses a charge.', 'The "worker" stops # never restarts'],
      work: [],
      setting: [],
      finding: [],
      decision: [],
    },
    body: '\n# Payment retries \n\nText.',
  });
});

describe('the front matter ends', () => {
  const filler = (count: number): string[] => Array.from({ length: count }, () => 'need:\n  - A sentence.').join('\n').split('\n').slice(0, count);
  const keys = (closing: number | undefined, at: number): string[] => {
    const lines = ['---', ...filler(130)];
    lines[at - 1] = 'next: late.md';
    if (closing !== undefined) lines[closing - 1] = '---';
    return lines;
  };
  test('at a fence up to line 120', () => {
    assert.equal(parseHandoff(FILE, document(...keys(120, 119))).next, 'late.md');
    assert.equal(parseHandoff(FILE, document(...keys(60, 61))).next, '');
  });
  test('at line 40 without a fence by line 120', () => {
    assert.equal(parseHandoff(FILE, document(...keys(undefined, 40))).next, 'late.md');
    assert.equal(parseHandoff(FILE, document(...keys(121, 41))).next, '');
  });
  test('without a fence all after the first line is body too', () => {
    const lines = keys(undefined, 40);
    lines[4] = '# No title here';
    lines[60] = '# The title';
    const handoff = parseHandoff(FILE, document(...lines));
    assert.equal(handoff.body, document(...lines.slice(1)));
    assert.equal(handoff.title, 'The title');
    const short = parseHandoff(FILE, document('---', 'status: active', '', '# Ledgers', 'The worker.'));
    assert.deepEqual([short.status, short.title, short.body], ['active', '', 'status: active\n\n# Ledgers\nThe worker.']);
  });
});

test('whatever cannot be read leaves the name, its date and the body', () => {
  for (const content of ['', '\n', 'no front matter\n', '\u0001\uFFFD', '---', '---\n: : :\n- x\n[]\n', '----\ndate: 2026-01-01\n---\n']) {
    const handoff = parseHandoff(FILE, content);
    assert.equal(handoff.date, '2026-03-04', JSON.stringify(content));
    assert.equal(handoff.task, '');
    assert.ok(handoff.body === '' || content.endsWith(handoff.body));
  }
  assert.equal(parseHandoff('handoff-queue-2026-01-02.md', '').date, '2026-01-02');
  assert.equal(parseHandoff('notes.md', '').date, '');
});

test('the title is the first H1 outside a code block', () => {
  assert.equal(parseHandoff(FILE, '```sh\n# comment\n```\n## Two\n# The title\n# Another\n').title, 'The title');
});

test('lists of the side file count only for a file without any', () => {
  const side = { need: ['From the side file.'], finding: ['Also from there.'] };
  assert.deepEqual(parseHandoff(FILE, '# Old\n', side).lists.need, ['From the side file.']);
  const own = parseHandoff(FILE, document('---', 'need:', '  - Its own.', '---'), side).lists;
  assert.deepEqual([own.need, own.finding], [['Its own.'], []]);
});

test('a long run of spaces costs no quadratic time', () => {
  const start = Date.now();
  const spaces = ' '.repeat(300_000);
  parseHandoff(FILE, document('---', `summary: a${spaces}b`, `ticket: a${spaces}b`, 'need:', `  - a${spaces}b`, '---', `# a${spaces}b`));
  assert.ok(Date.now() - start < 1000);
});

/** What handoff-index.sh writes and parseHandoff reads must be the same: both follow one grammar. */
test('reads every key as the index does', () => {
  // A small generator with a fixed seed, so that a failure repeats.
  let seed = 20260304;
  const pick = <T>(items: readonly T[]): T => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return items[(seed >> 8) % items.length]!;
  };
  const values = [
    ' plain', ' a: b # c', '  spaced  ', ' "quoted"', ' "quoted" # comment', ' "a" and "b"', " 'it''s'", " 'open", ' "open',
    ' "tab\\t \\q \\\\ end"', ' null', ' ~', ' |', ' >-', '', ' #none', ' x#y', ' 2026-01-02', ' 2026-01-02T03:04:05Z',
    ' 2026-01-02 3:04 +02', ' 2026-1-2', ' "2026-02-03"', ' active', ' done # x', ' dropped', ' "frozen"', ' closed', ' Größe, ça va',
    ' [a, b]', ' [a, "b, c", \'d\'] # e', ' [a', ' [[a], {b}, c]', ' []', ' [ , a]', ' [a] b', ' ["a" x, b]', '\ttabbed',
  ];
  const keys = ['summary', 'task', 'tags', 'related', 'status', 'date', 'started', 'ticket', 'previous', 'next', 'other'];
  const items = ['  - one', '  - "two" # c', '\t- three, four', '  - [no]', '  -none', '  - ', '- outdented', '  text', '# comment', '', '  - \'x'];
  const bodies = ['# Title # one', '  # Indented', '~~~\n# code\n~~~\n# After', '```a`\n# Title', '#no', '#   ', '## Two\ntext'];

  const home = temporary();
  const dir = join(home, 'p/.seamless/handoffs');
  mkdirSync(dir, { recursive: true });
  const contents = new Map<string, string>();
  for (let i = 0; i < 400; i++) {
    const lines = [pick(['---', '---', '---', '---', '---', '--- ', 'x'])];
    for (let n = pick([1, 3, 6, 10]); n > 0; n--) lines.push(pick([true, true, false]) ? pick(keys) + ':' + pick(values) : pick(items));
    lines.push(pick(['---', '---', '---', '---', 'text']), '', pick(bodies));
    const file = pick([`2026-04-05-n${i}.md`, `handoff-n${i}-2026-04-06.md`, `n${i}.md`]);
    contents.set(file, lines.join(pick(['\n', '\n', '\r\n'])) + pick(['', '\n']));
    writeFileSync(join(dir, file), contents.get(file)!);
  }
  for (const at of [3, 40, 41, 42, 60]) {
    const lines = ['---', ...Array.from({ length: 70 }, () => 'text')];
    lines[at - 1] = `# At line ${at}`;
    contents.set(`unfenced-${at}.md`, lines.join('\n'));
    writeFileSync(join(dir, `unfenced-${at}.md`), lines.join('\n'));
  }
  execFileSync('sh', [fileURLToPath(new URL('../../scripts/handoff-index.sh', import.meta.url)), dir], {
    env: { PATH: process.env['PATH'], HOME: home, CLAUDE_PROJECT_DIR: join(home, 'p') },
  });

  const decode = (cell: string): string =>
    cell.replace(/\\(.)/g, (_, c: string) => ({ t: '\t', n: '\n', r: '\r' })[c] ?? c);
  const encodeList = (list: readonly string[]): string =>
    list.map((item) => item.replace(/[\\,\t]/g, (c) => (c === '\t' ? '\\t' : `\\${c}`))).join(',');
  const rows = readFileSync(join(dir, 'index.tsv'), 'utf8').split('\n').slice(1, -1);
  assert.equal(rows.length, contents.size);
  assert.ok(contents.size >= 405);
  for (const row of rows) {
    const [date, , status, task, ticket, file, previous, next, related, started, tags, summary] = row.split('\t') as string[];
    const content = contents.get(file!)!;
    const mine = parseHandoff(file!, content);
    assert.deepEqual(
      [mine.date, mine.status, mine.task, mine.ticket, mine.previous, mine.next, encodeList(mine.related), mine.started,
        encodeList(mine.tags), mine.summary || mine.title],
      [date, status, decode(task!), decode(ticket!), decode(previous!), decode(next!), related, started, tags, decode(summary!)],
      JSON.stringify(content),
    );
  }
});

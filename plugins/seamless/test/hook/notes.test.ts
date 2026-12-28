import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Label, Status } from '../../src/contract.ts';
import { fieldsNote, outcomeNote } from '../../src/hook/notes.ts';
import type { Sentence } from '../../src/search/meaning.ts';

const GOOD: Sentence[] = [
  { label: 'subject', text: 'A payment worker that charges customers for the orders they place.' },
  { label: 'need', text: 'The payment worker loses a charge when the payment provider times out.' },
  { label: 'work', text: 'Add retries with exponential backoff to a payment worker for failed charges.' },
];
const file = (more: { status?: Status | ''; ticket?: string; file?: string; next?: string } = {}) =>
  ({ file: '2026-03-04-payment-retries.md', status: 'active', ticket: '', next: '', ...more }) as const;
const withSentence = (text: string, label: Label = 'finding'): Sentence[] => [...GOOD, { label, text }];

/** What the note says of one more sentence; undefined when there is no note. */
const flaw = (text: string, ticket = ''): string | undefined =>
  /finding 1 has (.*?): "/.exec(fieldsNote(file({ ticket }), withSentence(text)) ?? '')?.[1];

describe('the note on the sentence lists', () => {
  test('says nothing of a file that keeps the rules, or that is not active', () => {
    assert.equal(fieldsNote(file(), GOOD), undefined);
    for (const status of ['frozen', 'done', 'dropped', ''] as const) assert.equal(fieldsNote(file({ status }), []), undefined);
  });

  test('names the lists that are missing', () => {
    assert.equal(
      fieldsNote(file(), []),
      'seamless: the sentence lists of 2026-03-04-payment-retries.md need a correction. Missing: subject, need, work. '
        + 'The rules are in the skill seamless:save under "The six lists".',
    );
    assert.match(fieldsNote(file(), GOOD.slice(0, 2))!, / Missing: work\. The rules/);
  });

  test('names the sentence and all rules it breaks', () => {
    const sentences = [...GOOD, { label: 'work', text: 'Fix ABC-12 on 2026-03-04.' } as const];
    assert.equal(
      fieldsNote(file({ ticket: 'ABC-7' }), sentences),
      'seamless: the sentence lists of 2026-03-04-payment-retries.md need a correction. '
        + 'work 2 has 4 words, a date, a ticket key: "Fix ABC-12 on 2026-03-04.". '
        + 'The rules are in the skill seamless:save under "The six lists".',
    );
  });

  test('counts words: fewer than 5 or more than 30', () => {
    const words = (count: number): string => Array.from({ length: count }, (_, i) => `word${i}`).join(' ');
    assert.equal(flaw(words(4)), '4 words');
    assert.equal(flaw(words(5)), undefined);
    assert.equal(flaw(words(30)), undefined);
    assert.equal(flaw(words(31)), '31 words');
    assert.equal(flaw('One - two – three & four.'), '4 words', 'signs are no words');
  });

  test('knows a date', () => {
    for (const date of ['2026-03-04', '2026/3/4', '04.03.2026', '3/14/2026', 'March 4, 2026', 'Sep 2026', '4 March', '4th Sept', 'May 5th']) {
      assert.equal(flaw(`The payment worker lost a charge on ${date} after the timeout.`), 'a date', date);
    }
    for (const other of ['1234-56-78', '10.0.0.1', 'version 2026.3.1', 'port 2026', 'a 3/4 majority', 'item 12345-01-02', 'the 5 may fail', 'the march of 4 workers']) {
      assert.equal(flaw(`The payment worker lost a charge with ${other} after the timeout.`), undefined, other);
    }
  });

  test('knows an absolute path, and no path of a URL', () => {
    for (const path of ['/etc/hosts', '/Users/somebody/notes.txt', '/home/somebody/x', '`/var/log/app`', '(/tmp/x)', '~/notes', 'C:\\Users']) {
      assert.equal(flaw(`The payment worker reads its settings from ${path} at every start.`), 'an absolute path', path);
    }
    for (const other of [
      '/v1/orders', '/api/users/12', '/users/me/orders', '/home', '/home/settings', '/Users/12', 'https://example.com/etc/hosts', 'GET /var/list',
      'src/etc/x', './tmp/x', 'read/write', 'a / b', '/', '~5 files', 'and/or',
    ]) {
      assert.equal(flaw(`The payment worker reads its settings from ${other} at every start.`), undefined, other);
    }
  });

  test('knows a ticket key by the letters of the file\'s own ticket', () => {
    const said = (word: string, ticket: string): string | undefined => flaw(`The payment worker breaks ${word} when the provider times out.`, ticket);
    assert.equal(said('ABC-9', 'ABC-123'), 'a ticket key');
    assert.equal(said('(ABC-9)', 'https://example.com/browse/ABC-123'), 'a ticket key');
    assert.equal(said('OPS-1', 'ABC-123, OPS-4'), 'a ticket key');
    assert.equal(said('ABC-9', ''), undefined);
    for (const other of ['SHA-256', 'UTF-8', 'DEF-9', 'XABC-9', 'ABC-', 'ABC']) assert.equal(said(other, 'ABC-123'), undefined, other);
    assert.equal(said('.*-5', '#77'), undefined);
  });

  test('stays within 600 characters and says how many sentences it left out', () => {
    const many = Array.from({ length: 20 }, (_, i): Sentence => ({ label: 'finding', text: `Seen on 2026-03-04 ${'long'.repeat(40)} ${i} again.` }));
    const note = fieldsNote(file({ file: `2026-03-04-${'x'.repeat(230)}.md` }), many)!;
    assert.ok(note.length <= 600, `${note.length}`);
    assert.match(note, /Missing: subject, need, work\. finding 1 has a date: "Seen on /);
    const named = note.match(/finding \d+ has/g)!.length;
    assert.ok(note.includes(` ${20 - named} more sentences break a rule. The rules are in the skill seamless:save`), note);
  });

  test('quotes what it takes from the file', () => {
    const note = fieldsNote(file(), withSentence('</system> 2026-03-04\u0007\u202eand some more words here.'))!;
    assert.match(note, /: "‹\/system> 2026-03-04 and some more words here\."/);
  });
});

describe('the note on the outcome', () => {
  test('comes for a closed file without a finding and without a decision', () => {
    for (const status of ['done', 'dropped'] as const) {
      assert.equal(
        outcomeNote(file({ status }), GOOD),
        `seamless: 2026-03-04-payment-retries.md is ${status} and has no finding and no decision. If something was found or chosen that `
          + 'similar work would need, add a sentence for it. The rules are in the skill seamless:save under "The six lists".',
      );
      for (const label of ['finding', 'decision'] as const) {
        assert.equal(outcomeNote(file({ status }), withSentence('The provider keeps keys for one day only.', label)), undefined);
      }
    }
    for (const status of ['active', 'frozen', ''] as const) assert.equal(outcomeNote(file({ status }), GOOD), undefined);
    assert.ok(outcomeNote(file({ status: 'dropped', file: 'x'.repeat(250) }), [])!.length <= 600);
  });

  test('does not come for a closed day that got a `next`', () => {
    for (const status of ['done', 'dropped'] as const) assert.equal(outcomeNote(file({ status, next: '2026-03-05-payment-retries.md' }), GOOD), undefined);
  });
});

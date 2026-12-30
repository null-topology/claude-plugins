import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { bestLine } from '../../src/mcp/section.ts';
import { put, temporary } from '../store/support.ts';

const root = temporary();
let count = 0;
const find = (content: string, query: string) => bestLine(put(join(root, `${count++}.md`), content), query);

describe('bestLine', () => {
  test('is the line that shares the most words with the query, with the heading above it', () => {
    const text = '---\ndate: 2026-01-01\n---\n# Refunds\n\nA worker.\n\n## What was tried\n\nA lock table.\nThe worker retries a refund.\n\n## Next\nRefund.\n';
    assert.deepEqual(find(text, 'worker that retried refunds'), {
      line: 11, heading: 'What was tried', front: false, text: 'The worker retries a refund.',
    });
  });

  test('a heading is found itself, and loses its marks', () => {
    assert.deepEqual(find('# One\n  ### Retry the worker ###\ntext\n', 'retry worker'), {
      line: 2, heading: 'Retry the worker', front: false, text: '  ### Retry the worker ###',
    });
  });

  test('without a heading above it there is none', () => {
    assert.deepEqual(find('Retry the worker.\n# Later\n', 'retry'), { line: 1, heading: '', front: false, text: 'Retry the worker.' });
    assert.deepEqual(find('no heading\r\nretry here\r\n', 'retry'), { line: 2, heading: '', front: false, text: 'retry here' });
  });

  test('a heading inside a code fence is none', () => {
    const text = [
      '## Real', '```sh', '# a comment', '~~~', '## also inside', 'retry one', '```', 'retry two worker', '~~~~', '# x', '~~~', 'retry three worker queue',
      '~~~~', '``` not `a` fence', '## Second', 'retry four worker queue table',
    ].join('\n');
    assert.deepEqual(find(text, 'retry one')?.heading, 'Real');
    assert.deepEqual(find(text, 'retry two worker'), { line: 8, heading: 'Real', front: false, text: 'retry two worker' });
    assert.deepEqual(find(text, 'retry three worker queue')?.heading, 'Real');
    assert.deepEqual(find(text, 'retry four worker queue table')?.heading, 'Second');
  });

  test('a line of the front matter is named as one, and gives way to the text when both share as much', () => {
    const text = '---\nsummary: Retry the worker\ntags: [queue]\n---\n# T\nretry a worker\n';
    assert.deepEqual(find(text, 'retry worker'), { line: 6, heading: 'T', front: false, text: 'retry a worker' });
    assert.deepEqual(find(text, 'queue'), { line: 3, heading: '', front: true, text: 'tags: [queue]' });
    // Without a closing fence it is text like any other.
    assert.deepEqual(find('---\nsummary: queue\n', 'queue')?.front, false);
  });

  test('weighs the words when it is told what each says, and takes no line for one that says nothing', () => {
    const path = put(join(root, 'weights.md'), '# T\nwith the best for a start\nthe refund\nurl and checkout\nreads checkout_url\n');
    const weights = new Map([['with', 0], ['the', 0], ['for', 0], ['best', 0.5], ['refunds', 3], ['checkout', 1], ['url', 1], ['checkout url', 4]]);
    assert.equal(bestLine(path, 'with the best refunds for', weights)?.line, 3);
    assert.equal(bestLine(path, 'with the best for', weights)?.line, 2);
    assert.equal(bestLine(path, 'with the for', weights), undefined);
    assert.equal(bestLine(path, 'checkout_url', weights)?.line, 5);
  });

  test('is undefined when no line shares a word, and when there is no regular file to read', () => {
    assert.equal(find('# One\ntext\n', 'other'), undefined);
    assert.equal(find('', 'other'), undefined);
    assert.equal(bestLine(join(root, 'none.md'), 'text'), undefined);
    assert.equal(bestLine(root, 'text'), undefined);
    const outside = put(join(root, 'outside/secret.txt'), 'text\n');
    symlinkSync(outside, join(root, 'link.md'));
    assert.equal(bestLine(join(root, 'link.md'), 'text'), undefined);
  });
});

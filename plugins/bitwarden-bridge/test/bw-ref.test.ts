import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldRef, formatPath, itemRef, MAX_REF_LENGTH, parseFieldRef, parseItemRef, RefError, SCHEME } from '../src/bw-ref.ts';
import { STANDARD_KEYS, type Group } from '../src/fields.ts';

const ID = '0b6c3c1e-8f0a-4a57-9d43-2f1f0c9a7e11';

function refError(fn: () => unknown, message?: RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof RefError, `expected a RefError, got ${String(caught)}`);
  assert.equal(caught.code, 'bad_ref');
  if (message !== undefined) assert.match(caught.message, message);
}

describe('item references', () => {
  const good: readonly [string, { vault: string; item: string }][] = [
    ['bw://~/GitHub', { vault: '~', item: 'GitHub' }],
    [`bw://Acme Org/${ID}`, { vault: 'Acme Org', item: ID }],
    ['bw://My vault/Deploy server', { vault: 'My vault', item: 'Deploy server' }],
  ];
  for (const [text, expected] of good) {
    test(`${text} parses`, () => {
      assert.deepEqual(parseItemRef(text), expected);
      assert.equal(itemRef(expected.vault, expected.item), text);
    });
  }

  const bad: readonly [label: string, text: string][] = [
    ['missing scheme', '~/GitHub'],
    ['another scheme', 'op://~/GitHub'],
    ['empty vault', 'bw:///GitHub'],
    ['empty item', 'bw://~/'],
    ['vault only', 'bw://~'],
    ['a third segment', 'bw://~/GitHub/login'],
    ['a control character', 'bw://~/Git\u0007Hub'],
    ['a newline', 'bw://~/Git\nHub'],
    ['DEL', 'bw://~/Git\u007fHub'],
    ['over the length limit', `bw://~/${'x'.repeat(MAX_REF_LENGTH)}`],
  ];
  for (const [label, text] of bad) {
    test(`${label} is bad_ref`, () => refError(() => parseItemRef(text)));
  }

  test(`a reference of exactly ${MAX_REF_LENGTH} characters parses`, () => {
    const name = 'x'.repeat(MAX_REF_LENGTH - SCHEME.length - 2);
    assert.equal(parseItemRef(`bw://~/${name}`).item, name);
  });
});

describe('field paths', () => {
  const groups = Object.keys(STANDARD_KEYS) as Group[];
  const standard = groups.flatMap((g) => STANDARD_KEYS[g].map((k) => `${g}/${k}`));
  const round = [
    'login/username',
    'login/password',
    'login/totp',
    'login/uri/1',
    'login/uri/12',
    'card/holder',
    'card/brand',
    'card/exp-month',
    'card/exp-year',
    'card/number',
    'card/code',
    ...standard,
    'notes',
    'fields/API key',
    'fields/#1',
    'fields/#10',
  ];

  test('every identity, ssh, bank, license and passport key is in the list', () => {
    for (const g of ['identity', 'ssh', 'bank', 'license', 'passport'] as const) assert.ok(STANDARD_KEYS[g].length > 0, g);
    assert.equal(standard.length, 63);
  });

  for (const path of new Set(round)) {
    test(`${path} parses and formats back to the same text`, () => {
      const parsed = parseFieldRef(`bw://~/GitHub/${path}`);
      assert.equal(parsed.vault, '~');
      assert.equal(parsed.item, 'GitHub');
      assert.equal(formatPath(parsed.path), path);
      assert.equal(fieldRef('~', 'GitHub', parsed.path), `bw://~/GitHub/${path}`);
    });
  }

  test('the parsed shapes', () => {
    assert.deepEqual(parseFieldRef('bw://~/a/login/password').path, { kind: 'standard', group: 'login', key: 'password' });
    assert.deepEqual(parseFieldRef('bw://~/a/login/totp').path, { kind: 'totp' });
    assert.deepEqual(parseFieldRef('bw://~/a/login/uri/12').path, { kind: 'uri', index: 12 });
    assert.deepEqual(parseFieldRef('bw://~/a/notes').path, { kind: 'notes' });
    assert.deepEqual(parseFieldRef('bw://~/a/fields/API key').path, { kind: 'custom', name: 'API key' });
    assert.deepEqual(parseFieldRef('bw://~/a/fields/#10').path, { kind: 'customIndex', index: 10 });
    assert.deepEqual(parseFieldRef('bw://~/a/passport/national-id').path, { kind: 'standard', group: 'passport', key: 'national-id' });
  });

  const rejected: readonly [path: string, message?: RegExp][] = [
    ['login/uri/0'],
    ['login/uri/01'],
    ['login/uri/x'],
    ['login/uri'],
    ['fields/#0'],
    ['fields/#01'],
    ['fields/'],
    ['fields'],
    ['fields/a/b', /fields\/#<n>/],
    ['card/pin'],
    ['notes/x'],
    ['login'],
    ['ssh/private-key/x'],
    ['login/totp/x'],
    ['bank/iban/1'],
  ];
  for (const [path, message] of rejected) {
    test(`${path} is bad_ref`, () => refError(() => parseFieldRef(`bw://~/GitHub/${path}`), message));
  }

  test('a field reference needs a path; an item reference has none', () => {
    refError(() => parseFieldRef('bw://~/GitHub'));
    refError(() => parseFieldRef('bw://~/'));
    refError(() => parseFieldRef('GitHub/login/password'));
  });
});

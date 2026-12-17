import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BackendError } from '../src/broker/backend.ts';
import {
  customFieldAt,
  customFieldsOf,
  itemTypeName,
  kindOf,
  MIN_MASK_LENGTH,
  notesOf,
  parseItem,
  STANDARD_FIELDS,
  STANDARD_KEYS,
  standardFieldsOf,
  totpOf,
  urisOf,
  type FieldClass,
  type Group,
  type Item,
} from '../src/fields.ts';
import {
  bankAccountItem,
  cardItem,
  driversLicenseItem,
  identityItem,
  loginItem,
  passportItem,
  sealedItem,
  secureNoteItem,
  sshKeyItem,
  type ItemSpec,
} from './fixtures/bw-envelopes.ts';

const ID = '0b6f3c1e-8f0a-4a57-9d43-2f1f0c9a7e11';
const ORG = '5d1c9a77-1111-4c2e-8a0b-3f6e2d7c9b00';

/**
 * Each path with the JSON object and property bw 2026.11.2 prints for it (the export classes of
 * bw.js), and its class. Written out here rather than read from the table, so a wrong table row
 * fails.
 */
const EXPECTED: readonly [path: string, object: string, property: string, cls: FieldClass][] = [
  ['login/username', 'login', 'username', 'plain'],
  ['login/password', 'login', 'password', 'secret'],
  ['card/holder', 'card', 'cardholderName', 'plain'],
  ['card/exp-month', 'card', 'expMonth', 'plain'],
  ['card/exp-year', 'card', 'expYear', 'plain'],
  ['card/code', 'card', 'code', 'secret'],
  ['card/brand', 'card', 'brand', 'plain'],
  ['card/number', 'card', 'number', 'secret'],
  ['identity/title', 'identity', 'title', 'plain'],
  ['identity/middle-name', 'identity', 'middleName', 'plain'],
  ['identity/address1', 'identity', 'address1', 'plain'],
  ['identity/address2', 'identity', 'address2', 'plain'],
  ['identity/address3', 'identity', 'address3', 'plain'],
  ['identity/city', 'identity', 'city', 'plain'],
  ['identity/state', 'identity', 'state', 'plain'],
  ['identity/postal-code', 'identity', 'postalCode', 'plain'],
  ['identity/country', 'identity', 'country', 'plain'],
  ['identity/company', 'identity', 'company', 'plain'],
  ['identity/email', 'identity', 'email', 'plain'],
  ['identity/phone', 'identity', 'phone', 'plain'],
  ['identity/ssn', 'identity', 'ssn', 'secret'],
  ['identity/username', 'identity', 'username', 'plain'],
  ['identity/passport-number', 'identity', 'passportNumber', 'secret'],
  ['identity/license-number', 'identity', 'licenseNumber', 'secret'],
  ['identity/first-name', 'identity', 'firstName', 'plain'],
  ['identity/last-name', 'identity', 'lastName', 'plain'],
  ['ssh/private-key', 'sshKey', 'privateKey', 'secret'],
  ['ssh/public-key', 'sshKey', 'publicKey', 'plain'],
  ['ssh/fingerprint', 'sshKey', 'keyFingerprint', 'plain'],
  ['bank/bank-name', 'bankAccount', 'bankName', 'plain'],
  ['bank/name-on-account', 'bankAccount', 'nameOnAccount', 'plain'],
  ['bank/account-type', 'bankAccount', 'accountType', 'plain'],
  ['bank/account-number', 'bankAccount', 'accountNumber', 'secret'],
  ['bank/routing-number', 'bankAccount', 'routingNumber', 'plain'],
  ['bank/branch-number', 'bankAccount', 'branchNumber', 'plain'],
  ['bank/pin', 'bankAccount', 'pin', 'secret'],
  ['bank/swift-code', 'bankAccount', 'swiftCode', 'plain'],
  ['bank/iban', 'bankAccount', 'iban', 'secret'],
  ['bank/contact-phone', 'bankAccount', 'bankContactPhone', 'plain'],
  ['license/first-name', 'driversLicense', 'firstName', 'plain'],
  ['license/middle-name', 'driversLicense', 'middleName', 'plain'],
  ['license/last-name', 'driversLicense', 'lastName', 'plain'],
  ['license/date-of-birth', 'driversLicense', 'dateOfBirth', 'plain'],
  ['license/number', 'driversLicense', 'licenseNumber', 'secret'],
  ['license/issuing-country', 'driversLicense', 'issuingCountry', 'plain'],
  ['license/issuing-state', 'driversLicense', 'issuingState', 'plain'],
  ['license/issue-date', 'driversLicense', 'issueDate', 'plain'],
  ['license/expiration-date', 'driversLicense', 'expirationDate', 'plain'],
  ['license/issuing-authority', 'driversLicense', 'issuingAuthority', 'plain'],
  ['license/class', 'driversLicense', 'licenseClass', 'plain'],
  ['passport/surname', 'passport', 'surname', 'plain'],
  ['passport/given-name', 'passport', 'givenName', 'plain'],
  ['passport/date-of-birth', 'passport', 'dateOfBirth', 'plain'],
  ['passport/sex', 'passport', 'sex', 'plain'],
  ['passport/birth-place', 'passport', 'birthPlace', 'plain'],
  ['passport/nationality', 'passport', 'nationality', 'plain'],
  ['passport/issuing-country', 'passport', 'issuingCountry', 'plain'],
  ['passport/number', 'passport', 'passportNumber', 'secret'],
  ['passport/type', 'passport', 'passportType', 'plain'],
  ['passport/national-id', 'passport', 'nationalIdentificationNumber', 'secret'],
  ['passport/issuing-authority', 'passport', 'issuingAuthority', 'plain'],
  ['passport/issue-date', 'passport', 'issueDate', 'plain'],
  ['passport/expiration-date', 'passport', 'expirationDate', 'plain'],
];

/** One item of the group's type whose type object holds `props`. */
function itemWith(object: string, props: Record<string, string | null>, spec: Partial<ItemSpec> = {}): Record<string, unknown> {
  const s: ItemSpec = { id: ID, name: 'Invented item', ...spec };
  switch (object) {
    case 'login':
      return { ...loginItem(s), login: { uris: [], ...props, passwordRevisionDate: null } };
    case 'card':
      return cardItem({ ...s, card: props });
    case 'identity':
      return identityItem({ ...s, identity: props });
    case 'sshKey':
      return { ...sshKeyItem({ ...s, sshKey: {} }), sshKey: { privateKey: '', publicKey: '', keyFingerprint: '', ...props } };
    case 'bankAccount':
      return bankAccountItem({ ...s, bankAccount: props });
    case 'driversLicense':
      return driversLicenseItem({ ...s, driversLicense: props });
    case 'passport':
      return passportItem({ ...s, passport: props });
    default:
      throw new Error(`no builder for ${object}`);
  }
}

function parse(raw: Record<string, unknown>): Item {
  return parseItem(raw);
}

function expectBackend(fn: () => unknown, code: string, message?: string | RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BackendError, `expected a BackendError, got ${String(caught)}`);
  assert.equal(caught.code, code);
  if (typeof message === 'string') assert.equal(caught.message, message);
  else if (message !== undefined) assert.match(caught.message, message);
}

describe('the field table', () => {
  test('covers exactly the expected paths, in the same order', () => {
    assert.deepEqual(
      STANDARD_FIELDS.map(([group, key]) => `${group}/${key}`),
      EXPECTED.map(([path]) => path),
    );
  });

  for (const [path, object, property, cls] of EXPECTED) {
    test(`${path} reads ${object}.${property} and is ${cls}`, () => {
      const value = `invented-${property}-value`;
      const fields = standardFieldsOf(parse(itemWith(object, { [property]: value })));
      assert.deepEqual(
        fields.map((f) => ({ path: f.path, cls: f.cls, value: f.value })),
        [{ path, cls, value: { state: 'value', value } }],
      );
    });
  }

  test('STANDARD_KEYS holds the keys of each group, from the table', () => {
    const groups: Group[] = ['login', 'card', 'identity', 'ssh', 'bank', 'license', 'passport'];
    assert.deepEqual(Object.keys(STANDARD_KEYS).sort(), [...groups].sort());
    for (const group of groups) {
      assert.deepEqual(
        STANDARD_KEYS[group],
        EXPECTED.filter(([path]) => path.startsWith(`${group}/`)).map(([path]) => path.slice(group.length + 1)),
      );
    }
  });

  test('itemTypeName names types 1-8 and says unknown for others', () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map(itemTypeName),
      ['Login', 'Secure note', 'Card', 'Identity', 'SSH key', 'Bank account', "Driver's license", 'Passport'],
    );
    assert.equal(itemTypeName(9), 'Unknown');
    assert.equal(itemTypeName(0), 'Unknown');
  });
});

describe('parseItem', () => {
  test('a personal item without an organizationId key, or with null, has organizationId null', () => {
    const raw = loginItem({ id: ID, name: 'Mine', password: 'invented-password' });
    assert.equal(Object.hasOwn(raw, 'organizationId'), false);
    assert.equal(parse(raw).organizationId, null);
    assert.equal(parse({ ...raw, organizationId: null }).organizationId, null);
    assert.equal(parse({ ...raw, organizationId: undefined }).organizationId, null);
    assert.equal(parse(loginItem({ id: ID, name: 'Shared', organizationId: ORG })).organizationId, ORG);
  });

  test('reads the item properties; optional strings may be absent', () => {
    const raw = cardItem({ id: ID, name: 'Card', folderId: 'f-1', collectionIds: ['c-1', 'c-2'], notes: 'invented note', reprompt: 1, revisionDate: '2026-12-02T10:00:00.000Z', card: {} });
    const item = parse(raw);
    assert.deepEqual(
      { id: item.id, folderId: item.folderId, collectionIds: item.collectionIds, type: item.type, name: item.name, reprompt: item.reprompt, revisionDate: item.revisionDate },
      { id: ID, folderId: 'f-1', collectionIds: ['c-1', 'c-2'], type: 3, name: 'Card', reprompt: 1, revisionDate: '2026-12-02T10:00:00.000Z' },
    );
    const bare = parse(secureNoteItem({ id: ID, name: 'Note' }));
    assert.equal(bare.folderId, null);
    assert.deepEqual(bare.collectionIds, []);
    assert.deepEqual(notesOf(bare), { state: 'none' });
    const minimal: Record<string, unknown> = { id: ID, type: 2, name: 'Note', revisionDate: '2026-12-01T10:00:00.000Z' };
    const m = parse(minimal);
    assert.equal(m.organizationId, null);
    assert.equal(m.reprompt, 0);
    assert.deepEqual(customFieldsOf(m), []);
  });

  test('there is no viewPassword property and the parser does not look for one', () => {
    const raw = loginItem({ id: ID, name: 'Mine', password: 'invented-password' });
    assert.equal(Object.hasOwn(raw, 'viewPassword'), false);
    const withFlag = { ...raw, viewPassword: false };
    assert.deepEqual(
      standardFieldsOf(parse(withFlag)).map((f) => f.value),
      [{ state: 'value', value: 'invented-password' }],
    );
  });

  test('the sealed form is refused with internal and a fixed reason', () => {
    for (const type of [1, 2, 3, 8]) {
      expectBackend(() => parse(sealedItem({ id: ID, type })), 'internal', 'bw returned this item in a form the bridge does not read');
    }
  });

  test('deletedDate: null or absent is not in the trash; a date is kept', () => {
    const raw = loginItem({ id: ID, name: 'Mine', password: 'invented-password' });
    assert.equal(raw['deletedDate'], null);
    assert.equal(parse(raw).deletedDate, null);
    const absent = { ...raw };
    delete absent['deletedDate'];
    assert.equal(parse(absent).deletedDate, null);
    const trashed = loginItem({ id: ID, name: 'Mine', password: 'invented-password', deletedDate: '2026-12-02T10:00:00.000Z' });
    assert.equal(parse(trashed).deletedDate, '2026-12-02T10:00:00.000Z');
  });

  test('wrong shapes are internal "bw returned an item in an unexpected shape"', () => {
    const good = loginItem({ id: ID, name: 'Mine', password: 'invented-password', fields: [{ name: 'a', value: 'b', type: 0 }] });
    const login = good['login'] as Record<string, unknown>;
    const fields = good['fields'] as Record<string, unknown>[];
    const bad: unknown[] = [
      null,
      'an item',
      [good],
      { ...good, id: 7 },
      { ...good, id: '' },
      { ...good, type: '1' },
      { ...good, name: undefined },
      { ...good, revisionDate: null },
      { ...good, organizationId: 5 },
      { ...good, folderId: 5 },
      { ...good, collectionIds: 'c-1' },
      { ...good, collectionIds: [5] },
      { ...good, notes: 5 },
      { ...good, reprompt: '0' },
      { ...good, deletedDate: 5 },
      { ...good, deletedDate: {} },
      { ...good, fields: {} },
      { ...good, fields: [null] },
      { ...good, fields: [{ ...fields[0], type: 9 }] },
      { ...good, fields: [{ ...fields[0], value: 5 }] },
      { ...good, fields: [{ ...fields[0], name: 5 }] },
      { ...good, fields: [{ ...fields[0], linkedId: '100' }] },
      { ...good, login: 'login' },
      { ...good, login: { ...login, password: 5 } },
      { ...good, login: { ...login, uris: {} } },
      { ...good, login: { ...login, uris: [{ uri: 5 }] } },
      { ...cardItem({ id: ID, name: 'Card', card: {} }), card: { number: 4242 } },
    ];
    for (const raw of bad) expectBackend(() => parseItem(raw), 'internal', 'bw returned an item in an unexpected shape');
  });
});

describe('values', () => {
  test('an absent property or an empty string has no value', () => {
    const item = parse(itemWith('card', { cardholderName: '', number: 'invented-4242' }));
    assert.deepEqual(
      standardFieldsOf(item).map((f) => f.path),
      ['card/number'],
    );
    const login = parse(loginItem({ id: ID, name: 'L', username: '', password: '' }));
    assert.deepEqual(standardFieldsOf(login), []);
    assert.deepEqual(totpOf(login), { state: 'none' });
    assert.deepEqual(totpOf(parse(loginItem({ id: ID, name: 'L', totp: '' }))), { state: 'none' });
  });

  test('null on login.password, login.totp or a hidden custom field value means hidden', () => {
    const item = parse(
      loginItem({
        id: ID,
        name: 'Hidden',
        organizationId: ORG,
        username: 'invented-user',
        password: 'never-seen',
        totp: 'never-seen',
        hidePasswords: true,
        fields: [
          { name: 'token', value: 'never-seen', type: 1 },
          { name: 'label', value: 'shown', type: 0 },
        ],
      }),
    );
    assert.deepEqual(
      standardFieldsOf(item).map((f) => [f.path, f.value]),
      [
        ['login/username', { state: 'value', value: 'invented-user' }],
        ['login/password', { state: 'hidden' }],
      ],
    );
    assert.deepEqual(totpOf(item), { state: 'hidden' });
    assert.deepEqual(
      customFieldsOf(item).map((f) => [f.index, f.value]),
      [
        [1, { state: 'hidden' }],
        [2, { state: 'value', value: 'shown' }],
      ],
    );
  });

  test('null anywhere else means no value', () => {
    const card = parse(itemWith('card', { number: null, code: null }));
    assert.deepEqual(standardFieldsOf(card), []);
    const login = parse({ ...loginItem({ id: ID, name: 'L', fields: [{ name: 'text', value: null, type: 0 }, { name: 'flag', value: null, type: 2 }] }), notes: null, login: { uris: [{ uri: null }], username: null } });
    assert.deepEqual(standardFieldsOf(login), []);
    assert.deepEqual(notesOf(login), { state: 'none' });
    assert.deepEqual(urisOf(login), [{ state: 'none' }]);
    assert.deepEqual(
      customFieldsOf(login).map((f) => f.value),
      [{ state: 'none' }, { state: 'none' }],
    );
  });

  test('notes, TOTP and URIs', () => {
    const item = parse(loginItem({ id: ID, name: 'L', notes: 'invented notes', totp: 'invented-totp-key', uris: ['https://one.example.test', ''] }));
    assert.deepEqual(notesOf(item), { state: 'value', value: 'invented notes' });
    assert.deepEqual(totpOf(item), { state: 'value', value: 'invented-totp-key' });
    assert.deepEqual(urisOf(item), [{ state: 'value', value: 'https://one.example.test' }, { state: 'none' }]);
    assert.deepEqual(totpOf(parse(cardItem({ id: ID, name: 'C', card: {} }))), { state: 'none' });
    assert.deepEqual(urisOf(parse(cardItem({ id: ID, name: 'C', card: {} }))), []);
  });

  test("standardFieldsOf lists only the rows of the item's group that have a value or are hidden", () => {
    // A card item that also carries a stray login object: only card rows count.
    const raw = { ...cardItem({ id: ID, name: 'C', card: { brand: 'invented-brand' } }), login: { username: 'stray', password: 'stray' } };
    assert.deepEqual(
      standardFieldsOf(parse(raw)).map((f) => f.path),
      ['card/brand'],
    );
    assert.deepEqual(standardFieldsOf(parse(secureNoteItem({ id: ID, name: 'N', notes: 'invented' }))), []);
    const ssh = parse(sshKeyItem({ id: ID, name: 'K', sshKey: { privateKey: 'invented-private', publicKey: 'invented-public' } }));
    assert.deepEqual(
      standardFieldsOf(ssh).map((f) => [f.path, f.cls]),
      [
        ['ssh/private-key', 'secret'],
        ['ssh/public-key', 'plain'],
      ],
    );
  });
});

describe('custom fields', () => {
  test('classes by type: hidden secret, text and boolean plain', () => {
    const item = parse(
      loginItem({
        id: ID,
        name: 'L',
        fields: [
          { name: 'text', value: 'invented-text', type: 0 },
          { name: 'hidden', value: 'invented-hidden', type: 1 },
          { name: 'flag', value: 'true', type: 2 },
        ],
      }),
    );
    assert.deepEqual(customFieldsOf(item), [
      { index: 1, name: 'text', type: 0, cls: 'plain', value: { state: 'value', value: 'invented-text' } },
      { index: 2, name: 'hidden', type: 1, cls: 'secret', value: { state: 'value', value: 'invented-hidden' } },
      { index: 3, name: 'flag', type: 2, cls: 'plain', value: { state: 'value', value: 'true' } },
    ]);
  });

  test('a field without a name has the empty name', () => {
    const raw = loginItem({ id: ID, name: 'L', fields: [{ name: 'x', value: 'v', type: 0 }] });
    (raw['fields'] as Record<string, unknown>[])[0]!['name'] = null;
    assert.equal(customFieldsOf(parse(raw))[0]!.name, '');
  });

  const LINKS: readonly [linkedId: number, object: string, property: string, cls: FieldClass][] = [
    [100, 'login', 'username', 'plain'],
    [101, 'login', 'password', 'secret'],
    [300, 'card', 'cardholderName', 'plain'],
    [301, 'card', 'expMonth', 'plain'],
    [302, 'card', 'expYear', 'plain'],
    [303, 'card', 'code', 'secret'],
    [304, 'card', 'brand', 'plain'],
    [305, 'card', 'number', 'secret'],
    [400, 'identity', 'title', 'plain'],
    [401, 'identity', 'middleName', 'plain'],
    [402, 'identity', 'address1', 'plain'],
    [403, 'identity', 'address2', 'plain'],
    [404, 'identity', 'address3', 'plain'],
    [405, 'identity', 'city', 'plain'],
    [406, 'identity', 'state', 'plain'],
    [407, 'identity', 'postalCode', 'plain'],
    [408, 'identity', 'country', 'plain'],
    [409, 'identity', 'company', 'plain'],
    [410, 'identity', 'email', 'plain'],
    [411, 'identity', 'phone', 'plain'],
    [412, 'identity', 'ssn', 'secret'],
    [413, 'identity', 'username', 'plain'],
    [414, 'identity', 'passportNumber', 'secret'],
    [415, 'identity', 'licenseNumber', 'secret'],
    [416, 'identity', 'firstName', 'plain'],
    [417, 'identity', 'lastName', 'plain'],
  ];

  for (const [linkedId, object, property, cls] of LINKS) {
    test(`a linked field ${linkedId} reads ${object}.${property} and is ${cls}`, () => {
      const value = `invented-${property}`;
      const item = parse(itemWith(object, { [property]: value }, { fields: [{ name: 'link', type: 3, linkedId }] }));
      assert.deepEqual(customFieldsOf(item), [{ index: 1, name: 'link', type: 3, cls, value: { state: 'value', value } }]);
    });
  }

  test('a linked field to a hidden password is hidden', () => {
    const item = parse(loginItem({ id: ID, name: 'L', organizationId: ORG, password: 'never-seen', hidePasswords: true, fields: [{ name: 'pw', type: 3, linkedId: 101 }] }));
    assert.deepEqual(customFieldsOf(item), [{ index: 1, name: 'pw', type: 3, cls: 'secret', value: { state: 'hidden' } }]);
  });

  test('a linked field to an empty target has no value', () => {
    const item = parse(itemWith('card', {}, { fields: [{ name: 'n', type: 3, linkedId: 305 }] }));
    assert.deepEqual(customFieldsOf(item)[0]!.value, { state: 'none' });
  });

  test('418 joins title, first, middle and last name with single spaces and is plain', () => {
    const fullName = (identity: Record<string, string | null>) => parse(itemWith('identity', identity, { fields: [{ name: 'full', type: 3, linkedId: 418 }] }));
    const full = fullName({ title: 'Dr', firstName: 'Ada', middleName: 'Q', lastName: 'Example' });
    assert.deepEqual(customFieldsOf(full), [{ index: 1, name: 'full', type: 3, cls: 'plain', value: { state: 'value', value: 'Dr Ada Q Example' } }]);
    const noTitle = fullName({ firstName: 'Ada', middleName: 'Q', lastName: 'Example' });
    assert.deepEqual(customFieldsOf(noTitle)[0]!.value, { state: 'value', value: 'Ada Q Example' });
    const partial = fullName({ firstName: 'Ada', middleName: '', lastName: 'Example' });
    assert.deepEqual(customFieldsOf(partial)[0]!.value, { state: 'value', value: 'Ada Example' });
    const blankMiddle = fullName({ firstName: 'Ada', middleName: '  \t ', lastName: 'Example' });
    assert.deepEqual(customFieldsOf(blankMiddle)[0]!.value, { state: 'value', value: 'Ada Example' });
    const titleOnly = fullName({ title: 'Dr' });
    assert.deepEqual(customFieldsOf(titleOnly)[0]!.value, { state: 'value', value: 'Dr' });
    const none = fullName({});
    assert.deepEqual(customFieldsOf(none)[0]!.value, { state: 'none' });
    const blank = fullName({ title: ' ', firstName: '', middleName: null, lastName: '\t' });
    assert.deepEqual(customFieldsOf(blank)[0]!.value, { state: 'none' });
  });

  test('a linked field with an unknown id is not listed, keeps its position, and is not_found by #n', () => {
    const item = parse(
      loginItem({
        id: ID,
        name: 'L',
        username: 'invented-user',
        fields: [
          { name: 'first', value: 'one', type: 0 },
          { name: 'odd link', type: 3, linkedId: 102 },
          { name: 'third', value: 'three', type: 0 },
        ],
      }),
    );
    assert.deepEqual(
      customFieldsOf(item).map((f) => [f.index, f.name]),
      [
        [1, 'first'],
        [3, 'third'],
      ],
    );
    assert.equal(customFieldAt(item, 1).name, 'first');
    assert.equal(customFieldAt(item, 3).name, 'third');
    expectBackend(() => customFieldAt(item, 2), 'not_found', /this field links to a field the bridge does not read/);
    expectBackend(() => customFieldAt(item, 4), 'not_found');
    const noLink = parse(loginItem({ id: ID, name: 'L', fields: [{ name: 'nothing', type: 3 }] }));
    assert.deepEqual(customFieldsOf(noLink), []);
  });
});

describe('kindOf', () => {
  test('a secret of MIN_MASK_LENGTH or more is masked, a shorter one short, plain neither', () => {
    assert.equal(MIN_MASK_LENGTH, 8);
    assert.deepEqual(kindOf('secret', 'abcdefgh'), { masked: true, short: false });
    assert.deepEqual(kindOf('secret', 'abc'), { masked: false, short: true });
    assert.deepEqual(kindOf('plain', 'anything long'), { masked: false, short: false });
    assert.deepEqual(kindOf('plain', 'abc'), { masked: false, short: false });
  });
});

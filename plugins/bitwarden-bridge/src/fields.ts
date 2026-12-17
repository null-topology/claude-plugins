/**
 * The Bitwarden item model: the item JSON `bw get item` and `bw list items` print, the field
 * path of each value, its class, and whether the account may see it.
 *
 * The property names follow the export classes of the Bitwarden CLI, which CipherResponse
 * serialises. A value is in one of three states: present; hidden (bw prints null for the login
 * password, the TOTP key and hidden custom fields when the organization hides passwords from
 * this account); or none (absent, empty, or null anywhere else). Nothing here keeps a value
 * beyond the item it was parsed from.
 */

import { BackendError } from './broker/backend.ts';

export type FieldClass = 'secret' | 'plain';
export type Group = 'login' | 'card' | 'identity' | 'ssh' | 'bank' | 'license' | 'passport';

export const ITEM_TYPES: Readonly<Record<number, { name: string; group?: Group }>> = {
  1: { name: 'Login', group: 'login' },
  2: { name: 'Secure note' },
  3: { name: 'Card', group: 'card' },
  4: { name: 'Identity', group: 'identity' },
  5: { name: 'SSH key', group: 'ssh' },
  6: { name: 'Bank account', group: 'bank' },
  7: { name: "Driver's license", group: 'license' },
  8: { name: 'Passport', group: 'passport' },
};

/** The JSON object of each item type that holds its content. */
const TYPE_OBJECTS: Readonly<Record<number, string>> = {
  1: 'login',
  2: 'secureNote',
  3: 'card',
  4: 'identity',
  5: 'sshKey',
  6: 'bankAccount',
  7: 'driversLicense',
  8: 'passport',
};

/** [group, path key, JSON object, JSON property, class, linked id or undefined] */
export const STANDARD_FIELDS = [
  ['login', 'username', 'login', 'username', 'plain', 100],
  ['login', 'password', 'login', 'password', 'secret', 101],
  ['card', 'holder', 'card', 'cardholderName', 'plain', 300],
  ['card', 'exp-month', 'card', 'expMonth', 'plain', 301],
  ['card', 'exp-year', 'card', 'expYear', 'plain', 302],
  ['card', 'code', 'card', 'code', 'secret', 303],
  ['card', 'brand', 'card', 'brand', 'plain', 304],
  ['card', 'number', 'card', 'number', 'secret', 305],
  ['identity', 'title', 'identity', 'title', 'plain', 400],
  ['identity', 'middle-name', 'identity', 'middleName', 'plain', 401],
  ['identity', 'address1', 'identity', 'address1', 'plain', 402],
  ['identity', 'address2', 'identity', 'address2', 'plain', 403],
  ['identity', 'address3', 'identity', 'address3', 'plain', 404],
  ['identity', 'city', 'identity', 'city', 'plain', 405],
  ['identity', 'state', 'identity', 'state', 'plain', 406],
  ['identity', 'postal-code', 'identity', 'postalCode', 'plain', 407],
  ['identity', 'country', 'identity', 'country', 'plain', 408],
  ['identity', 'company', 'identity', 'company', 'plain', 409],
  ['identity', 'email', 'identity', 'email', 'plain', 410],
  ['identity', 'phone', 'identity', 'phone', 'plain', 411],
  ['identity', 'ssn', 'identity', 'ssn', 'secret', 412],
  ['identity', 'username', 'identity', 'username', 'plain', 413],
  ['identity', 'passport-number', 'identity', 'passportNumber', 'secret', 414],
  ['identity', 'license-number', 'identity', 'licenseNumber', 'secret', 415],
  ['identity', 'first-name', 'identity', 'firstName', 'plain', 416],
  ['identity', 'last-name', 'identity', 'lastName', 'plain', 417],
  ['ssh', 'private-key', 'sshKey', 'privateKey', 'secret', undefined],
  ['ssh', 'public-key', 'sshKey', 'publicKey', 'plain', undefined],
  ['ssh', 'fingerprint', 'sshKey', 'keyFingerprint', 'plain', undefined],
  ['bank', 'bank-name', 'bankAccount', 'bankName', 'plain', undefined],
  ['bank', 'name-on-account', 'bankAccount', 'nameOnAccount', 'plain', undefined],
  ['bank', 'account-type', 'bankAccount', 'accountType', 'plain', undefined],
  ['bank', 'account-number', 'bankAccount', 'accountNumber', 'secret', undefined],
  ['bank', 'routing-number', 'bankAccount', 'routingNumber', 'plain', undefined],
  ['bank', 'branch-number', 'bankAccount', 'branchNumber', 'plain', undefined],
  ['bank', 'pin', 'bankAccount', 'pin', 'secret', undefined],
  ['bank', 'swift-code', 'bankAccount', 'swiftCode', 'plain', undefined],
  ['bank', 'iban', 'bankAccount', 'iban', 'secret', undefined],
  ['bank', 'contact-phone', 'bankAccount', 'bankContactPhone', 'plain', undefined],
  ['license', 'first-name', 'driversLicense', 'firstName', 'plain', undefined],
  ['license', 'middle-name', 'driversLicense', 'middleName', 'plain', undefined],
  ['license', 'last-name', 'driversLicense', 'lastName', 'plain', undefined],
  ['license', 'date-of-birth', 'driversLicense', 'dateOfBirth', 'plain', undefined],
  ['license', 'number', 'driversLicense', 'licenseNumber', 'secret', undefined],
  ['license', 'issuing-country', 'driversLicense', 'issuingCountry', 'plain', undefined],
  ['license', 'issuing-state', 'driversLicense', 'issuingState', 'plain', undefined],
  ['license', 'issue-date', 'driversLicense', 'issueDate', 'plain', undefined],
  ['license', 'expiration-date', 'driversLicense', 'expirationDate', 'plain', undefined],
  ['license', 'issuing-authority', 'driversLicense', 'issuingAuthority', 'plain', undefined],
  ['license', 'class', 'driversLicense', 'licenseClass', 'plain', undefined],
  ['passport', 'surname', 'passport', 'surname', 'plain', undefined],
  ['passport', 'given-name', 'passport', 'givenName', 'plain', undefined],
  ['passport', 'date-of-birth', 'passport', 'dateOfBirth', 'plain', undefined],
  ['passport', 'sex', 'passport', 'sex', 'plain', undefined],
  ['passport', 'birth-place', 'passport', 'birthPlace', 'plain', undefined],
  ['passport', 'nationality', 'passport', 'nationality', 'plain', undefined],
  ['passport', 'issuing-country', 'passport', 'issuingCountry', 'plain', undefined],
  ['passport', 'number', 'passport', 'passportNumber', 'secret', undefined],
  ['passport', 'type', 'passport', 'passportType', 'plain', undefined],
  ['passport', 'national-id', 'passport', 'nationalIdentificationNumber', 'secret', undefined],
  ['passport', 'issuing-authority', 'passport', 'issuingAuthority', 'plain', undefined],
  ['passport', 'issue-date', 'passport', 'issueDate', 'plain', undefined],
  ['passport', 'expiration-date', 'passport', 'expirationDate', 'plain', undefined],
] as const;

export type StandardRow = (typeof STANDARD_FIELDS)[number];

/** The path keys of each group, in table order. */
export const STANDARD_KEYS: Readonly<Record<Group, readonly string[]>> = (() => {
  const keys: Record<Group, string[]> = { login: [], card: [], identity: [], ssh: [], bank: [], license: [], passport: [] };
  for (const [group, key] of STANDARD_FIELDS) keys[group].push(key);
  return keys;
})();

/** Linked custom fields (type 3): the row each linked id reads. 418 (full name) is in `linkedValue`. */
export const LINKED_IDS: ReadonlyMap<number, StandardRow> = new Map(
  STANDARD_FIELDS.filter((row) => row[5] !== undefined).map((row) => [row[5] as number, row]),
);

const FULL_NAME = 418;

/** The custom field types bw prints: text, hidden, boolean, linked. */
export const CUSTOM_FIELD_TYPES = { 0: 'Text', 1: 'Hidden', 2: 'Boolean', 3: 'Linked' } as const;
export type CustomFieldType = keyof typeof CUSTOM_FIELD_TYPES;

export type FieldValue = { state: 'value'; value: string } | { state: 'hidden' } | { state: 'none' };

/** A string property as bw printed it: absent (undefined), null, or a string. */
type Raw = string | null | undefined;

export interface RawField {
  readonly name: string;
  readonly value: Raw;
  readonly type: CustomFieldType;
  readonly linkedId: number | undefined;
}

/** The parsed item; type objects keep only the properties of the field table. */
export interface Item {
  readonly id: string;
  readonly organizationId: string | null;
  readonly folderId: string | null;
  readonly collectionIds: string[];
  readonly type: number;
  readonly name: string;
  readonly notes: Raw;
  readonly reprompt: number;
  readonly revisionDate: string;
  /** Set when the item is in the trash: `bw get item <id>` still returns it, `bw list items` does not. */
  readonly deletedDate: string | null;
  readonly login?: Readonly<Record<string, Raw>>;
  readonly card?: Readonly<Record<string, Raw>>;
  readonly identity?: Readonly<Record<string, Raw>>;
  readonly sshKey?: Readonly<Record<string, Raw>>;
  readonly bankAccount?: Readonly<Record<string, Raw>>;
  readonly driversLicense?: Readonly<Record<string, Raw>>;
  readonly passport?: Readonly<Record<string, Raw>>;
  /** `login.totp`, kept apart from the table rows. */
  readonly totp: Raw;
  /** `login.uris[].uri`, in order. */
  readonly uris: readonly Raw[];
  readonly fields: readonly RawField[];
}

type ObjectName = 'login' | 'card' | 'identity' | 'sshKey' | 'bankAccount' | 'driversLicense' | 'passport';

const OBJECT_PROPERTIES: ReadonlyMap<ObjectName, readonly string[]> = (() => {
  const m = new Map<ObjectName, string[]>();
  for (const row of STANDARD_FIELDS) {
    const list = m.get(row[2]) ?? [];
    list.push(row[3]);
    m.set(row[2], list);
  }
  return m;
})();

const SHAPE = 'bw returned an item in an unexpected shape';
const SEALED = 'bw returned this item in a form the bridge does not read';

function shape(): BackendError {
  return new BackendError('internal', SHAPE);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function raw(value: unknown): Raw {
  if (value === undefined || value === null || typeof value === 'string') return value;
  throw shape();
}

function optionalId(value: unknown): string | null {
  const v = raw(value);
  return v === undefined || v === null ? null : v;
}

function typeObject(value: unknown, properties: readonly string[], extra: readonly string[] = []): Record<string, Raw> | undefined {
  if (value === undefined || value === null) return undefined;
  const o = record(value);
  if (o === undefined) throw shape();
  const out: Record<string, Raw> = {};
  for (const p of [...properties, ...extra]) {
    const v = raw(o[p]);
    if (v !== undefined) out[p] = v;
  }
  return out;
}

function customField(value: unknown): RawField {
  const f = record(value);
  if (f === undefined) throw shape();
  const type = f['type'];
  if (type !== 0 && type !== 1 && type !== 2 && type !== 3) throw shape();
  const linkedId = f['linkedId'];
  if (linkedId !== undefined && linkedId !== null && (typeof linkedId !== 'number' || !Number.isInteger(linkedId))) throw shape();
  return { name: raw(f['name']) ?? '', value: raw(f['value']), type, linkedId: linkedId ?? undefined };
}

/** Reads one item of bw's JSON; anything of another shape is `internal`, never quoted. */
export function parseItem(input: unknown): Item {
  const o = record(input);
  if (o === undefined) throw shape();
  const type = o['type'];
  if (typeof type !== 'number' || !Number.isInteger(type)) throw shape();
  // The sealed form keeps all content in one encrypted `data` string and has no type object.
  const objectName = TYPE_OBJECTS[type];
  if (o['data'] !== undefined && (objectName === undefined || o[objectName] === undefined || o[objectName] === null)) {
    throw new BackendError('internal', SEALED);
  }
  const id = o['id'];
  const name = o['name'];
  const revisionDate = o['revisionDate'];
  if (typeof id !== 'string' || id === '' || typeof name !== 'string' || typeof revisionDate !== 'string') throw shape();
  const collections = o['collectionIds'] ?? [];
  if (!Array.isArray(collections) || !collections.every((c) => typeof c === 'string')) throw shape();
  const reprompt = o['reprompt'] ?? 0;
  if (typeof reprompt !== 'number') throw shape();
  const fields = o['fields'] ?? [];
  if (!Array.isArray(fields)) throw shape();

  const objects: Partial<Record<ObjectName, Record<string, Raw>>> = {};
  for (const [objName, properties] of OBJECT_PROPERTIES) {
    const parsed = typeObject(o[objName], properties, objName === 'login' ? ['totp'] : []);
    if (parsed !== undefined) objects[objName] = parsed;
  }
  let totp: Raw;
  let uris: Raw[] = [];
  const loginObject = objects.login;
  if (loginObject !== undefined) {
    totp = loginObject['totp'];
    delete loginObject['totp'];
    const list = (record(o['login']) ?? {})['uris'] ?? [];
    if (!Array.isArray(list)) throw shape();
    uris = list.map((u) => {
      const r = record(u);
      if (r === undefined) throw shape();
      return raw(r['uri']);
    });
  }
  return {
    id,
    organizationId: optionalId(o['organizationId']),
    folderId: optionalId(o['folderId']),
    collectionIds: [...(collections as string[])],
    type,
    name,
    notes: raw(o['notes']),
    reprompt,
    revisionDate,
    deletedDate: raw(o['deletedDate']) ?? null,
    ...objects,
    totp,
    uris,
    fields: fields.map(customField),
  };
}

export function itemTypeName(type: number): string {
  return ITEM_TYPES[type]?.name ?? 'Unknown';
}

export function groupOf(item: Pick<Item, 'type'>): Group | undefined {
  return ITEM_TYPES[item.type]?.group;
}

/** `hideable`: null means the organization hides the value (login password, TOTP, hidden fields). */
function valueOf(v: Raw, hideable: boolean): FieldValue {
  if (v === null) return hideable ? { state: 'hidden' } : { state: 'none' };
  if (v === undefined || v === '') return { state: 'none' };
  return { state: 'value', value: v };
}

function rowValue(item: Item, row: StandardRow): FieldValue {
  const hideable = row[2] === 'login' && row[3] === 'password';
  return valueOf(item[row[2]]?.[row[3]], hideable);
}

export interface StandardField {
  readonly row: StandardRow;
  readonly group: Group;
  readonly key: string;
  /** `<group>/<key>`. */
  readonly path: string;
  readonly cls: FieldClass;
  readonly value: FieldValue;
}

function standardField(item: Item, row: StandardRow): StandardField {
  return { row, group: row[0], key: row[1], path: `${row[0]}/${row[1]}`, cls: row[4], value: rowValue(item, row) };
}

/** The row `<group>/<key>` of the item, when the item is of that group; undefined otherwise. */
export function standardFieldOf(item: Item, group: Group, key: string): StandardField | undefined {
  if (groupOf(item) !== group) return undefined;
  const row = STANDARD_FIELDS.find((r) => r[0] === group && r[1] === key);
  return row === undefined ? undefined : standardField(item, row);
}

/** The rows of the item's group that have a value or are hidden. */
export function standardFieldsOf(item: Item): StandardField[] {
  const group = groupOf(item);
  if (group === undefined) return [];
  return STANDARD_FIELDS.filter((row) => row[0] === group)
    .map((row) => standardField(item, row))
    .filter((f) => f.value.state !== 'none');
}

/** The login's TOTP key (never delivered itself: `login/totp` asks bw for the current code). */
export function totpOf(item: Item): FieldValue {
  return groupOf(item) === 'login' ? valueOf(item.totp, true) : { state: 'none' };
}

/** `login/uri/<n>` reads entry n-1; plain. */
export function urisOf(item: Item): FieldValue[] {
  return groupOf(item) === 'login' ? item.uris.map((u) => valueOf(u, false)) : [];
}

export function notesOf(item: Item): FieldValue {
  return valueOf(item.notes, false);
}

export interface CustomField {
  /** From 1, the position in the item's full custom field list. */
  readonly index: number;
  readonly name: string;
  readonly type: CustomFieldType;
  readonly cls: FieldClass;
  readonly value: FieldValue;
}

/** A linked field's value and class, or undefined when its id is not one the bridge reads. */
function linkedValue(item: Item, linkedId: number | undefined): { cls: FieldClass; value: FieldValue } | undefined {
  if (linkedId === FULL_NAME) {
    // As bw builds the full name: a part that is missing or only whitespace is skipped.
    const parts = ['title', 'firstName', 'middleName', 'lastName']
      .map((p) => valueOf(item.identity?.[p], false))
      .flatMap((v) => (v.state === 'value' && v.value.trim() !== '' ? [v.value] : []));
    return { cls: 'plain', value: parts.length === 0 ? { state: 'none' } : { state: 'value', value: parts.join(' ') } };
  }
  const row = linkedId === undefined ? undefined : LINKED_IDS.get(linkedId);
  if (row === undefined) return undefined;
  return { cls: row[4], value: rowValue(item, row) };
}

/** A custom field by position; undefined for a linked field whose target the bridge does not read. */
function custom(item: Item, f: RawField, index: number): CustomField | undefined {
  if (f.type === 3) {
    const linked = linkedValue(item, f.linkedId);
    return linked === undefined ? undefined : { index, name: f.name, type: 3, ...linked };
  }
  return { index, name: f.name, type: f.type, cls: f.type === 1 ? 'secret' : 'plain', value: valueOf(f.value, f.type === 1) };
}

/** Every custom field the bridge reads, with its 1-based position in the full list. */
export function customFieldsOf(item: Item): CustomField[] {
  return item.fields.flatMap((f, i) => {
    const c = custom(item, f, i + 1);
    return c === undefined ? [] : [c];
  });
}

/** `fields/#<n>`: the n-th custom field, else `not_found`. */
export function customFieldAt(item: Item, index: number): CustomField {
  const f = item.fields[index - 1];
  if (f === undefined || index < 1) throw new BackendError('not_found', `This item has no custom field #${index}.`);
  const c = custom(item, f, index);
  if (c === undefined) throw new BackendError('not_found', `Custom field #${index}: this field links to a field the bridge does not read.`);
  return c;
}

/**
 * Whether a delivered value is masked. A secret shorter than MIN_MASK_LENGTH is not: masking
 * every occurrence of a short string would garble ordinary output and still leave the value
 * guessable. The window says so before the user approves it.
 */
export const MIN_MASK_LENGTH = 8;

export type Kind = { masked: boolean; short: boolean };

export function kindOf(cls: FieldClass, value: string): Kind {
  const secret = cls === 'secret';
  const masked = secret && value.length >= MIN_MASK_LENGTH;
  return { masked, short: secret && !masked };
}

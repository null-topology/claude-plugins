/**
 * The answers `bw` 2026.11.2 prints with `--response`, for the fake `bw` (fake-bw.mjs). Every
 * value is invented. Item builders follow CipherResponse: a personal item has no
 * `organizationId` key, a missing string property is absent rather than null, and when the
 * organization hides passwords `login.password`, `login.totp` and every hidden custom field's
 * value are null; there is no `viewPassword` property.
 */

export interface StatusTemplate {
  status: 'unauthenticated' | 'locked' | 'unlocked';
  serverUrl?: string | null;
  lastSync?: string | null;
  userEmail?: string;
  userId?: string;
}

export function statusEnvelope(t: StatusTemplate): object {
  return { success: true, data: { object: 'template', template: { serverUrl: null, lastSync: null, ...t } } };
}

export function listEnvelope(items: readonly unknown[]): object {
  return { success: true, data: { object: 'list', data: items } };
}

export function itemEnvelope(item: Record<string, unknown>): object {
  return { success: true, data: { ...item, object: 'item' } };
}

export function stringEnvelope(data: string): object {
  return { success: true, data: { object: 'string', data } };
}

/** `bw sync` and other commands that answer a message. */
export function messageEnvelope(title: string): object {
  return { success: true, data: { object: 'message', title, message: null } };
}

/** Printed on stdout, with exit code 1. */
export function failureEnvelope(message: string): object {
  return { success: false, message };
}

/** A custom field: type 0 text, 1 hidden, 2 boolean, 3 linked (then `linkedId` names the target). */
export interface FieldSpec {
  name: string;
  value?: string | null;
  type: 0 | 1 | 2 | 3;
  linkedId?: number;
}

/** What every item type shares. */
export interface ItemSpec {
  id: string;
  name: string;
  organizationId?: string;
  folderId?: string;
  collectionIds?: readonly string[];
  notes?: string;
  /** 1: master password re-prompt is on. */
  reprompt?: 0 | 1;
  fields?: readonly FieldSpec[];
  /** The organization hides passwords from this account. */
  hidePasswords?: boolean;
  revisionDate?: string;
  /** Set when the item is in the trash; null otherwise. */
  deletedDate?: string;
}

export interface LoginSpec extends ItemSpec {
  username?: string;
  password?: string;
  totp?: string;
  uris?: readonly string[];
}

/**
 * The item with CipherResponse's properties (their order is not promised), with the content of
 * its type (`login`, `card`, ...) given as JSON properties. A hidden custom field's value is null
 * when passwords are hidden.
 */
function item(type: number, s: ItemSpec, content: Record<string, unknown>): Record<string, unknown> {
  const hidden = s.hidePasswords === true;
  const out: Record<string, unknown> = { object: 'item', id: s.id };
  if (s.organizationId !== undefined) out['organizationId'] = s.organizationId;
  out['folderId'] = s.folderId ?? null;
  out['type'] = type;
  out['reprompt'] = s.reprompt ?? 0;
  out['name'] = s.name;
  if (s.notes !== undefined) out['notes'] = s.notes;
  out['favorite'] = false;
  Object.assign(out, content);
  if (s.fields !== undefined) {
    // FieldExport: a value the view does not hold (a linked field's) is left out.
    out['fields'] = s.fields.map((f) => {
      const value = hidden && f.type === 1 ? null : f.value;
      return { name: f.name, ...(value === undefined ? {} : { value }), type: f.type, linkedId: f.linkedId ?? null };
    });
  }
  out['creationDate'] = '2026-11-01T10:00:00.000Z';
  out['revisionDate'] = s.revisionDate ?? '2026-12-01T10:00:00.000Z';
  out['deletedDate'] = s.deletedDate ?? null;
  out['collectionIds'] = [...(s.collectionIds ?? [])];
  return out;
}

/** Only the given properties: an export class leaves a missing string out of the JSON. */
function present(props: Readonly<Record<string, string | null | undefined>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(props)) if (value !== undefined) out[name] = value;
  return out;
}

/** A login item as `bw get item` or one entry of `bw list items` holds it. */
export function loginItem(s: LoginSpec): Record<string, unknown> {
  const hidden = s.hidePasswords === true;
  const login: Record<string, unknown> = { uris: (s.uris ?? []).map((uri) => ({ match: null, uri })) };
  if (s.username !== undefined) login['username'] = s.username;
  if (hidden) {
    login['password'] = null;
    login['totp'] = null;
  } else {
    if (s.password !== undefined) login['password'] = s.password;
    if (s.totp !== undefined) login['totp'] = s.totp;
  }
  login['passwordRevisionDate'] = null;
  return item(1, s, { login });
}

/** A secure note: its text is the item's `notes`. */
export function secureNoteItem(s: ItemSpec): Record<string, unknown> {
  return item(2, s, { secureNote: { type: 0 } });
}

/** CardExport properties: cardholderName, brand, number, expMonth, expYear, code. */
export function cardItem(s: ItemSpec & { card: Readonly<Record<string, string | null>> }): Record<string, unknown> {
  return item(3, s, { card: present(s.card) });
}

/** IdentityExport properties: title, firstName, middleName, lastName, address1-3, city, state, ... */
export function identityItem(s: ItemSpec & { identity: Readonly<Record<string, string | null>> }): Record<string, unknown> {
  return item(4, s, { identity: present(s.identity) });
}

/** SshKeyExport: privateKey, publicKey, keyFingerprint, each "" when missing. */
export function sshKeyItem(s: ItemSpec & { sshKey: Readonly<Record<string, string>> }): Record<string, unknown> {
  return item(5, s, { sshKey: { privateKey: '', publicKey: '', keyFingerprint: '', ...s.sshKey } });
}

/** BankAccountExport properties: bankName, nameOnAccount, accountType, accountNumber, ... */
export function bankAccountItem(s: ItemSpec & { bankAccount: Readonly<Record<string, string | null>> }): Record<string, unknown> {
  return item(6, s, { bankAccount: present(s.bankAccount) });
}

/** DriversLicenseExport properties: firstName, middleName, lastName, dateOfBirth, licenseNumber, ... */
export function driversLicenseItem(s: ItemSpec & { driversLicense: Readonly<Record<string, string | null>> }): Record<string, unknown> {
  return item(7, s, { driversLicense: present(s.driversLicense) });
}

/** PassportExport properties: surname, givenName, dateOfBirth, sex, birthPlace, ... */
export function passportItem(s: ItemSpec & { passport: Readonly<Record<string, string | null>> }): Record<string, unknown> {
  return item(8, s, { passport: present(s.passport) });
}

/**
 * The sealed form (CipherExport.isBlob): the whole content is one encrypted `data` string, so
 * there is no name, no notes, no fields and no type object.
 */
export function sealedItem(s: { id: string; type: number; organizationId?: string }): Record<string, unknown> {
  const out: Record<string, unknown> = { object: 'item', id: s.id };
  if (s.organizationId !== undefined) out['organizationId'] = s.organizationId;
  Object.assign(out, {
    folderId: null,
    type: s.type,
    reprompt: 0,
    favorite: false,
    data: '{"format_version":1,"invented":"sealed content"}',
    creationDate: '2026-11-01T10:00:00.000Z',
    revisionDate: '2026-12-01T10:00:00.000Z',
    deletedDate: null,
    collectionIds: [],
  });
  return out;
}

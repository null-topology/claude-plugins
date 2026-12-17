/**
 * From a `bw://` reference to a vault, an item and a field, and back: the canonical
 * refs the tools hand out. A segment is an id when it has the UUID shape, else a name matched
 * case-insensitively; a name shared by several objects is `ambiguous`. Canonical refs use a
 * name only where it is unique and safe to write, and every ref emitted here is parsed again:
 * one that does not give back its own segments goes out in the all-id form instead.
 *
 * `describeItem` lists paths and classes and drops every value. `resolveField` reads the value
 * only so the service can classify it; `fetchField` reads it again at approve, by the item id
 * and the binding fixed at issue. The jobs run inside `Session.withVault`, which owns the key.
 */

import { fieldRef, formatPath, itemRef, MAX_REF_LENGTH, parseFieldRef, parseItemRef, parsePath, RefError, SCHEME, type FieldPath, type FieldRef, type ItemRef } from '../bw-ref.ts';
import {
  CUSTOM_FIELD_TYPES,
  customFieldAt,
  customFieldsOf,
  groupOf,
  itemTypeName,
  kindOf,
  notesOf,
  parseItem,
  standardFieldOf,
  standardFieldsOf,
  totpOf,
  urisOf,
  type CustomField,
  type FieldClass,
  type FieldValue,
  type Item,
} from '../fields.ts';
import { BackendError, type FieldEntry, type FieldTarget, type ItemDescription, type Resolved } from './backend.ts';
import type { NameIndex, Names, Session, VaultJob } from './session-key.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PERSONAL = '~';
/** How the personal vault is shown. */
export const PERSONAL_NAME = 'My vault';
/** Accepted for `~` unless an organization has the name (case-insensitive). */
const ALIASES: readonly string[] = ['my vault', 'personal', 'private'];
/** A miss is looked up once more after a sync when the last sync is older than this. */
export const MISS_SYNC_AGE_MS = 60_000;

/** C0 and C1 controls, U+2028 and U+2029: each can end or hide a line where a name is shown. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** What the lookup needs of the session. */
export type LookupSession = Pick<Session, 'syncIfOlder' | 'names' | 'nameIndex' | 'account'>;

export interface Vault {
  organizationId: string | null;
  name: string;
}

function quote(text: string): string {
  return JSON.stringify(text);
}

/** A name that may stand in a ref segment: non-empty, no `/`, no control character or line separator, not a UUID, and short enough. */
export function nameable(text: string): boolean {
  return text !== '' && !text.includes('/') && !CONTROL.test(text) && !UUID.test(text) && SCHEME.length + text.length + 2 <= MAX_REF_LENGTH;
}

export function resolveVault(segment: string, names: Names): Vault {
  if (segment === PERSONAL) return { organizationId: null, name: PERSONAL_NAME };
  if (UUID.test(segment)) {
    const name = names.organizations.get(segment);
    if (name === undefined) throw new BackendError('not_found', `No organization with id ${segment} in this account.`);
    return { organizationId: segment, name };
  }
  const lower = segment.toLowerCase();
  const matches = [...names.organizations].filter(([, name]) => name.toLowerCase() === lower);
  if (matches.length > 1) {
    throw new BackendError('ambiguous', `Vault ${quote(segment)} matches ${matches.length} organizations (ids ${matches.map(([id]) => id).join(', ')}); use an organization id.`);
  }
  const [match] = matches;
  if (match !== undefined) return { organizationId: match[0], name: match[1] };
  if (ALIASES.includes(lower)) return { organizationId: null, name: PERSONAL_NAME };
  throw new BackendError('not_found', `No vault ${quote(segment)} in this account; ~ is the personal vault, and an organization is named by its name or id.`);
}

/** The vault segment of a canonical ref: `~`, a unique safe organization name, or its id. */
export function canonicalVault(organizationId: string | null, names: Names): string {
  if (organizationId === null) return PERSONAL;
  const name = names.organizations.get(organizationId);
  if (name === undefined || !nameable(name)) return organizationId;
  const lower = name.toLowerCase();
  if (lower === PERSONAL || ALIASES.includes(lower)) return organizationId;
  for (const [id, other] of names.organizations) if (id !== organizationId && other.toLowerCase() === lower) return organizationId;
  return name;
}

/** The item segment of a canonical ref: the name when the vault's index holds exactly this id under it; else the id. */
export function canonicalItem(item: Pick<Item, 'id' | 'name'>, index: NameIndex): string {
  if (!nameable(item.name)) return item.id;
  const ids = index.get(item.name.toLowerCase());
  return ids !== undefined && ids.length === 1 && ids[0] === item.id ? item.name : item.id;
}

function vaultName(organizationId: string | null, names: Names): string {
  return organizationId === null ? PERSONAL_NAME : (names.organizations.get(organizationId) ?? organizationId);
}

export function vaultOf(organizationId: string | null, names: Names): { id: string | null; name: string } {
  return { id: organizationId, name: vaultName(organizationId, names) };
}

/**
 * The window's vault row (`FieldTarget.vault`): `My vault` for the personal vault, else the
 * organization's name (its id when the name is unknown) and ` (organization)`, so that no
 * organization looks like the personal vault.
 */
export function vaultLabel(organizationId: string | null, names: Names): string {
  return organizationId === null ? PERSONAL_NAME : `${vaultName(organizationId, names)} (organization)`;
}

/** The folder's name (its id when the name is unknown), or undefined for no folder. */
export function folderOf(item: Pick<Item, 'folderId'>, names: Names): string | undefined {
  return item.folderId === null ? undefined : (names.folders.get(item.folderId) ?? item.folderId);
}

export function collectionsOf(item: Pick<Item, 'collectionIds'>, names: Names): string[] {
  return item.collectionIds.map((id) => names.collections.get(id)?.name ?? id);
}

export async function resolveItem(job: VaultJob, session: LookupSession, vault: Vault, segment: string): Promise<Item> {
  const where = vault.organizationId === null ? 'the personal vault' : `organization ${quote(vault.name)}`;
  let id: string;
  if (UUID.test(segment)) {
    id = segment;
  } else {
    const ids = (await session.nameIndex(job, vault.organizationId)).get(segment.toLowerCase()) ?? [];
    if (ids.length > 1) throw new BackendError('ambiguous', `Item ${quote(segment)} matches ${ids.length} items in ${where} (ids ${ids.join(', ')}); use an item id.`);
    const [only] = ids;
    if (only === undefined) throw new BackendError('not_found', `No item ${quote(segment)} in ${where}.`);
    id = only;
  }
  let item: Item;
  try {
    item = parseItem(await job.bw.getItem(job.ctx, id));
  } catch (err) {
    if (err instanceof BackendError && err.code === 'not_found') throw new BackendError('not_found', `No item ${quote(segment)} in ${where}.`);
    throw err;
  }
  if (item.organizationId !== vault.organizationId) throw new BackendError('not_found', `No item ${quote(segment)} in ${where}.`);
  if (item.deletedDate !== null) throw new BackendError('not_found', `Item ${item.id} is in the trash.`);
  return item;
}

/**
 * Runs `fn`; on `not_found`, when the last sync is older than MISS_SYNC_AGE_MS, syncs and runs
 * it once more. The sync clears the cached names and indexes, so the second run reads fresh ones.
 */
export async function withRetry<T>(job: VaultJob, session: LookupSession, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BackendError && err.code === 'not_found' && (await session.syncIfOlder(job, MISS_SYNC_AGE_MS))) return fn();
    throw err;
  }
}

/** The path of a custom field: by name when the name is safe and no other field shares it; else by position. */
export function customPath(item: Item, field: Pick<CustomField, 'index' | 'name'>): FieldPath {
  const lower = field.name.toLowerCase();
  const shared = item.fields.filter((f) => f.name.toLowerCase() === lower).length > 1;
  return nameable(field.name) && !field.name.startsWith('#') && !shared ? { kind: 'custom', name: field.name } : { kind: 'customIndex', index: field.index };
}

/** The canonical refs of one item; each falls back to the all-id form when it does not parse back to its segments. */
export interface Refs {
  readonly item: string;
  /** `idPath` is the position form of `path` (`fields/#n` for a custom field; `path` otherwise). */
  field(path: FieldPath, idPath: FieldPath): { ref: string; path: FieldPath };
}

export function refsFor(item: Pick<Item, 'id' | 'name' | 'organizationId'>, names: Names, index: NameIndex): Refs {
  const vault = canonicalVault(item.organizationId, names);
  const name = canonicalItem(item, index);
  const idVault = item.organizationId ?? PERSONAL;
  const ownItem = itemRef(vault, name);
  return {
    item: sameItem(ownItem, vault, name) ? ownItem : itemRef(idVault, item.id),
    field(path, idPath) {
      const ref = fieldRef(vault, name, path);
      if (sameField(ref, vault, name, path)) return { ref, path };
      return { ref: fieldRef(idVault, item.id, idPath), path: idPath };
    },
  };
}

function sameItem(ref: string, vault: string, item: string): boolean {
  try {
    const p = parseItemRef(ref);
    return p.vault === vault && p.item === item;
  } catch {
    return false;
  }
}

function sameField(ref: string, vault: string, item: string, path: FieldPath): boolean {
  try {
    const p = parseFieldRef(ref);
    return p.vault === vault && p.item === item && JSON.stringify(p.path) === JSON.stringify(path);
  } catch {
    return false;
  }
}

/** The vault, the item and what canonical refs need, from the segments of a ref. */
async function locate(job: VaultJob, session: LookupSession, ref: ItemRef): Promise<{ names: Names; item: Item; refs: Refs }> {
  const names = await session.names(job);
  const vault = resolveVault(ref.vault, names);
  const item = await resolveItem(job, session, vault, ref.item);
  const index = await session.nameIndex(job, vault.organizationId);
  return { names, item, refs: refsFor(item, names, index) };
}

function entryClass(cls: FieldClass, value: FieldValue): FieldEntry['cls'] {
  if (value.state === 'hidden') return 'hidden';
  if (value.state === 'value' && kindOf(cls, value.value).short) return 'short';
  return cls;
}

function readable(key: string): string {
  const words = key.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The `fields` tool: every field that has a value or is hidden, with its canonical path and ref; no value. */
export async function describeItem(job: VaultJob, session: LookupSession, ref: ItemRef): Promise<ItemDescription> {
  const { names, item, refs } = await locate(job, session, ref);
  const typeName = itemTypeName(item.type);
  const fields: FieldEntry[] = [];
  const add = (path: FieldPath, idPath: FieldPath, label: string, type: string, cls: FieldClass, value: FieldValue): void => {
    if (value.state === 'none') return;
    const out = refs.field(path, idPath);
    fields.push({ path: formatPath(out.path), ref: out.ref, label, type, cls: entryClass(cls, value) });
  };
  for (const f of standardFieldsOf(item)) {
    const path: FieldPath = { kind: 'standard', group: f.group, key: f.key };
    add(path, path, readable(f.key), typeName, f.cls, f.value);
  }
  // Listed when the key has a value or is hidden; the current code is plain and is not asked for here.
  add({ kind: 'totp' }, { kind: 'totp' }, 'TOTP', typeName, 'plain', totpOf(item));
  urisOf(item).forEach((uri, i) => add({ kind: 'uri', index: i + 1 }, { kind: 'uri', index: i + 1 }, `URI ${i + 1}`, typeName, 'plain', uri));
  add({ kind: 'notes' }, { kind: 'notes' }, 'Notes', typeName, 'secret', notesOf(item));
  for (const c of customFieldsOf(item)) {
    add(customPath(item, c), { kind: 'customIndex', index: c.index }, c.name === '' ? `#${c.index}` : c.name, `${CUSTOM_FIELD_TYPES[c.type]} field`, c.cls, c.value);
  }
  const description: ItemDescription = {
    ref: refs.item,
    vault: vaultOf(item.organizationId, names),
    item: { id: item.id, name: item.name, type: typeName },
    collections: collectionsOf(item, names),
    reprompt: item.reprompt !== 0,
    fields,
  };
  const folder = folderOf(item, names);
  if (folder !== undefined) description.folder = folder;
  return description;
}

/** One field of an item, located by a parsed path. */
interface Located {
  /** The path as the field is canonically written, and its position form. */
  path: FieldPath;
  idPath: FieldPath;
  cls: FieldClass;
  value: FieldValue;
  totp: boolean;
  custom?: CustomField;
}

const HIDES = 'The organization hides this field from this account.';

function locateField(item: Item, path: FieldPath): Located {
  switch (path.kind) {
    case 'standard': {
      const f = standardFieldOf(item, path.group, path.key);
      if (f === undefined) throw new BackendError('not_found', `${formatPath(path)} does not exist here: this item is a ${itemTypeName(item.type)}.`);
      return { path, idPath: path, cls: f.cls, value: f.value, totp: false };
    }
    case 'uri': {
      if (groupOf(item) !== 'login') throw new BackendError('not_found', `${formatPath(path)} does not exist here: this item is a ${itemTypeName(item.type)}.`);
      const uri = urisOf(item)[path.index - 1];
      if (uri === undefined) throw new BackendError('not_found', `This login has no URI ${path.index}.`);
      return { path, idPath: path, cls: 'plain', value: uri, totp: false };
    }
    case 'totp':
      if (groupOf(item) !== 'login') throw new BackendError('not_found', `login/totp does not exist here: this item is a ${itemTypeName(item.type)}.`);
      return { path, idPath: path, cls: 'plain', value: totpOf(item), totp: true };
    case 'notes':
      return { path, idPath: path, cls: 'secret', value: notesOf(item), totp: false };
    case 'custom': {
      if (UUID.test(path.name)) throw new BackendError('bad_ref', 'A custom field whose name looks like an id: address this field as fields/#<n> (the fields tool lists it).');
      const lower = path.name.toLowerCase();
      const positions = item.fields.flatMap((f, i) => (f.name.toLowerCase() === lower ? [i + 1] : []));
      if (positions.length > 1) {
        throw new BackendError('ambiguous', `${positions.length} custom fields are named ${quote(path.name)}: ${positions.map((n) => `fields/#${n}`).join(', ')}.`);
      }
      const [n] = positions;
      if (n === undefined) throw new BackendError('not_found', `This item has no custom field ${quote(path.name)}.`);
      return customLocated(item, customFieldAt(item, n));
    }
    case 'customIndex':
      return customLocated(item, customFieldAt(item, path.index));
  }
}

function customLocated(item: Item, c: CustomField): Located {
  return { path: customPath(item, c), idPath: { kind: 'customIndex', index: c.index }, cls: c.cls, value: c.value, totp: false, custom: c };
}

/** The value of a located field: hidden is no_permission, none is not_found, a TOTP key asks bw for the code. */
async function valueOf(job: VaultJob, item: Item, f: Located): Promise<string> {
  if (f.value.state === 'hidden') throw new BackendError('no_permission', HIDES);
  if (f.value.state === 'none') throw new BackendError('not_found', `${formatPath(f.path)} has no value in this item.`);
  return f.totp ? job.bw.getTotp(job.ctx, item.id) : f.value.value;
}

function bindingOf(path: FieldPath, item: Item, custom: CustomField | undefined): FieldTarget['binding'] {
  if (path.kind === 'customIndex' || path.kind === 'uri') return { kind: 'revision', revisionDate: item.revisionDate };
  if (path.kind === 'custom' && custom !== undefined) return { kind: 'named', name: custom.name, type: custom.type };
  return { kind: 'fixed' };
}

function accountLabel(session: LookupSession): string {
  const a = session.account();
  return a === undefined ? '' : `${a.email} · ${a.server}`;
}

/** At issue: the field's value and the target the window shows and the approve-time read checks. */
export async function resolveField(job: VaultJob, session: LookupSession, ref: FieldRef): Promise<Resolved> {
  const { names, item, refs } = await locate(job, session, ref);
  const f = locateField(item, ref.path);
  const value = await valueOf(job, item, f);
  const out = refs.field(f.path, f.idPath);
  const target: FieldTarget = {
    ref: out.ref,
    itemId: item.id,
    organizationId: item.organizationId,
    vault: vaultLabel(item.organizationId, names),
    folder: folderOf(item, names),
    collections: collectionsOf(item, names),
    item: item.name,
    itemType: itemTypeName(item.type),
    reprompt: item.reprompt !== 0,
    path: formatPath(out.path),
    cls: f.cls,
    binding: bindingOf(out.path, item, f.custom),
    account: accountLabel(session),
  };
  return { target, value };
}

const GONE = 'The field changed after the ticket was issued; issue a new ticket.';

function gone(): BackendError {
  return new BackendError('field_gone', GONE);
}

/**
 * At approve: the value again, by the item id and the binding fixed at issue. No retry: the
 * target was found at issue, so a miss now means it changed.
 */
export async function fetchField(job: VaultJob, session: LookupSession, target: FieldTarget): Promise<string> {
  await session.syncIfOlder(job, MISS_SYNC_AGE_MS);
  try {
    const item = parseItem(await job.bw.getItem(job.ctx, target.itemId));
    if (item.organizationId !== target.organizationId) throw gone();
    if (item.deletedDate !== null) throw gone();
    const b = target.binding;
    if (b.kind === 'revision' && item.revisionDate !== b.revisionDate) throw gone();
    let f: Located;
    if (b.kind === 'named') {
      const lower = b.name.toLowerCase();
      const matches = item.fields.flatMap((x, i) => (x.name.toLowerCase() === lower && x.type === b.type ? [i + 1] : []));
      const [n] = matches;
      if (n === undefined || matches.length > 1) throw gone();
      f = customLocated(item, customFieldAt(item, n));
    } else {
      f = locateField(item, parsePath(target.path.split('/')));
    }
    // The class shown at issue decides the masking; a field that now has another class (a
    // linked field pointed at another field) is not the field the user approved.
    if (f.cls !== target.cls) throw gone();
    return await valueOf(job, item, f);
  } catch (err) {
    if (err instanceof BackendError && (err.code === 'not_found' || err.code === 'ambiguous' || err.code === 'bad_ref')) throw gone();
    if (err instanceof RefError) throw gone();
    throw err;
  }
}

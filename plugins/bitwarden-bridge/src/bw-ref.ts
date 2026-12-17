/**
 * `bw://<vault>/<item>` and `bw://<vault>/<item>/<field path>`. Segments are kept as
 * written; the lookup decides whether a segment is an id or a name. A name that holds `/` cannot
 * be written here: such vaults and items are addressed by id, such custom fields as `fields/#<n>`.
 */

import { STANDARD_KEYS, type Group } from './fields.ts';

export const SCHEME = 'bw://';
export const MAX_REF_LENGTH = 1000;

export type FieldPath =
  | { kind: 'standard'; group: Group; key: string }
  | { kind: 'uri'; index: number }
  | { kind: 'totp' }
  | { kind: 'notes' }
  | { kind: 'custom'; name: string }
  | { kind: 'customIndex'; index: number };

export interface ItemRef {
  vault: string;
  item: string;
}

export interface FieldRef extends ItemRef {
  path: FieldPath;
}

export class RefError extends Error {
  override name = 'RefError';
  readonly code = 'bad_ref' as const;
}

const POSITIVE = /^[1-9][0-9]{0,3}$/;

function segments(ref: string): string[] {
  if (ref.length > MAX_REF_LENGTH) throw new RefError(`A reference is at most ${MAX_REF_LENGTH} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(ref)) throw new RefError('A reference cannot hold control characters.');
  if (!ref.startsWith(SCHEME)) throw new RefError(`A reference starts with ${SCHEME}.`);
  const parts = ref.slice(SCHEME.length).split('/');
  if (parts.length < 2 || parts[0] === '' || parts[1] === '') throw new RefError('A reference names a vault and an item: bw://<vault>/<item>.');
  return parts;
}

export function parseItemRef(ref: string): ItemRef {
  const parts = segments(ref);
  if (parts.length !== 2) throw new RefError('An item reference has two segments: bw://<vault>/<item>.');
  return { vault: parts[0]!, item: parts[1]! };
}

export function parsePath(parts: readonly string[]): FieldPath {
  const [head, second, third, ...rest] = parts;
  if (head === 'notes' && parts.length === 1) return { kind: 'notes' };
  if (head === 'login' && second === 'totp' && parts.length === 2) return { kind: 'totp' };
  if (head === 'login' && second === 'uri' && third !== undefined && rest.length === 0) {
    if (!POSITIVE.test(third)) throw new RefError('login/uri/<n> counts from 1.');
    return { kind: 'uri', index: Number(third) };
  }
  if (head === 'fields') {
    if (second === undefined || second === '') throw new RefError('fields/<name> or fields/#<n>.');
    if (third !== undefined) throw new RefError('A custom field whose name holds "/" is addressed as fields/#<n>.');
    if (second.startsWith('#')) {
      const n = second.slice(1);
      if (!POSITIVE.test(n)) throw new RefError('fields/#<n> counts from 1.');
      return { kind: 'customIndex', index: Number(n) };
    }
    return { kind: 'custom', name: second };
  }
  if (head !== undefined && second !== undefined && third === undefined && Object.hasOwn(STANDARD_KEYS, head)) {
    const group = head as Group;
    if (STANDARD_KEYS[group].includes(second)) return { kind: 'standard', group, key: second };
  }
  throw new RefError('Unknown field path; the fields tool lists the paths of an item.');
}

export function parseFieldRef(ref: string): FieldRef {
  const parts = segments(ref);
  if (parts.length < 3) throw new RefError('A field reference is bw://<vault>/<item>/<field path>.');
  return { vault: parts[0]!, item: parts[1]!, path: parsePath(parts.slice(2)) };
}

export function formatPath(p: FieldPath): string {
  switch (p.kind) {
    case 'standard':
      return `${p.group}/${p.key}`;
    case 'uri':
      return `login/uri/${p.index}`;
    case 'totp':
      return 'login/totp';
    case 'notes':
      return 'notes';
    case 'custom':
      return `fields/${p.name}`;
    case 'customIndex':
      return `fields/#${p.index}`;
  }
}

export function itemRef(vault: string, item: string): string {
  return `${SCHEME}${vault}/${item}`;
}

export function fieldRef(vault: string, item: string, path: FieldPath): string {
  return `${itemRef(vault, item)}/${formatPath(path)}`;
}

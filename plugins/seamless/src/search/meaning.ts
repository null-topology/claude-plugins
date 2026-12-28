/** Cosines between the sentences of a query and those of stored handoffs. */

import { DIMENSIONS, type Lists } from '../contract.ts';

/** By text, each of length 1. */
export type Vectors = ReadonlyMap<string, Float32Array>;

export interface Query {
  readonly lists: Partial<Lists>;
  readonly vectors?: Vectors;
}

/**
 * The vectors of the sentences that are compared by meaning; `setting` is not, since half of all
 * work shares its technologies. Empty unless each sentence has one: a mean over some of them
 * would not be held against the same threshold.
 */
export function queryVectors({ lists, vectors }: Query): Float32Array[] {
  const texts = [...(lists.subject ?? []), ...(lists.need ?? []), ...(lists.work ?? [])].filter((text) => text.trim() !== '');
  const found = texts.flatMap((text) => vectors?.get(text) ?? []);
  return found.length === texts.length ? found : [];
}

/** A stored vector, or undefined when its size is wrong. */
export function toVector(value: Uint8Array): Float32Array | undefined {
  if (value.byteLength !== DIMENSIONS * 4) return undefined;
  // Floats are read at multiples of 4 only.
  const bytes = value.byteOffset % 4 === 0 ? value : value.slice();
  return new Float32Array(bytes.buffer, bytes.byteOffset, DIMENSIONS);
}

/** The cosine of two vectors of length 1. */
export function cosine(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < DIMENSIONS; i++) sum += a[i]! * b[i]!;
  return sum;
}

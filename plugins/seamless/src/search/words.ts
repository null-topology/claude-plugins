/**
 * The order by words: BM25 as FTS5 computes it, but over the asked files alone.
 *
 * `bm25()` weighs a word by how many rows of the whole table have it, and a row by the average
 * length of all rows, so files a session must not see would move those it sees. The tables keep no
 * text to index a part of them again. What they do give is how often a word occurs in a row and
 * how long the row is, and the rest of the formula is a few sums.
 */

import { loadSqlite, type DatabaseSync } from '../store/sqlite.ts';

/** The constants of FTS5's bm25(). */
const K1 = 1.2;
const B = 0.75;
const LEAST_WEIGHT = 1e-6;

const MAX_WORDS = 120;
/** Below this weight, that of a word in nine of ten files, a word tells no file from another. */
const LEAST_TELLING = 0.1;

/** What the index knows of the words of one query. */
export interface Words {
  /** The words, then the names. */
  readonly terms: readonly string[];
  /** Tokens in each row. */
  readonly lengths: ReadonlyMap<number, number>;
  /** For each term: how often it occurs in the rows that have it. */
  readonly counts: readonly ReadonlyMap<number, number>[];
}

const damping = (length: number, average: number): number => K1 * (1 - B + (B * length) / average);
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** The words that count: three or more letters or digits, each once. */
export const wordsOf = (text: string): string[] =>
  [...new Set(text.match(/[\p{L}\p{N}]{3,}/gu)?.map((word) => word.toLowerCase()))];

/**
 * The names in `text` that the tokenizer takes apart, such as checkout_url or 10.20.0.7, as phrases
 * of the index: their parts with a space between them. An apostrophe makes no name.
 */
export const namesOf = (text: string): string[] =>
  [...new Set(text.toLowerCase().split(/\s+/).flatMap((chunk) => {
    const parts = /\p{L}['’]\p{L}/u.test(chunk) ? [] : chunk.match(/[\p{L}\p{N}]+/gu) ?? [];
    return parts.length > 1 ? [parts.join(' ')] : [];
  }))];

/** Whether most letters of `text` are of another script than English, which is all the model knows. */
export function isForeign(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  return letters.filter((letter) => !/\p{Script=Latin}/u.test(letter)).length * 2 > letters.length;
}

/** Looks up the words of `text`, and `names` as they stand. */
export function readWords(db: DatabaseSync, table: 'page' | 'brief', text: string, names: readonly string[] = []): Words {
  const terms = [...wordsOf(text).slice(0, MAX_WORDS), ...names.slice(0, MAX_WORDS)];
  const lengths = new Map<number, number>();
  // Rows ever added, then the tokens of each column.
  const totals = db.prepare(`SELECT block FROM ${table}_data WHERE id = 1`).get() as { block: Uint8Array } | undefined;
  const [rows = 0, ...tokens] = totals ? varints(totals.block) : [];
  if (terms.length === 0 || rows === 0) return { terms: [], lengths, counts: [] };

  // The average that bm25() goes by. It is not that of `lengths`: a table with contentless_delete
  // never takes a deleted row out of its totals.
  const average = sum(tokens) / rows;
  for (const row of db.prepare(`SELECT id, sz FROM ${table}_docsize`).iterate()) {
    const { id, sz } = row as unknown as { id: number; sz: Uint8Array };
    lengths.set(id, sum(varints(sz)));
  }

  // For one term, bm25() is weight * count / (count + damping). With the columns weighted beyond
  // measure the fraction becomes 1, so the two results together give the count.
  const beyond = table === 'page' ? '1e15, 1e15, 1e15, 1e15, 1e15' : '1e15';
  const select = db.prepare(
    `SELECT rowid AS id, bm25(${table}) / bm25(${table}, ${beyond}) AS part FROM ${table} WHERE ${table} MATCH ?`,
  );
  const counts = terms.map((term) => {
    const count = new Map<number, number>();
    for (const { id, part } of select.all(`"${term}"`) as unknown as { id: number; part: number }[]) {
      count.set(id, Math.max(1, Math.round((damping(lengths.get(id) ?? 0, average) * part) / (1 - part))));
    }
    return count;
  });
  return { terms, lengths, counts };
}

/**
 * What each term says: the fewer of `ids` have it, the more. 0 for one that nearly all have, unless
 * there is no other.
 */
export function weighTerms({ counts }: Words, ids: readonly number[]): number[] {
  const weights = counts.map((count) => {
    const hits = ids.filter((id) => count.has(id)).length;
    const weight = Math.log(1 + (ids.length - hits + 0.5) / (hits + 0.5));
    return weight < LEAST_TELLING ? 0 : weight;
  });
  return weights.some((weight) => weight > 0) ? weights : weights.map(() => 1);
}

/** For each of `ids` the part, from 0 to 1, of what the terms say that it has. */
export function coverageOf(words: Words, ids: readonly number[]): Map<number, number> {
  const weights = weighTerms(words, ids);
  const all = sum(weights);
  return new Map(ids.map((id) => [id, all === 0 ? 0 : sum(weights.filter((_, i) => words.counts[i]!.has(id))) / all]));
}

/** The score of each of `ids` that has at least one of the words, as if the index held `ids` only. */
export function scoreWords({ lengths, counts }: Words, ids: readonly number[]): Map<number, number> {
  const average = sum(ids.map((id) => lengths.get(id) ?? 0)) / ids.length;
  const scores = new Map<number, number>();
  for (const count of counts) {
    const hits = ids.filter((id) => count.has(id));
    const weight = Math.max(LEAST_WEIGHT, Math.log((ids.length - hits.length + 0.5) / (hits.length + 0.5)));
    for (const id of hits) {
      const times = count.get(id)!;
      const score = (weight * times * (K1 + 1)) / (times + damping(lengths.get(id) ?? 0, average));
      scores.set(id, (scores.get(id) ?? 0) + score);
    }
  }
  return scores;
}

/**
 * How many different words of `asked` each of `texts` has or, with the `weights` of its words and
 * names, how much those it has weigh. The tables hold whole handoffs, so the texts get an index of
 * their own, in memory and with the tokenizer of the tables: a sentence is found by the same forms of
 * a word as its handoff.
 */
export function sharedWords(texts: readonly string[], asked: string, weights?: ReadonlyMap<string, number>): number[] {
  const db = new (loadSqlite()!.DatabaseSync)(':memory:');
  try {
    db.exec(`CREATE VIRTUAL TABLE line USING fts5(text, tokenize='porter unicode61');
      CREATE VIRTUAL TABLE word USING fts5vocab(line, instance);
      CREATE VIRTUAL TABLE asked USING fts5(text, tokenize='porter unicode61');
      CREATE VIRTUAL TABLE form USING fts5vocab(asked, instance)`);
    const insert = db.prepare('INSERT INTO line (rowid, text) VALUES (?, ?)');
    texts.forEach((text, i) => insert.run(i, text));
    const ask = db.prepare('INSERT INTO asked (rowid, text) VALUES (?, ?)');
    const words = wordsOf(asked);
    words.forEach((word, i) => ask.run(i, word));

    // Two words of one form count once.
    const forms = new Map<string, number>();
    for (const { doc, term } of db.prepare('SELECT doc, term FROM form').all() as unknown as { doc: number; term: string }[]) {
      forms.set(term, Math.max(forms.get(term) ?? 0, weights ? weights.get(words[doc]!) ?? 0 : 1));
    }
    const shared = new Array<number>(texts.length).fill(0);
    const add = (ids: unknown, weight: number): void => {
      for (const { id } of ids as { id: number }[]) shared[id]! += weight;
    };
    const having = db.prepare('SELECT DISTINCT doc AS id FROM word WHERE term = ?');
    for (const [term, weight] of forms) if (weight > 0) add(having.all(term), weight);
    const naming = db.prepare('SELECT rowid AS id FROM line WHERE line MATCH ?');
    for (const name of weights ? namesOf(asked) : []) add(naming.all(`"${name}"`), weights!.get(name) ?? 0);
    return shared;
  } finally {
    db.close();
  }
}

/** The numbers of an FTS5 record, SQLite varints: 7 bits a byte, the highest first. */
function varints(bytes: Uint8Array): number[] {
  const values: number[] = [];
  let value = 0;
  for (const byte of bytes) {
    value = value * 128 + (byte & 127);
    if (byte < 128) {
      values.push(value);
      value = 0;
    }
  }
  return values;
}

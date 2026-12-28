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

/** What the index knows of the words of one query. */
export interface Words {
  /** Tokens in each row. */
  readonly lengths: ReadonlyMap<number, number>;
  /** For each word: how often it occurs in the rows that have it. */
  readonly counts: readonly ReadonlyMap<number, number>[];
}

const damping = (length: number, average: number): number => K1 * (1 - B + (B * length) / average);
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** The words that count: three or more letters or digits, each once. */
export const wordsOf = (text: string): string[] =>
  [...new Set(text.match(/[\p{L}\p{N}]{3,}/gu)?.map((word) => word.toLowerCase()))];

export function readWords(db: DatabaseSync, table: 'page' | 'brief', text: string): Words {
  const words = wordsOf(text).slice(0, MAX_WORDS);
  const lengths = new Map<number, number>();
  // Rows ever added, then the tokens of each column.
  const totals = db.prepare(`SELECT block FROM ${table}_data WHERE id = 1`).get() as { block: Uint8Array } | undefined;
  const [rows = 0, ...tokens] = totals ? varints(totals.block) : [];
  if (words.length === 0 || rows === 0) return { lengths, counts: [] };

  // The average that bm25() goes by. It is not that of `lengths`: a table with contentless_delete
  // never takes a deleted row out of its totals.
  const average = sum(tokens) / rows;
  for (const row of db.prepare(`SELECT id, sz FROM ${table}_docsize`).iterate()) {
    const { id, sz } = row as unknown as { id: number; sz: Uint8Array };
    lengths.set(id, sum(varints(sz)));
  }

  // For one word, bm25() is weight * count / (count + damping). With the columns weighted beyond
  // measure the fraction becomes 1, so the two results together give the count.
  const beyond = table === 'page' ? '1e15, 1e15, 1e15, 1e15, 1e15' : '1e15';
  const select = db.prepare(
    `SELECT rowid AS id, bm25(${table}) / bm25(${table}, ${beyond}) AS part FROM ${table} WHERE ${table} MATCH ?`,
  );
  const counts = words.map((word) => {
    const count = new Map<number, number>();
    for (const { id, part } of select.all(`"${word}"`) as unknown as { id: number; part: number }[]) {
      count.set(id, Math.max(1, Math.round((damping(lengths.get(id) ?? 0, average) * part) / (1 - part))));
    }
    return count;
  });
  return { lengths, counts };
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
 * How many different words of `asked` each of `texts` has. The tables hold whole handoffs, so the
 * texts get an index of their own, in memory and with the tokenizer of the tables: a sentence is
 * found by the same forms of a word as its handoff.
 */
export function sharedWords(texts: readonly string[], asked: string): number[] {
  const db = new (loadSqlite()!.DatabaseSync)(':memory:');
  try {
    db.exec(`CREATE VIRTUAL TABLE line USING fts5(text, tokenize='porter unicode61');
      CREATE VIRTUAL TABLE word USING fts5vocab(line, instance)`);
    const insert = db.prepare('INSERT INTO line (rowid, text) VALUES (?, ?)');
    [...texts, wordsOf(asked).join(' ')].forEach((text, i) => insert.run(i, text));
    const shared = new Array<number>(texts.length).fill(0);
    // Not ?1 twice: Node 22.16 cannot bind numbered parameters.
    const rows = db.prepare(
      `SELECT doc, count(DISTINCT term) AS count FROM word
       WHERE term IN (SELECT term FROM word WHERE doc = ?) AND doc < ? GROUP BY doc`,
    ).all(texts.length, texts.length) as unknown as { doc: number; count: number }[];
    for (const { doc, count } of rows) shared[doc] = count;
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

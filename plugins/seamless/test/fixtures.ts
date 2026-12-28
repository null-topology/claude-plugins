/** Rows without files, for tests of everything that only reads the database. */

import { createHash } from 'node:crypto';
import { LABELS, MODEL_ID, type Lists, type Status } from '../src/contract.ts';
import { SCHEMA } from '../src/store/schema.ts';
import { loadSqlite, type DatabaseSync } from '../src/store/sqlite.ts';

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function memoryDatabase(): DatabaseSync {
  const db = new (loadSqlite()!.DatabaseSync)(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(SCHEMA);
  return db;
}

export interface FixtureHandoff {
  /** Absolute path of the file; its directory becomes a row of `dir`. */
  readonly path: string;
  readonly date?: string;
  readonly status?: Status | '';
  readonly task?: string;
  readonly ticket?: string;
  readonly started?: string;
  readonly previous?: string;
  readonly next?: string;
  readonly standing?: boolean;
  readonly title?: string;
  readonly summary?: string;
  readonly tags?: readonly string[];
  readonly related?: readonly string[];
  readonly keyPoints?: readonly string[];
  readonly lists?: Partial<Lists>;
  readonly body?: string;
  readonly contentHash?: string;
}

/** Adds one handoff the way the store does, both word indexes included, and returns its id. */
export function addHandoff(db: DatabaseSync, handoff: FixtureHandoff): number {
  const cut = handoff.path.lastIndexOf('/');
  const dir = handoff.path.slice(0, cut);
  const file = handoff.path.slice(cut + 1);
  db.prepare('INSERT OR IGNORE INTO dir (path) VALUES (?)').run(dir);
  const dirId = (db.prepare('SELECT id FROM dir WHERE path = ?').get(dir) as { id: number }).id;
  const contentHash = handoff.contentHash ?? sha256(handoff.path);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO handoff (dir, file, path, date, status, task, ticket, started, previous, next, standing,
         title, summary, tags, related, key_points, size, mtime, hash, content_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
    )
    .run(
      dirId,
      file,
      handoff.path,
      handoff.date ?? file.slice(0, 10),
      handoff.status ?? 'active',
      handoff.task ?? '',
      handoff.ticket ?? '',
      handoff.started ?? '',
      handoff.previous ?? '',
      handoff.next ?? '',
      handoff.standing ? 1 : 0,
      handoff.title ?? '',
      handoff.summary ?? '',
      JSON.stringify(handoff.tags ?? []),
      JSON.stringify(handoff.related ?? []),
      JSON.stringify(handoff.keyPoints ?? []),
      contentHash,
      contentHash,
    );
  const id = Number(lastInsertRowid);

  const sentences: string[] = [];
  const insert = db.prepare('INSERT INTO sentence (handoff, label, position, text, hash) VALUES (?, ?, ?, ?, ?)');
  for (const label of LABELS) {
    (handoff.lists?.[label] ?? []).forEach((text, position) => {
      insert.run(id, label, position, text, sha256(text));
      sentences.push(text);
    });
  }
  const tags = (handoff.tags ?? []).join(' ');
  db.prepare('INSERT INTO page (rowid, title, summary, tags, sentences, body) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    handoff.title ?? '',
    handoff.summary ?? '',
    tags,
    sentences.join('\n'),
    handoff.body ?? '',
  );
  const brief = sentences.length > 0
    ? sentences
    : [handoff.title ?? '', handoff.summary ?? '', ...(handoff.keyPoints ?? []), tags];
  db.prepare('INSERT INTO brief (rowid, text) VALUES (?, ?)').run(id, brief.join('\n'));
  return id;
}

/** Stores `vector`, scaled to length 1, for a sentence's text. */
export function addVector(db: DatabaseSync, text: string, vector: readonly number[]): void {
  const length = Math.hypot(...vector);
  const value = Float32Array.from(vector, (x) => x / length);
  db.prepare('INSERT OR REPLACE INTO vector (hash, model, value) VALUES (?, ?, ?)').run(
    sha256(text),
    MODEL_ID,
    new Uint8Array(value.buffer),
  );
}

/** Brings the database in line with the handoff files. */

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, statSync, type Stats } from 'node:fs';
import { LABELS, type Lists } from '../contract.ts';
import { cleanPath, isWithin } from '../settings.ts';
import { parseHandoff, withoutNul } from './parse.ts';
import type { DatabaseSync } from './sqlite.ts';
import { write } from './store.ts';

export interface Stored {
  readonly id: number;
  /** The file had no row before. */
  readonly added: boolean;
  /** Its content differs from what was stored, or it was not stored. */
  readonly changed: boolean;
}

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

const inDir = (dir: string, file: string): string => (dir === '/' ? `/${file}` : `${dir}/${file}`);

/** As the glob *.md in handoff-index.sh. */
const isHandoffName = (file: string): boolean => file.endsWith('.md') && !file.startsWith('.');

/** Of a regular file that is no link; undefined when there is none or it cannot be reached. */
function regularFile(path: string): Stats | undefined {
  try {
    const stats = lstatSync(path);
    return stats.isFile() ? stats : undefined;
  } catch {
    return undefined;
  }
}

// --- fields.jsonl ---------------------------------------------------------------------------------

interface SideLine {
  readonly raw: string;
  readonly lists: Partial<Lists>;
}

interface Fields {
  /** null, null: there is no such file. */
  readonly size: number | null;
  readonly mtime: number | null;
  readonly lines: ReadonlyMap<string, SideLine>;
}

/** One JSON object per line, `file` plus the labels. A line that is anything else is skipped. */
function parseFields(text: string): Map<string, SideLine> {
  const lines = new Map<string, SideLine>();
  for (const raw of text.split('\n')) {
    let value: Record<string, unknown> | null;
    try {
      value = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof value?.['file'] !== 'string') continue;
    const lists: Partial<Lists> = {};
    for (const label of LABELS) {
      const items = value[label];
      if (!Array.isArray(items)) continue;
      const texts = items.filter((item) => typeof item === 'string');
      lists[label] = texts.map((text) => withoutNul(text).trim()).filter((text) => text !== '');
    }
    lines.set(value['file'], { raw, lists });
  }
  return lines;
}

/** Gives the present fields.jsonl of `dir` at every call and reads it again only when it changed. */
function fieldsReader(dir: string): () => Fields {
  const path = inDir(dir, 'fields.jsonl');
  let last: Fields | undefined;
  return () => {
    const stats = regularFile(path);
    const size = stats?.size ?? null;
    const mtime = stats?.mtimeMs ?? null;
    if (last?.size === size && last.mtime === mtime) return last;
    let text = '';
    try {
      if (stats) text = readFileSync(path, 'utf8');
    } catch {
      // Unreadable counts as empty.
    }
    last = { size, mtime, lines: parseFields(text) };
    return last;
  };
}

// --- one file -------------------------------------------------------------------------------------

/**
 * Stores `file` of `dir` unless its content is already there. 'gone': no regular file that can be
 * read; 'locked': another process kept the lock. The file is read inside the transaction, so the
 * last writer stores the latest content.
 */
function store(db: DatabaseSync, dir: string, file: string, fields: () => Fields): Stored | 'gone' | 'locked' {
  const path = inDir(dir, file);
  const result = write(db, (): Stored | 'gone' => {
    // Taken before the content: a change in between makes the times differ at the next look.
    const stats = regularFile(path);
    if (!stats) return 'gone';
    let content: Buffer;
    try {
      content = readFileSync(path);
    } catch {
      return 'gone';
    }
    const side = fields().lines.get(file);
    const contentHash = sha256(content);
    const hash = sha256(`${contentHash}\n${side?.raw ?? ''}`);
    const known = db.prepare('SELECT id, hash FROM handoff WHERE path = ?').get(path) as { id: number; hash: string } | undefined;
    if (known?.hash === hash) {
      db.prepare('UPDATE handoff SET size = ?, mtime = ? WHERE id = ?').run(stats.size, stats.mtimeMs, known.id);
      return { id: known.id, added: false, changed: false };
    }

    const handoff = parseHandoff(file, content.toString('utf8'), side?.lists);
    db.prepare('INSERT INTO dir (path) VALUES (?) ON CONFLICT DO NOTHING').run(dir);
    // The id stays the same for a known path, and with it what the file has already been told.
    const { id } = db
      .prepare(
        `INSERT INTO handoff (dir, file, path, date, status, task, ticket, started, previous, next, standing,
           title, summary, tags, related, key_points, size, mtime, hash, content_hash)
         VALUES ((SELECT id FROM dir WHERE path = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET date = excluded.date, status = excluded.status, task = excluded.task,
           ticket = excluded.ticket, started = excluded.started, previous = excluded.previous, next = excluded.next,
           standing = excluded.standing, title = excluded.title, summary = excluded.summary, tags = excluded.tags,
           related = excluded.related, key_points = excluded.key_points, size = excluded.size, mtime = excluded.mtime,
           hash = excluded.hash, content_hash = excluded.content_hash
         RETURNING id`,
      )
      .get(
        dir, file, path, handoff.date, handoff.status, handoff.task, handoff.ticket, handoff.started, handoff.previous,
        handoff.next, handoff.standing ? 1 : 0, handoff.title, handoff.summary, JSON.stringify(handoff.tags),
        JSON.stringify(handoff.related), JSON.stringify(handoff.keyPoints), stats.size, stats.mtimeMs, hash, contentHash,
      ) as { id: number };

    if (known) {
      db.prepare('DELETE FROM sentence WHERE handoff = ?').run(id);
      removeWords(db, id);
    }
    const sentences: string[] = [];
    const insert = db.prepare('INSERT INTO sentence (handoff, label, position, text, hash) VALUES (?, ?, ?, ?, ?)');
    for (const label of LABELS) {
      handoff.lists[label].forEach((text, position) => {
        insert.run(id, label, position, text, sha256(text));
        sentences.push(text);
      });
    }
    const tags = handoff.tags.join(' ');
    db.prepare('INSERT INTO page (rowid, title, summary, tags, sentences, body) VALUES (?, ?, ?, ?, ?, ?)').run(
      id, handoff.title, handoff.summary, tags, sentences.join('\n'), handoff.body,
    );
    const brief = sentences.length > 0 ? sentences : [handoff.title, handoff.summary, ...handoff.keyPoints, tags];
    db.prepare('INSERT INTO brief (rowid, text) VALUES (?, ?)').run(id, brief.join('\n'));
    return { id, added: !known, changed: true };
  });
  return result ?? 'locked';
}

/**
 * Stores the handoff at absolute `path`, which lies in a directory the caller has accepted.
 * undefined: not a handoff file, gone, or the lock was not to be had.
 */
export function storeFile(db: DatabaseSync, path: string): Stored | undefined {
  const clean = cleanPath(path);
  const cut = clean.lastIndexOf('/');
  const dir = clean.slice(0, cut) || '/';
  const file = clean.slice(cut + 1);
  if (!isHandoffName(file)) return undefined;
  const result = store(db, dir, file, fieldsReader(dir));
  return typeof result === 'string' ? undefined : result;
}

// --- removing -------------------------------------------------------------------------------------

function removeWords(db: DatabaseSync, id: number): void {
  db.prepare('DELETE FROM page WHERE rowid = ?').run(id);
  db.prepare('DELETE FROM brief WHERE rowid = ?').run(id);
}

function removeHandoff(db: DatabaseSync, id: number): void {
  removeWords(db, id);
  db.prepare('DELETE FROM handoff WHERE id = ?').run(id);
}

/** Whether `dir` is there and `path`, a file in it, is certainly not. */
function isGone(dir: string, path: string): boolean {
  try {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
    return !lstatSync(path, { throwIfNoEntry: false })?.isFile();
  } catch {
    return false;
  }
}

/** Removes what is stored of cleaned `directory` and everything below it; undefined when locked. */
export function forget(db: DatabaseSync, directory: string): { dirs: number; handoffs: number } | undefined {
  return write(db, () => {
    let handoffs = 0;
    const dirs = knownDirectories(db).filter((dir) => isWithin(dir, directory));
    for (const dir of dirs) {
      const rows = db.prepare('SELECT h.id FROM handoff h JOIN dir d ON d.id = h.dir WHERE d.path = ?').all(dir) as { id: number }[];
      for (const { id } of rows) removeHandoff(db, id);
      db.prepare('DELETE FROM dir WHERE path = ?').run(dir);
      handoffs += rows.length;
    }
    return { dirs: dirs.length, handoffs };
  });
}

// --- whole directories ----------------------------------------------------------------------------

/** Every handoff directory something was stored from, missing ones included. */
export function knownDirectories(db: DatabaseSync): string[] {
  return (db.prepare('SELECT path FROM dir ORDER BY path').all() as { path: string }[]).map((row) => row.path);
}

/**
 * Compares the handoff directories `dirs` with the database, stores what is new or changed, newest
 * names first, and removes what is gone. `complete` is false when `deadline` (milliseconds since
 * the epoch) or a lock ended it early; `stored` counts the files whose content was taken in.
 */
export function catchUp(db: DatabaseSync, dirs: readonly string[], deadline: number): { complete: boolean; stored: number } {
  let stored = 0;
  const early = (): { complete: boolean; stored: number } => ({ complete: false, stored });

  for (const dir of dirs) {
    let files: string[];
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      files = entries.filter((entry) => entry.isFile() && isHandoffName(entry.name)).map((entry) => entry.name);
    } catch {
      // Missing or unreadable: its rows stay, the disk may only be unmounted.
      continue;
    }
    const fields = fieldsReader(dir);
    const now = fields();
    const before = db.prepare('SELECT fields_size, fields_mtime FROM dir WHERE path = ?').get(dir) as
      | { fields_size: number | null; fields_mtime: number | null }
      | undefined;
    const fieldsChanged = (before?.fields_size ?? null) !== now.size || (before?.fields_mtime ?? null) !== now.mtime;
    const rows = new Map(
      (
        db.prepare('SELECT h.id, h.file, h.size, h.mtime FROM handoff h JOIN dir d ON d.id = h.dir WHERE d.path = ?').all(dir) as {
          id: number;
          file: string;
          size: number;
          mtime: number;
        }[]
      ).map((row) => [row.file, row]),
    );

    for (const file of files.sort().reverse()) {
      if (Date.now() >= deadline) return early();
      const row = rows.get(file);
      rows.delete(file);
      if (row && !fieldsChanged) {
        const stats = regularFile(inDir(dir, file));
        if (stats?.size === row.size && stats.mtimeMs === row.mtime) continue;
      }
      const result = store(db, dir, file, fields);
      if (result === 'locked') return early();
      if (result !== 'gone' && result.changed) stored++;
    }

    for (const { id, file } of rows.values()) {
      if (Date.now() >= deadline) return early();
      const removed = write(db, () => {
        if (isGone(dir, inDir(dir, file))) removeHandoff(db, id);
        return true;
      });
      if (!removed) return early();
    }

    if (fieldsChanged) {
      // Last, so that an early end leaves the whole directory to the next catch-up.
      const noted = write(db, () => {
        db.prepare('UPDATE dir SET fields_size = ?, fields_mtime = ? WHERE path = ?').run(now.size, now.mtime, dir);
        return true;
      });
      if (!noted) return early();
    }
  }
  return { complete: true, stored };
}

/**
 * The tables of the database. The number is part of the file name: a later version starts a file
 * of its own, so there is no migration.
 *
 * `page` and `brief` hold words only (content=''), keyed by handoff.id. Such a table takes DELETE
 * and INSERT, and returns no text.
 */

export const SCHEMA_NUMBER = 1;
export const DATABASE_FILE = `handoffs-${SCHEMA_NUMBER}.db`;

export const SCHEMA = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE dir (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  -- fields.jsonl of the directory, as last read; NULL when there is none
  fields_size INTEGER,
  fields_mtime REAL
) STRICT;

CREATE TABLE handoff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dir INTEGER NOT NULL REFERENCES dir(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  date TEXT NOT NULL,
  status TEXT NOT NULL,
  task TEXT NOT NULL,
  ticket TEXT NOT NULL,
  started TEXT NOT NULL,
  previous TEXT NOT NULL,
  next TEXT NOT NULL,
  standing INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  -- JSON arrays of strings
  tags TEXT NOT NULL,
  related TEXT NOT NULL,
  key_points TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime REAL NOT NULL,
  -- of the content together with the file's line in fields.jsonl
  hash TEXT NOT NULL,
  -- of the content alone
  content_hash TEXT NOT NULL,
  -- what this file has already been told or compared, once each
  compared INTEGER NOT NULL DEFAULT 0,
  noted_fields INTEGER NOT NULL DEFAULT 0,
  noted_outcome INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX handoff_dir ON handoff(dir);

CREATE TABLE sentence (
  id INTEGER PRIMARY KEY,
  handoff INTEGER NOT NULL REFERENCES handoff(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  -- SHA-256 of the text, hexadecimal
  hash TEXT NOT NULL
) STRICT;
CREATE INDEX sentence_handoff ON sentence(handoff);
CREATE INDEX sentence_hash ON sentence(hash);

CREATE TABLE vector (
  hash TEXT NOT NULL,
  model TEXT NOT NULL,
  -- 384 little-endian 32-bit floats, length 1
  value BLOB NOT NULL,
  PRIMARY KEY (hash, model)
) STRICT;

CREATE VIRTUAL TABLE page USING fts5(
  title, summary, tags, sentences, body,
  content='', contentless_delete=1, tokenize='porter unicode61'
);
CREATE VIRTUAL TABLE brief USING fts5(
  text,
  content='', contentless_delete=1, tokenize='porter unicode61'
);

CREATE TABLE lease (
  name TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  -- milliseconds since the epoch
  until INTEGER NOT NULL
) STRICT;
`;

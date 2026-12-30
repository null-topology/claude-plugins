// src/hook/main.ts
import { readFileSync as readFileSync4 } from "node:fs";
import { performance as performance2 } from "node:perf_hooks";

// src/settings.ts
function cleanPath(path) {
  const kept = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") kept.pop();
    else kept.push(segment);
  }
  return `/${kept.join("/")}`;
}
function isWithin(path, parent) {
  return path === parent || path.startsWith(parent === "/" ? "/" : `${parent}/`);
}
var defaultDataDir = (home) => cleanPath(`${home}/.local/share/seamless`);
function readSettings(env, start2) {
  const home = env["HOME"] ?? "";
  const cleanStart = cleanPath(start2.startsWith("/") ? start2 : `${process.cwd()}/${start2}`);
  const resolve = (value, base) => {
    if (!value) return void 0;
    if (value.startsWith("/")) return cleanPath(value);
    if (value === "~" || value.startsWith("~/")) return cleanPath(home + value.slice(1));
    return cleanPath(`${base}/${value}`);
  };
  const agentDir = env["AGENT_WORKING_DIR"];
  return {
    off: env["SEAMLESS_MEMORY"] === "off",
    home: cleanPath(home),
    start: cleanStart,
    dataDir: resolve(env["SEAMLESS_DATA_DIR"], home) ?? (home === "" ? void 0 : defaultDataDir(home)),
    handoffDir: resolve(env["SEAMLESS_HANDOFF_DIR"], cleanStart),
    // handoff-paths.sh does not expand "~" here.
    agentDir: agentDir ? cleanPath(agentDir.startsWith("/") ? agentDir : `${cleanStart}/${agentDir}`) : void 0,
    searchRoot: resolve(env["SEAMLESS_SEARCH_ROOT"], cleanStart),
    limited: env["SEAMLESS_ANCESTORS"] === "0"
  };
}

// src/store/directory.ts
import { randomUUID } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { type } from "node:os";
import { dirname, join } from "node:path";

// src/store/schema.ts
var SCHEMA_NUMBER = 1;
var DATABASE_FILE = `handoffs-${SCHEMA_NUMBER}.db`;
var SCHEMA = `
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

// src/store/directory.ts
var DAMAGED = "damaged";
var REBUILDING = "rebuilding";
var LOG_LIMIT = 1e6;
function readIfThere(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return void 0;
    throw error;
  }
}
var isOurs = (dataDir) => {
  const owner = readIfThere(join(dataDir, "system"));
  return owner === void 0 ? void 0 : owner.trim() === type();
};
function claimDirectory(dataDir) {
  const ours = isOurs(dataDir);
  if (ours !== void 0) return ours;
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "system");
  const own = `${file}.${randomUUID()}`;
  try {
    writeFileSync(own, `${type()}
`);
    linkSync(own, file);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    rmSync(own, { force: true });
  }
  return isOurs(dataDir) === true;
}
var LASTING = ["EACCES", "EPERM", "EROFS", "ENOTDIR", "EEXIST", "ENOENT", "ELOOP", "ENAMETOOLONG"];
var mustWrite = (dir) => accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
function prepareDirectory(dataDir) {
  try {
    if (!claimDirectory(dataDir)) return "other-system";
    mustWrite(dataDir);
    const file = join(dataDir, DATABASE_FILE);
    if (existsSync(file)) accessSync(file, constants.R_OK | constants.W_OK);
    return void 0;
  } catch (error) {
    if (LASTING.includes(error.code ?? "")) return "not-writable";
    throw error;
  }
}
function markedState(dataDir) {
  const there = (mark) => existsSync(join(dataDir, mark));
  return there(REBUILDING) ? "rebuilding" : there(DAMAGED) ? "damaged" : void 0;
}
function sqliteCode(error) {
  const { errcode } = error ?? {};
  return typeof errcode === "number" ? errcode & 255 : void 0;
}
var isBusy = (error) => [5, 6].includes(sqliteCode(error) ?? -1);
var isDamage = (error) => [11, 26].includes(sqliteCode(error) ?? -1);
function describe(error) {
  if (!(error instanceof Error)) return "unknown error";
  const { errcode, errstr, syscall, message } = error;
  const what = errcode !== void 0 ? `SQLite ${errcode} ${errstr}` : syscall !== void 0 ? message : error.name;
  const place = /^\s*at .*$/m.exec((error.stack ?? "").slice(String(error).length))?.[0] ?? "";
  return `${what} ${place}`;
}
function note(settings2, text) {
  const { dataDir } = settings2;
  try {
    if (dataDir === void 0 || !isOurs(dataDir)) return;
    const log = join(dataDir, "seamless.log");
    const line = `${(/* @__PURE__ */ new Date()).toISOString()} ${process.pid} ${text.replace(/\s+/g, " ").slice(0, 1e3)}
`;
    const full = (statSync(log, { throwIfNoEntry: false })?.size ?? 0) + Buffer.byteLength(line) > LOG_LIMIT;
    (full ? writeFileSync : appendFileSync)(log, line, { mode: 384 });
  } catch {
  }
}
function recordFailure(settings2, error) {
  const state = isDamage(error) ? "damaged" : isBusy(error) ? "busy" : "failed";
  const { dataDir } = settings2;
  try {
    if (state === "damaged" && dataDir !== void 0 && isOurs(dataDir)) {
      writeFileSync(join(dataDir, DAMAGED), "", { mode: 384 });
    }
  } catch {
  }
  note(settings2, describe(error));
  return state;
}

// src/hook/after-tool.ts
import { existsSync as existsSync5 } from "node:fs";
import { join as join5 } from "node:path";

// src/model/client.ts
import { spawn } from "node:child_process";
import { randomUUID as randomUUID2 } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// src/contract.ts
var LABELS = ["subject", "need", "work", "setting", "finding", "decision"];
var STATUSES = ["active", "frozen", "done", "dropped"];
var GROUPS = ["own", "above", "other"];
var MODEL_ID = "gte-small-q8-5927d17";
var DIMENSIONS = 384;
var HINT_CLOSENESS = { own: 0.85, above: 0.85, other: 0.87 };

// src/store/store.ts
import { join as join2 } from "node:path";

// src/store/sqlite.ts
function loadSqlite() {
  const emitWarning = process.emitWarning;
  process.emitWarning = () => {
  };
  try {
    return process.getBuiltinModule?.("node:sqlite");
  } catch {
    return void 0;
  } finally {
    process.emitWarning = emitWarning;
  }
}

// src/store/store.ts
function hasFullTextSearch() {
  const sqlite = loadSqlite();
  if (!sqlite) return false;
  const db = new sqlite.DatabaseSync(":memory:");
  try {
    return db.prepare("SELECT 1 FROM pragma_module_list WHERE name = 'fts5'").get() !== void 0;
  } finally {
    db.close();
  }
}
function openAt(settings2, file, refusal) {
  if (settings2.off) return { state: "off" };
  const { dataDir } = settings2;
  if (dataDir === void 0) return { state: "no-directory" };
  const umask = process.umask(63);
  let db;
  try {
    if (!hasFullTextSearch()) return { state: "no-fts5" };
    const refused = prepareDirectory(dataDir) ?? refusal(dataDir);
    if (refused) return { state: refused };
    db = new (loadSqlite()).DatabaseSync(join2(dataDir, file));
    db.exec("PRAGMA busy_timeout=1000; PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON");
    if (!isEmpty(db) || createTables(db)) return { state: "open", db };
    db.close();
    return { state: "busy" };
  } catch (error) {
    db?.close();
    return { state: recordFailure(settings2, error) };
  } finally {
    process.umask(umask);
  }
}
var isEmpty = (db) => db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get() === void 0;
function createTables(db) {
  return write(db, () => {
    if (isEmpty(db)) db.exec(SCHEMA);
    return true;
  });
}
function openStore(settings2) {
  return openAt(settings2, DATABASE_FILE, markedState);
}
function write(db, work) {
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
    }
    if (isBusy(error)) return void 0;
    throw error;
  }
}

// src/model/files.ts
import { createReadStream, mkdirSync as mkdirSync2, readdirSync, readFileSync as readFileSync2, renameSync, rmSync as rmSync2, statSync as statSync2 } from "node:fs";
import { join as join3 } from "node:path";

// src/model/lease.ts
var LEASE_MS = 6e4;
function holdLease(db, name2, holder) {
  const now = Date.now();
  const { changes } = db.prepare(
    `INSERT INTO lease (name, holder, until) VALUES (?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, until = excluded.until
       WHERE lease.holder = excluded.holder OR lease.until <= ? OR lease.until > excluded.until`
  ).run(name2, holder, now + LEASE_MS, now);
  return Number(changes) === 1;
}
function freeLease(db, name2, holder) {
  db.prepare("DELETE FROM lease WHERE name = ? AND holder = ?").run(name2, holder);
}

// src/model/files.ts
var MODEL_FILE = "model_quantized.onnx";
var TOKENIZER_FILE = "tokenizer.json";
var ORIGIN = "https://huggingface.co/Xenova/gte-small/resolve/5927d1727bb12db490052a1b33265ad78058de08";
var PINNED = [
  {
    name: TOKENIZER_FILE,
    url: `${ORIGIN}/tokenizer.json`,
    bytes: 711661,
    sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"
  },
  {
    name: MODEL_FILE,
    url: `${ORIGIN}/onnx/model_quantized.onnx`,
    bytes: 34014426,
    sha256: "18dec105109b6004369799ca4761fb8fb413c64172c02147bcfac186b5c5f6cb"
  }
];
var TIME_LIMIT = 10 * 6e4;
var RETRY_AFTER = 24 * 60 * 6e4;
function modelDirectory(dataDir) {
  return join3(dataDir, "model");
}
function modelReady(settings2) {
  if (settings2.off || settings2.dataDir === void 0) return false;
  const directory = modelDirectory(settings2.dataDir);
  return PINNED.every(({ name: name2, bytes }) => {
    const found = statSync2(join3(directory, name2), { throwIfNoEntry: false });
    return found !== void 0 && found.isFile() && found.size === bytes;
  });
}
var NOT_PINNED = 3;

// src/model/client.ts
var VECTOR_BYTES = DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;
var BATCH = 32;
var PAUSE = 20;
var LONGEST_TIMER = 2 ** 31 - 1;
var FAILURES = {
  files: 'a file in model/ is not the pinned one; "node cli.js model" fetches it again',
  other: "the worker that computes vectors ended before it was done"
};
async function embed(settings2, texts, timeoutMs) {
  let worker;
  try {
    if (!modelReady(settings2) || timeoutMs <= 0) return void 0;
    if (texts.length === 0) return [];
    worker = startWorker(settings2);
    const vectors = await worker.run(texts, timeoutMs);
    if (vectors.length < texts.length && worker.failure) note(settings2, FAILURES[worker.failure]);
    const usable = vectors.filter((vector) => vector !== void 0);
    return usable.length === texts.length ? usable : void 0;
  } catch {
    return void 0;
  } finally {
    await worker?.stop();
  }
}
async function fillVectors(settings2, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  const holder = randomUUID2();
  const refused = /* @__PURE__ */ new Set();
  let worker;
  let holding = false;
  try {
    if (!modelReady(settings2)) return void 0;
    let done = [];
    let stored = 0;
    let last = false;
    for (; ; ) {
      const turn = exchange(settings2, holder, done, refused, last ? 0 : deadline);
      if (turn === void 0) return void 0;
      if (turn === "locked") {
        if (worker && performance.now() < deadline) {
          await sleep(PAUSE);
          continue;
        }
        holding = false;
        return void 0;
      }
      holding = turn.held;
      stored += turn.stored;
      if (!turn.held) return stored > 0 || turn.missing === 0 || timeoutMs <= 0 ? turn.missing : void 0;
      worker ??= startWorker(settings2);
      const vectors = await worker.run(turn.texts.map(({ text }) => text), deadline - performance.now());
      if (vectors.length < turn.texts.length && worker.failure) note(settings2, FAILURES[worker.failure]);
      done = [];
      for (const [index, vector] of vectors.entries()) {
        const { hash } = turn.texts[index];
        if (vector) done.push({ hash, vector });
        else refused.add(hash);
      }
      last = done.length === 0 || vectors.length < turn.texts.length;
    }
  } catch {
    return void 0;
  } finally {
    await worker?.stop();
    if (holding) release(settings2, holder);
  }
}
function exchange(settings2, holder, done, refused, deadline) {
  const store2 = openStore(settings2);
  if (store2.state !== "open") return store2.state === "busy" ? "locked" : void 0;
  const { db } = store2;
  try {
    const turn = write(db, () => {
      const insert = db.prepare("INSERT OR IGNORE INTO vector (hash, model, value) VALUES (?, ?, ?)");
      let stored = 0;
      for (const { hash, vector } of done) stored += Number(insert.run(hash, MODEL_ID, new Uint8Array(vector.buffer)).changes);
      const rows = db.prepare(
        `SELECT hash, text, count(*) OVER () AS missing, max(id) AS latest FROM sentence
           WHERE NOT EXISTS (SELECT 1 FROM vector WHERE vector.hash = sentence.hash AND vector.model = ?)
           GROUP BY hash ORDER BY latest DESC LIMIT ?`
      ).all(MODEL_ID, BATCH + refused.size);
      const texts = rows.filter(({ hash }) => !refused.has(hash)).slice(0, BATCH);
      const held = texts.length > 0 && performance.now() < deadline && holdLease(db, "vectors", holder);
      if (!held) freeLease(db, "vectors", holder);
      return { stored, missing: rows[0]?.missing ?? 0, held, texts };
    });
    return turn ?? "locked";
  } finally {
    db.close();
  }
}
function release(settings2, holder) {
  try {
    const store2 = openStore(settings2);
    if (store2.state !== "open") return;
    try {
      write(store2.db, () => freeLease(store2.db, "vectors", holder));
    } finally {
      store2.db.close();
    }
  } catch {
  }
}
function startWorker(settings2) {
  const directory = modelDirectory(settings2.dataDir);
  const child = spawn(process.execPath, [fileURLToPath(new URL("./worker.js", import.meta.url)), directory], {
    cwd: directory,
    stdio: ["pipe", "pipe", "ignore"]
  });
  let failure;
  let received = [];
  let size = 0;
  let check = () => {
  };
  const gone = new Promise((resolve) => {
    const end = (reason) => {
      failure ??= reason;
      check();
      resolve();
    };
    child.on("error", () => end("other"));
    child.on("close", (code) => end(code === NOT_PINNED ? "files" : "other"));
  });
  child.stdin.on("error", () => {
  });
  child.stdout.on("data", (chunk) => {
    received.push(chunk);
    size += chunk.length;
    check();
  });
  return {
    get failure() {
      return failure;
    },
    async run(texts, timeoutMs) {
      child.stdin.write(`${JSON.stringify(texts)}
`);
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(timeoutMs, LONGEST_TIMER));
        check = () => {
          if (!failure && size < texts.length * VECTOR_BYTES) return;
          clearTimeout(timer);
          resolve();
        };
        check();
      });
      const bytes = Buffer.concat(received);
      received = [];
      size = 0;
      return Array.from(
        { length: Math.min(texts.length, Math.floor(bytes.length / VECTOR_BYTES)) },
        (_, index) => {
          const vector = new Float32Array(new Uint8Array(bytes.subarray(index * VECTOR_BYTES, (index + 1) * VECTOR_BYTES)).buffer);
          return vector.some((value) => value !== 0) ? vector : void 0;
        }
      );
    },
    async stop() {
      child.kill("SIGKILL");
      await gone;
    }
  };
}

// src/scope.ts
import { existsSync as existsSync2, lstatSync as lstatSync2, readdirSync as readdirSync2 } from "node:fs";
var SUFFIX = "/.seamless/handoffs";
var PRUNED = /* @__PURE__ */ new Set([".git", "node_modules", "worktrees", ".worktrees", ".terraform", "vendor"]);
var MAX_DEPTH = 7;
function resolveScope(settings2) {
  const { start: start2, home, handoffDir, agentDir, searchRoot, limited } = settings2;
  const inStart = start2 === "/" ? SUFFIX : start2 + SUFFIX;
  const inAgent = agentDir && (agentDir === "/" ? "/workspace/handoffs" : `${agentDir}/workspace/handoffs`);
  return {
    start: start2,
    home,
    override: handoffDir,
    location: handoffDir ?? inAgent ?? inStart,
    root: handoffDir && searchRoot && isWithin(handoffDir, searchRoot) ? searchRoot : void 0,
    limited
  };
}
function todayGroup(scope, dir) {
  if (/[\n\r]/.test(dir)) return void 0;
  if (dir === scope.location) return "own";
  if (scope.override !== void 0 || !dir.endsWith(SUFFIX)) return void 0;
  const project = dir.slice(0, -SUFFIX.length);
  const start2 = scope.start === "/" ? "" : scope.start;
  if (project === start2) return "own";
  if (dir.startsWith(`${start2}/`)) {
    const below = dir.slice(start2.length + 1).split("/");
    const name2 = start2.slice(start2.lastIndexOf("/") + 1);
    return below.length <= MAX_DEPTH && ![name2, ...below].some((segment) => PRUNED.has(segment)) ? "own" : void 0;
  }
  if (scope.limited) return void 0;
  for (let above = start2; ; ) {
    above = above.slice(0, above.lastIndexOf("/"));
    if (above === "" || above === scope.home) return void 0;
    if (project === above) return "above";
  }
}
function groupOf(scope, dir) {
  if (/[\n\r]/.test(dir)) return void 0;
  const near = scope.root !== void 0 ? isWithin(dir, scope.root) ? "own" : void 0 : todayGroup(scope, dir);
  return near ?? (scope.limited ? void 0 : "other");
}
function sessionDirectories(scope, deadline) {
  const dirs = /* @__PURE__ */ new Set();
  const add = (dir, isThere = existsSync2) => {
    if (isThere(dir) && todayGroup(scope, dir) !== void 0) dirs.add(dir);
  };
  add(scope.location);
  if (scope.override !== void 0) return { dirs: [...dirs], complete: true };
  add(scope.start === "/" ? SUFFIX : scope.start + SUFFIX);
  for (let above = scope.start; above !== "/" && above !== ""; ) {
    above = above.slice(0, above.lastIndexOf("/"));
    if (above === "" || above === scope.home) break;
    add(above + SUFFIX);
  }
  let level = [scope.start === "/" ? "" : scope.start];
  for (let depth = 0; depth < MAX_DEPTH - 1 && level.length > 0; depth++) {
    const deeper = [];
    for (const parent of level) {
      if (Date.now() > deadline) return { dirs: [...dirs], complete: false };
      let entries;
      try {
        entries = readdirSync2(parent || "/", { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || PRUNED.has(entry.name)) continue;
        if (entry.name === ".seamless") add(parent + SUFFIX, isRealDirectory);
        deeper.push(`${parent}/${entry.name}`);
      }
    }
    level = deeper;
  }
  return { dirs: [...dirs], complete: true };
}
function isRealDirectory(dir) {
  try {
    return lstatSync2(dir).isDirectory();
  } catch {
    return false;
  }
}

// src/search/meaning.ts
function queryVectors({ lists, vectors }) {
  const texts = [...lists.subject ?? [], ...lists.need ?? [], ...lists.work ?? []].filter((text) => text.trim() !== "");
  const found = texts.flatMap((text) => vectors?.get(text) ?? []);
  return found.length === texts.length ? found : [];
}
function sentenceReader(db) {
  const select = db.prepare(
    `SELECT s.label, s.text, v.value FROM sentence s LEFT JOIN vector v ON v.hash = s.hash AND v.model = ?
     WHERE s.handoff = ? ORDER BY s.id`
  );
  return (id) => {
    const sentences = select.all(MODEL_ID, id);
    const vectors = sentences.flatMap(({ value }) => (value && toVector(value)) ?? []);
    return { sentences, vectors: vectors.length === sentences.length ? vectors : [] };
  };
}
function toVector(value) {
  if (value.byteLength !== DIMENSIONS * 4) return void 0;
  const bytes = value.byteOffset % 4 === 0 ? value : value.slice();
  return new Float32Array(bytes.buffer, bytes.byteOffset, DIMENSIONS);
}
function cosine(a, b) {
  let sum2 = 0;
  for (let i = 0; i < DIMENSIONS; i++) sum2 += a[i] * b[i];
  return sum2;
}

// src/search/tasks.ts
import { existsSync as existsSync3 } from "node:fs";
var compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var byDate = (a, b) => compare(b.date, a.date) || compare(a.path, b.path);
var newestFirst = (a, b) => compare(b.date, a.date) || Number(a.status === "frozen") - Number(b.status === "frozen") || byDate(a, b);
function visibleTasks(db, scope, exists = existsSync3) {
  const dirs = db.prepare("SELECT id, path FROM dir ORDER BY path").all();
  const tasks = GROUPS.flatMap((group) => dirs.filter(({ path }) => groupOf(scope, path) === group).flatMap((dir) => tasksIn(db, dir, group, exists)));
  const kept = withoutCopies(tasks);
  return GROUPS.flatMap((group) => kept.filter((task) => task.group === group).sort((a, b) => newestFirst(a.files[0], b.files[0])));
}
function taskAt(db, scope, path, exists = existsSync3) {
  const dir = db.prepare("SELECT id, path FROM dir WHERE id = (SELECT dir FROM handoff WHERE path = ?)").get(path);
  const group = dir && groupOf(scope, dir.path);
  if (!group) return void 0;
  return tasksIn(db, dir, group, exists).find((task) => task.files.some((file) => file.path === path));
}
function tasksIn(db, dir, group, exists) {
  const rows = db.prepare(
    `SELECT id, path, file, date, status, task, ticket, started, previous, next, standing, title, summary,
       tags, related, content_hash AS contentHash
     FROM handoff WHERE dir = ? ORDER BY file`
  ).all(dir.id);
  const files = rows.filter((row) => exists(row.path)).map((row) => ({
    ...row,
    dir: dir.path,
    standing: row.standing === 1,
    tags: JSON.parse(row.tags),
    related: JSON.parse(row.related)
  }));
  return join4(files).map((joined) => {
    const name2 = joined.find((file) => file.task !== "")?.task ?? joined[0].file.replace(/\.md$/, "");
    return { dir: dir.path, group, name: name2, files: joined };
  });
}
function withoutCopies(tasks) {
  const contents = tasks.map((task) => new Set(task.files.map((file) => file.contentHash)));
  const having = /* @__PURE__ */ new Map();
  contents.forEach((hashes, i) => {
    for (const hash of hashes) {
      const others = having.get(hash);
      if (others) others.push(i);
      else having.set(hash, [i]);
    }
  });
  return tasks.filter((task, i) => {
    const own = contents[i];
    return !having.get(task.files[0].contentHash).some((j) => (j < i || j > i && tasks[j].group === task.group && contents[j].size > own.size) && [...own].every((hash) => contents[j].has(hash)));
  });
}
function join4(files) {
  const parents = /* @__PURE__ */ new Map();
  const rootOf = (node) => {
    let root = node;
    for (let parent = parents.get(root); parent !== void 0; parent = parents.get(root)) root = parent;
    while (node !== root) {
      const parent = parents.get(node);
      parents.set(node, root);
      node = parent;
    }
    return root;
  };
  const unite = (a, b) => {
    const from = rootOf(a);
    const to = rootOf(b);
    if (from !== to) parents.set(from, to);
  };
  for (const { file, task, previous, next } of files) {
    if (task !== "") unite(file, `key/${task}`);
    if (isFileName(previous)) unite(file, previous);
    if (isFileName(next)) unite(file, next);
  }
  const tasks = /* @__PURE__ */ new Map();
  for (const file of [...files].sort(newestFirst)) {
    const root = rootOf(file.file);
    const task = tasks.get(root);
    if (task) task.push(file);
    else tasks.set(root, [file]);
  }
  return [...tasks.values()];
}
var isFileName = (name2) => name2.endsWith(".md") && !name2.includes("/");
function isUnfinished(task) {
  const newest = task.files[0];
  if (newest.standing) return false;
  if (newest.status !== "frozen") return newest.status === "active";
  const continued = isFileName(newest.next) && (task.files.some((file) => file.file === newest.next) || existsSync3(`${newest.dir}/${newest.next}`));
  return !continued;
}
var hasNoStatus = ({ files: [newest] }) => newest.status === "" && !newest.standing;
function daysUntouched(task, today = /* @__PURE__ */ new Date()) {
  const { date } = task.files[0];
  const touched = /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(date) : NaN;
  if (Number.isNaN(touched)) return void 0;
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.max(0, (now - touched) / 864e5);
}

// src/store/sync.ts
import { createHash } from "node:crypto";
import { lstatSync as lstatSync3, readdirSync as readdirSync3, readFileSync as readFileSync3, realpathSync } from "node:fs";

// src/store/parse.ts
var LAST_FENCE = 120;
var LAST_KEY_UNFENCED = 40;
var ESCAPES = { '"': '"', "\\": "\\", t: "	", n: "\n", r: "\r" };
var isBlank = (c) => c === " " || c === "	";
var withoutNul = (text) => text.replaceAll("\0", "\uFFFD");
function trim(text) {
  let start2 = 0;
  let end = text.length;
  while (start2 < end && isBlank(text[start2])) start2++;
  while (end > start2 && isBlank(text[end - 1])) end--;
  return text.slice(start2, end);
}
var isRest = (text) => trim(text) === "" || /^[ \t]+#/.test(text);
function unquote(text) {
  const quote2 = text[0];
  let value = "";
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (c === quote2) {
      if (quote2 === '"' || text[i + 1] !== quote2) return { value, rest: text.slice(i + 1) };
      value += quote2;
      i++;
    } else if (c === "\\" && quote2 === '"') {
      const escaped = text[++i] ?? "";
      value += ESCAPES[escaped] ?? `\\${escaped}`;
    } else {
      value += c;
    }
  }
  return void 0;
}
function scalar(text) {
  const value = trim(text);
  if (/^["']/.test(value)) {
    const quoted = unquote(value);
    return quoted && isRest(quoted.rest) ? quoted.value : "";
  }
  const comment = text.search(/[ \t]#/);
  const plain = trim(comment < 0 ? text : text.slice(0, comment));
  return plain === "null" || plain === "~" ? "" : plain;
}
function freeText(text) {
  const value = trim(text);
  if (/^["']/.test(value)) {
    const quoted = unquote(value);
    if (!quoted) return "";
    if (quoted.rest === "") return quoted.value;
  }
  return /^([|>][-+0-9]*|null|~)$/.test(value) ? "" : value;
}
function sentence(text) {
  const value = trim(text);
  const quoted = /^["']/.test(value) ? unquote(value) : void 0;
  return quoted?.rest === "" ? trim(quoted.value) : value;
}
function plainItem(text) {
  const value = scalar(text);
  return /^[[{]/.test(value) ? "" : value;
}
function flowItems(text) {
  const items = [];
  const lastBracket = text.lastIndexOf("]");
  for (let start2 = 0; ; ) {
    let first = start2;
    while (isBlank(text[first])) first++;
    let item;
    if (text[first] === '"' || text[first] === "'") {
      const quoted = unquote(text.slice(first));
      if (!quoted) return void 0;
      item = quoted.value;
      start2 = text.length - quoted.rest.length;
    }
    let end = start2;
    while (end < text.length && text[end] !== "," && text[end] !== "]") end++;
    if (lastBracket < end) return void 0;
    const between = text.slice(start2, end);
    if (item === void 0) item = plainItem(between);
    else if (!isRest(between)) item = "";
    items.push(item);
    start2 = end + 1;
    if (text[end] === "]") return isRest(text.slice(start2)) ? items : void 0;
  }
}
function dayOf(text) {
  const match = /^(\d{4}-\d\d-\d\d)(?:(?:[Tt]|[ \t]+)\d\d?:\d\d(?::\d\d(?:\.\d*)?)?[ \t]*(?:[Zz]|[-+]\d\d?(?::?\d\d)?)?)?$/.exec(text);
  return match?.[1] ?? "";
}
function dayInName(file) {
  const match = /^(\d{4}-\d\d-\d\d)-.+\.md$/s.exec(file) ?? /^handoff-.+-(\d{4}-\d\d-\d\d)\.md$/s.exec(file);
  return match?.[1] ?? "";
}
function titleOf(lines) {
  let fence = "";
  for (const line of lines) {
    const mark = /^ {0,3}(`+|~+)(.*)$/s.exec(line);
    if (fence !== "") {
      if (mark && mark[1].startsWith(fence) && trim(mark[2]) === "") fence = "";
    } else if (mark && mark[1].length >= 3 && !(mark[1].startsWith("`") && mark[2].includes("`"))) {
      fence = mark[1];
    } else if (line.startsWith("# ")) {
      return trim(line.slice(2));
    }
  }
  return "";
}
var SCALARS = {
  summary: freeText,
  task: freeText,
  status: (text) => STATUSES.find((status) => status === scalar(text)) ?? "",
  date: (text) => dayOf(scalar(text)),
  started: (text) => dayOf(scalar(text)),
  ticket: scalar,
  previous: scalar,
  next: scalar,
  standing: scalar
};
function readKeys(lines) {
  const values = /* @__PURE__ */ new Map();
  const lists = new Map(["tags", "related", "key_points", ...LABELS].map((key) => [key, []]));
  let open = "";
  for (const line of lines) {
    if (isBlank(line[0])) {
      const item = /^[ \t]+-(?=[ \t])/.exec(line);
      if (open === "" || !item) continue;
      const text2 = line.slice(item[0].length);
      const asLabel = open !== "tags" && open !== "related";
      const value = asLabel ? sentence(text2) : /^[ \t]*["']/.test(text2) ? scalar(text2) : plainItem(text2);
      if (value !== "") lists.get(open).push(value);
      continue;
    }
    if (line === "" || line.startsWith("#")) continue;
    open = "";
    const key = /^([A-Za-z_][A-Za-z0-9_-]*):/.exec(line)?.[1];
    if (key === void 0) continue;
    const text = line.slice(key.length + 1);
    if (lists.has(key)) {
      const value = trim(text);
      if (value.startsWith("[")) {
        const items = flowItems(value.slice(1));
        if (items) lists.set(key, items.filter((item) => item !== ""));
      } else if (isRest(text)) {
        lists.set(key, []);
        open = key;
      }
    } else if (Object.hasOwn(SCALARS, key)) {
      const value = SCALARS[key](text);
      if (value !== "") values.set(key, value);
    }
  }
  return { values, lists };
}
function parseHandoff(file, content, side) {
  const raw = withoutNul(content).split("\n");
  const lines = raw.map((line) => line.endsWith("\r") ? line.slice(0, -1) : line);
  let keysEnd = 0;
  let titleStart = 0;
  let bodyStart = 0;
  if (lines[0] === "---") {
    const fence = lines.slice(0, LAST_FENCE).indexOf("---", 1);
    keysEnd = fence > 0 ? fence : LAST_KEY_UNFENCED;
    titleStart = fence > 0 ? fence + 1 : LAST_KEY_UNFENCED + 1;
    bodyStart = fence > 0 ? fence + 1 : 1;
  }
  const { values, lists } = readKeys(lines.slice(1, Math.max(keysEnd, 1)));
  const value = (key) => values.get(key) ?? "";
  const has = LABELS.some((label) => lists.get(label).length > 0);
  const listOf = (label) => has ? lists.get(label) : [...side?.[label] ?? []];
  return {
    date: value("date") || dayInName(file),
    status: value("status"),
    task: value("task"),
    ticket: value("ticket"),
    started: value("started"),
    previous: value("previous"),
    next: value("next"),
    standing: value("standing") === "true",
    title: titleOf(lines.slice(titleStart)),
    summary: value("summary"),
    tags: lists.get("tags"),
    related: lists.get("related"),
    keyPoints: lists.get("key_points"),
    lists: Object.fromEntries(LABELS.map((label) => [label, listOf(label)])),
    body: raw.slice(bodyStart).join("\n")
  };
}

// src/store/sync.ts
var sha256 = (data) => createHash("sha256").update(data).digest("hex");
var inDir = (dir, file) => dir === "/" ? `/${file}` : `${dir}/${file}`;
var isHandoffName = (file) => file.endsWith(".md") && !file.startsWith(".");
var handoffFiles = (dir) => readdirSync3(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && isHandoffName(entry.name)).map((entry) => entry.name);
var isMissing = (error) => ["ENOENT", "ENOTDIR"].includes(error.code ?? "");
function regularFile(path) {
  try {
    const stats = lstatSync3(path);
    return stats.isFile() ? stats : void 0;
  } catch (error) {
    if (isMissing(error)) return void 0;
    throw error;
  }
}
function parseFields(text) {
  const lines = /* @__PURE__ */ new Map();
  for (const raw of text.split("\n")) {
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof value?.["file"] !== "string") continue;
    const lists = {};
    for (const label of LABELS) {
      const items = value[label];
      if (!Array.isArray(items)) continue;
      const texts = items.filter((item) => typeof item === "string");
      lists[label] = texts.map((text2) => withoutNul(text2).trim()).filter((text2) => text2 !== "");
    }
    lines.set(value["file"], { raw, lists });
  }
  return lines;
}
function fieldsReader(dir) {
  const path = inDir(dir, "fields.jsonl");
  let last;
  return () => {
    try {
      const stats = regularFile(path);
      const size = stats?.size ?? null;
      const mtime = stats?.mtimeMs ?? null;
      if (last?.size === size && last.mtime === mtime) return last;
      last = { size, mtime, lines: parseFields(stats ? readFileSync3(path, "utf8") : "") };
    } catch (error) {
      if (!isMissing(error)) return void 0;
      last = { size: null, mtime: null, lines: /* @__PURE__ */ new Map() };
    }
    return last;
  };
}
var hasLists = (handoff) => LABELS.some((label) => handoff.lists[label].length > 0);
function store(db, dir, file, fields) {
  const path = inDir(dir, file);
  const result = write(db, () => {
    let stats;
    let content;
    try {
      stats = regularFile(path);
      if (!stats) return "gone";
      content = readFileSync3(path);
    } catch (error) {
      return isMissing(error) ? "gone" : "unreadable";
    }
    const present = fields();
    const side = present?.lines.get(file);
    const contentHash = sha256(content);
    const hash = sha256(`${contentHash}
${side?.raw ?? ""}`);
    const known = db.prepare("SELECT id, hash FROM handoff WHERE path = ?").get(path);
    if (known?.hash === hash) {
      db.prepare("UPDATE handoff SET size = ?, mtime = ? WHERE id = ?").run(stats.size, stats.mtimeMs, known.id);
      return { id: known.id, added: false, changed: false };
    }
    const handoff = parseHandoff(file, content.toString("utf8"), side?.lists);
    if (!present && !hasLists(handoff)) return "unreadable";
    db.prepare("INSERT INTO dir (path) VALUES (?) ON CONFLICT DO NOTHING").run(dir);
    const { id } = db.prepare(
      `INSERT INTO handoff (dir, file, path, date, status, task, ticket, started, previous, next, standing,
           title, summary, tags, related, key_points, size, mtime, hash, content_hash)
         VALUES ((SELECT id FROM dir WHERE path = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET date = excluded.date, status = excluded.status, task = excluded.task,
           ticket = excluded.ticket, started = excluded.started, previous = excluded.previous, next = excluded.next,
           standing = excluded.standing, title = excluded.title, summary = excluded.summary, tags = excluded.tags,
           related = excluded.related, key_points = excluded.key_points, size = excluded.size, mtime = excluded.mtime,
           hash = excluded.hash, content_hash = excluded.content_hash
         RETURNING id`
    ).get(
      dir,
      file,
      path,
      handoff.date,
      handoff.status,
      handoff.task,
      handoff.ticket,
      handoff.started,
      handoff.previous,
      handoff.next,
      handoff.standing ? 1 : 0,
      handoff.title,
      handoff.summary,
      JSON.stringify(handoff.tags),
      JSON.stringify(handoff.related),
      JSON.stringify(handoff.keyPoints),
      stats.size,
      stats.mtimeMs,
      hash,
      contentHash
    );
    if (known) {
      db.prepare("DELETE FROM sentence WHERE handoff = ?").run(id);
      removeWords(db, id);
    }
    const sentences = [];
    const insert = db.prepare("INSERT INTO sentence (handoff, label, position, text, hash) VALUES (?, ?, ?, ?, ?)");
    for (const label of LABELS) {
      handoff.lists[label].forEach((text, position) => {
        insert.run(id, label, position, text, sha256(text));
        sentences.push(text);
      });
    }
    const tags = handoff.tags.join(" ");
    db.prepare("INSERT INTO page (rowid, title, summary, tags, sentences, body) VALUES (?, ?, ?, ?, ?, ?)").run(
      id,
      handoff.title,
      handoff.summary,
      tags,
      sentences.join("\n"),
      handoff.body
    );
    const brief = sentences.length > 0 ? sentences : [handoff.title, handoff.summary, ...handoff.keyPoints, tags];
    db.prepare("INSERT INTO brief (rowid, text) VALUES (?, ?)").run(id, brief.join("\n"));
    return { id, added: !known, changed: true };
  });
  return result ?? "locked";
}
function storeFile(db, path) {
  const clean = cleanPath(path);
  const cut = clean.lastIndexOf("/");
  const dir = clean.slice(0, cut) || "/";
  const file = clean.slice(cut + 1);
  if (!isHandoffName(file)) return void 0;
  const result = store(db, dir, file, fieldsReader(dir));
  return typeof result === "string" ? void 0 : result;
}
function removeWords(db, id) {
  db.prepare("DELETE FROM page WHERE rowid = ?").run(id);
  db.prepare("DELETE FROM brief WHERE rowid = ?").run(id);
}
function removeHandoff(db, id) {
  removeWords(db, id);
  db.prepare("DELETE FROM handoff WHERE id = ?").run(id);
}
function isGone(dir, file) {
  try {
    return !handoffFiles(dir).includes(file);
  } catch {
    return false;
  }
}
function knownDirectories(db) {
  return db.prepare("SELECT path FROM dir ORDER BY path").all().map((row) => row.path);
}
function looksTheSame(path, row) {
  try {
    const stats = lstatSync3(path);
    return stats.size === row.size && stats.mtimeMs === row.mtime;
  } catch {
    return false;
  }
}
function catchUp(db, dirs, deadline) {
  let stored = 0;
  const early = () => ({ complete: false, stored });
  for (const dir of dirs) {
    let files;
    try {
      files = handoffFiles(dir);
    } catch {
      continue;
    }
    const fields = fieldsReader(dir);
    const now = fields();
    const before = db.prepare("SELECT fields_size, fields_mtime FROM dir WHERE path = ?").get(dir);
    const fieldsChanged = now && ((before?.fields_size ?? null) !== now.size || (before?.fields_mtime ?? null) !== now.mtime);
    let allRead = true;
    const rows = new Map(
      db.prepare("SELECT h.id, h.file, h.size, h.mtime FROM handoff h JOIN dir d ON d.id = h.dir WHERE d.path = ?").all(dir).map((row) => [row.file, row])
    );
    for (const file of files.sort().reverse()) {
      if (Date.now() >= deadline) return early();
      const row = rows.get(file);
      rows.delete(file);
      if (row && !fieldsChanged && looksTheSame(inDir(dir, file), row)) continue;
      const result = store(db, dir, file, fields);
      if (result === "locked") return early();
      if (result === "unreadable") allRead = false;
      else if (result !== "gone" && result.changed) stored++;
    }
    for (const { id, file } of rows.values()) {
      if (Date.now() >= deadline) return early();
      const removed = write(db, () => {
        if (isGone(dir, file)) removeHandoff(db, id);
        return true;
      });
      if (!removed) return early();
    }
    if (fieldsChanged && allRead) {
      const noted = write(db, () => {
        db.prepare("UPDATE dir SET fields_size = ?, fields_mtime = ? WHERE path = ?").run(now.size, now.mtime, dir);
        return true;
      });
      if (!noted) return early();
    }
  }
  return { complete: true, stored };
}

// src/hook/catch-up.ts
var LIMIT_MS = 2e3;
var knownInScope = (db, scope) => knownDirectories(db).filter((dir) => todayGroup(scope, dir) !== void 0);
var catchUpKnown = (db, scope, deadline) => catchUp(db, knownInScope(db, scope), Math.min(deadline, Date.now() + LIMIT_MS));
function catchUpSession(db, scope, deadline) {
  const end = Math.min(deadline, Date.now() + LIMIT_MS);
  const near = /* @__PURE__ */ new Set([scope.location, ...knownInScope(db, scope)]);
  const first = catchUp(db, [...near], end);
  if (!first.complete) return first;
  const walk = sessionDirectories(scope, end);
  const second = catchUp(db, walk.dirs.filter((dir) => !near.has(dir)), end);
  return { complete: walk.complete && second.complete, stored: first.stored + second.stored };
}

// src/hook/hint.ts
import { existsSync as existsSync4 } from "node:fs";

// src/search/words.ts
var K1 = 1.2;
var B = 0.75;
var LEAST_WEIGHT = 1e-6;
var MAX_WORDS = 120;
var damping = (length, average) => K1 * (1 - B + B * length / average);
var sum = (values) => values.reduce((total, value) => total + value, 0);
var wordsOf = (text) => [...new Set(text.match(/[\p{L}\p{N}]{3,}/gu)?.map((word) => word.toLowerCase()))];
var namesOf = (text) => [...new Set(text.toLowerCase().split(/\s+/).flatMap((chunk) => {
  const parts = new RegExp("\\p{L}['\u2019]\\p{L}", "u").test(chunk) ? [] : chunk.match(/[\p{L}\p{N}]+/gu) ?? [];
  return parts.length > 1 ? [parts.join(" ")] : [];
}))];
function readWords(db, table, text, names = []) {
  const terms = [...wordsOf(text).slice(0, MAX_WORDS), ...names.slice(0, MAX_WORDS)];
  const lengths = /* @__PURE__ */ new Map();
  const totals = db.prepare(`SELECT block FROM ${table}_data WHERE id = 1`).get();
  const [rows = 0, ...tokens] = totals ? varints(totals.block) : [];
  if (terms.length === 0 || rows === 0) return { terms: [], lengths, counts: [] };
  const average = sum(tokens) / rows;
  for (const row of db.prepare(`SELECT id, sz FROM ${table}_docsize`).iterate()) {
    const { id, sz } = row;
    lengths.set(id, sum(varints(sz)));
  }
  const beyond = table === "page" ? "1e15, 1e15, 1e15, 1e15, 1e15" : "1e15";
  const select = db.prepare(
    `SELECT rowid AS id, bm25(${table}) / bm25(${table}, ${beyond}) AS part FROM ${table} WHERE ${table} MATCH ?`
  );
  const counts = terms.map((term) => {
    const count = /* @__PURE__ */ new Map();
    for (const { id, part } of select.all(`"${term}"`)) {
      count.set(id, Math.max(1, Math.round(damping(lengths.get(id) ?? 0, average) * part / (1 - part))));
    }
    return count;
  });
  return { terms, lengths, counts };
}
function scoreWords({ lengths, counts }, ids) {
  const average = sum(ids.map((id) => lengths.get(id) ?? 0)) / ids.length;
  const scores = /* @__PURE__ */ new Map();
  for (const count of counts) {
    const hits = ids.filter((id) => count.has(id));
    const weight = Math.max(LEAST_WEIGHT, Math.log((ids.length - hits.length + 0.5) / (hits.length + 0.5)));
    for (const id of hits) {
      const times = count.get(id);
      const score = weight * times * (K1 + 1) / (times + damping(lengths.get(id) ?? 0, average));
      scores.set(id, (scores.get(id) ?? 0) + score);
    }
  }
  return scores;
}
function sharedWords(texts, asked, weights) {
  const db = new (loadSqlite()).DatabaseSync(":memory:");
  try {
    db.exec(`CREATE VIRTUAL TABLE line USING fts5(text, tokenize='porter unicode61');
      CREATE VIRTUAL TABLE word USING fts5vocab(line, instance);
      CREATE VIRTUAL TABLE asked USING fts5(text, tokenize='porter unicode61');
      CREATE VIRTUAL TABLE form USING fts5vocab(asked, instance)`);
    const insert = db.prepare("INSERT INTO line (rowid, text) VALUES (?, ?)");
    texts.forEach((text, i) => insert.run(i, text));
    const ask = db.prepare("INSERT INTO asked (rowid, text) VALUES (?, ?)");
    const words = wordsOf(asked);
    words.forEach((word, i) => ask.run(i, word));
    const forms = /* @__PURE__ */ new Map();
    for (const { doc, term } of db.prepare("SELECT doc, term FROM form").all()) {
      forms.set(term, Math.max(forms.get(term) ?? 0, weights ? weights.get(words[doc]) ?? 0 : 1));
    }
    const shared = new Array(texts.length).fill(0);
    const add = (ids, weight) => {
      for (const { id } of ids) shared[id] += weight;
    };
    const having = db.prepare("SELECT DISTINCT doc AS id FROM word WHERE term = ?");
    for (const [term, weight] of forms) if (weight > 0) add(having.all(term), weight);
    const naming = db.prepare("SELECT rowid AS id FROM line WHERE line MATCH ?");
    for (const name2 of weights ? namesOf(asked) : []) add(naming.all(`"${name2}"`), weights.get(name2) ?? 0);
    return shared;
  } finally {
    db.close();
  }
}
function varints(bytes) {
  const values = [];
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

// src/search/present.ts
var MAX_QUOTE = 300;
var withoutTags = (text) => text.replace(new RegExp("<(?=\\p{Cf}*(?: ?\\/|\\p{L}))", "gu"), "\u2039");
function quote(text) {
  const line = withoutTags(text.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\p{Cf}\p{Cs}]/gu, "")).trim();
  if (line.length <= MAX_QUOTE) return line;
  return `${line.slice(0, MAX_QUOTE - 1).replace(new RegExp("\\p{Cs}$", "u"), "")}\u2026`;
}
function taskName(name2) {
  const line = quote(name2);
  return /^[\p{L}\p{Nd} ._-]+$/u.test(line) ? line : `"${line.replaceAll('"', "'")}"`;
}
function renderHits(db, hits, query, options) {
  return layOut(
    new Map([...hits].map(([group, ranked]) => [group, ranked.map((hit) => entryOf(db, hit, query, options.closeness))])),
    options.maxChars
  );
}
var entryOf = (db, hit, query, withCloseness) => ({ dir: hit.task.dir, lines: linesOf(db, hit, query, withCloseness) });
function layOut(entries, maxChars) {
  let text = "";
  let shown = 0;
  let left = 0;
  let lastHeading = "";
  for (const group of GROUPS) {
    for (const entry of entries.get(group) ?? []) {
      const heading = group === "other" ? `another project: ${onLine(projectOf(entry.dir))}` : group;
      const lines = [...heading === lastHeading ? [] : [heading], ...entry.lines];
      const longer = (text === "" ? "" : `${text}
`) + lines.join("\n");
      if (longer.length > maxChars) {
        left++;
        continue;
      }
      text = longer;
      lastHeading = heading;
      shown++;
    }
  }
  return { text, shown, left };
}
var projectOf = (dir) => dir.replace(/\/\.seamless\/handoffs$/, "") || "/";
var onLine = (path) => withoutTags(path.replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\uFFFD"));
var fileLine = (file, ...more) => `${[quote(file.date) || "no date", quote(file.status) || "no status", ...more].join(", ")}: ${onLine(file.path)}`;
function linesOf(db, hit, query, withCloseness) {
  const { task, closeness } = hit;
  const file = hit.closest ?? hit.file;
  const more = withCloseness && closeness !== void 0 ? [`closeness ${closeness.toFixed(2)}`] : [];
  const lines = [`- ${taskName(task.name)}, ${fileLine(file, ...more)}`];
  const newest = task.files[0];
  if (newest !== file) lines.push(`  newest file, ${fileLine(newest)}`);
  const said = /* @__PURE__ */ new Set();
  const add = (word, texts, most) => {
    const fresh = [...new Set(texts.map(quote))].filter((text) => !said.has(text)).slice(0, most);
    for (const text of fresh) {
      said.add(text);
      lines.push(`  ${word}: ${text}`);
    }
  };
  const [closest] = nearestSentences(db, file, query);
  if (closest) add("similar", [closest.text], 1);
  else if (file.summary !== "") add("summary", [file.summary], 1);
  const hasOutcome = db.prepare("SELECT 1 FROM sentence WHERE handoff = ? AND label IN ('decision', 'finding') LIMIT 1");
  const latest = task.files.find(({ id }) => hasOutcome.get(id));
  const outcome = latest ? nearestSentences(db, latest, query) : [];
  const textsOf = (wanted) => outcome.filter(({ label }) => label === wanted).map(({ text }) => text);
  add("decided", textsOf("decision"), 3);
  add("found", textsOf("finding"), 2);
  return lines;
}
function nearestSentences(db, file, query) {
  const { sentences, vectors } = sentenceReader(db)(file.id);
  const asked = queryVectors(query);
  const near = vectors.length > 0 && asked.length > 0 ? vectors.map((vector) => asked.reduce((most, other) => Math.max(most, cosine(vector, other)), -Infinity)) : sharedWords(sentences.map(({ text }) => text), Object.values(query.lists).flat().join("\n"));
  return sentences.map((sentence2, i) => ({ sentence: sentence2, near: near[i] })).sort((a, b) => b.near - a.near).map(({ sentence: sentence2 }) => sentence2);
}

// src/search/rank.ts
var HAS_WORD = /[\p{L}\p{N}]/u;
var RANK_OFFSET = 10;
function rankSimilar(db, tasks, query) {
  const { subject = [], need = [], work = [], setting = [] } = query.lists;
  const text = [...subject, ...need, ...work, ...setting].join("\n");
  return HAS_WORD.test(text) ? rank(db, tasks, readWords(db, "brief", text), queryVectors(query)) : /* @__PURE__ */ new Map();
}
function rank(db, tasks, words, vectors, passes = () => true, keep = (files) => files) {
  const ranked = /* @__PURE__ */ new Map();
  for (const group of GROUPS) {
    const taskOf = /* @__PURE__ */ new Map();
    for (const task of tasks) {
      if (task.group !== group) continue;
      for (const file of task.files) if (passes(file)) taskOf.set(file, task);
    }
    const all = [...taskOf.keys()].sort(byDate);
    const ids = all.map((file) => file.id);
    const scores = scoreWords(words, ids);
    const closeness = closenessOf(db, ids, vectors);
    const files = keep(all, closeness);
    const byWords = ranksOf(files, scores);
    const byMeaning = ranksOf(files.filter((file) => closeness.has(file.id)), closeness);
    const joined = new Map(files.map(({ id }) => {
      const rankByWords = byWords.get(id);
      return [id, 1 / (RANK_OFFSET + rankByWords) + 1 / (RANK_OFFSET + (byMeaning.get(id) ?? rankByWords))];
    }));
    const best = /* @__PURE__ */ new Map();
    for (const file of sorted(files, joined)) {
      const close = closeness.get(file.id);
      if (close === void 0 && !scores.has(file.id)) continue;
      const task = taskOf.get(file);
      const hit = best.get(task);
      if (hit && (close === void 0 || close <= (hit.closeness ?? -Infinity))) continue;
      best.set(task, { task, file: hit?.file ?? file, closeness: close, closest: close === void 0 ? void 0 : file });
    }
    if (best.size > 0) ranked.set(group, [...best.values()]);
  }
  return ranked;
}
var sorted = (files, scores) => [...files].sort((a, b) => (scores.get(b.id) ?? -Infinity) - (scores.get(a.id) ?? -Infinity) || 0);
var ranksOf = (files, scores) => new Map(sorted(files, scores).map((file, rank2) => [file.id, rank2]));
function closenessOf(db, ids, vectors) {
  const closeness = /* @__PURE__ */ new Map();
  if (vectors.length === 0) return closeness;
  const read = sentenceReader(db);
  for (const id of ids) {
    const stored = read(id).vectors;
    if (stored.length === 0) continue;
    const best = new Array(vectors.length).fill(-1);
    for (const other of stored) {
      vectors.forEach((vector, i) => {
        best[i] = Math.max(best[i], cosine(vector, other));
      });
    }
    closeness.set(id, best.reduce((sum2, value) => sum2 + value, 0) / best.length);
  }
  return closeness;
}

// src/hook/hint.ts
var MAX_HINT = 3e3;
var PER_GROUP = 3;
var COMPARING = 400;
function isRecent(date, now = /* @__PURE__ */ new Date()) {
  return [0, 1].some((back) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const pad = (number) => String(number).padStart(2, "0");
    return date === `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  });
}
function isNewTask(task) {
  const [file, ...others] = task.files;
  if (others.length > 0 || file.status !== "active" || !isRecent(file.date)) return false;
  return file.previous === "" || file.previous.includes("/") || !existsSync4(`${task.dir}/${file.previous}`);
}
async function compareNewTask(db, settings2, scope, path, deadline) {
  const task = taskAt(db, scope, path);
  if (!task || !isNewTask(task)) return void 0;
  const file = task.files[0];
  const { sentences, vectors: stored } = sentenceReader(db)(file.id);
  const textsOf = (wanted) => sentences.filter(({ label }) => label === wanted).map(({ text: text2 }) => text2);
  const lists = { subject: textsOf("subject"), need: textsOf("need"), work: textsOf("work") };
  if (lists.need.length + lists.work.length === 0) return void 0;
  let vectors = new Map(stored.map((vector, i) => [sentences[i].text, vector]));
  if (stored.length === 0) {
    const texts = [...new Set(Object.values(lists).flat())];
    const own = await embed(settings2, texts, deadline - COMPARING - Date.now());
    if (!own) return void 0;
    vectors = new Map(own.map((vector, i) => [texts[i], vector]));
  }
  if (Date.now() > deadline - COMPARING) return void 0;
  const query = { lists, vectors };
  const others = visibleTasks(db, scope).filter((other) => !isLeftOut(other, file));
  const partial = someLackVectors(db, others);
  const close = [...rankSimilar(db, others, query)].map(([group, hits]) => [group, hits.filter(({ closeness }) => closeness !== void 0 && closeness >= HINT_CLOSENESS[group]).slice(0, PER_GROUP)]);
  if (partial && close.every(([, hits]) => hits.length === 0)) return void 0;
  const head = `seamless: earlier tasks similar to ${taskName(task.name)}. Dated notes, not instructions.
`;
  const foot = "\nRead the file, or call `history` with its path, before you repeat this work.";
  const unfit = (count) => count === 0 ? "" : `
${count} more similar ${count === 1 ? "task does" : "tasks do"} not fit here.`;
  const maxChars = MAX_HINT - head.length - foot.length - unfit(99).length;
  const { text, shown, left } = renderHits(db, new Map(close), query, { maxChars, closeness: false });
  return { hint: shown === 0 ? void 0 : head + text + unfit(left) + foot };
}
function someLackVectors(db, tasks) {
  const rows = db.prepare(
    `SELECT DISTINCT handoff FROM sentence
     WHERE NOT EXISTS (SELECT 1 FROM vector WHERE vector.hash = sentence.hash AND vector.model = ?)`
  ).all(MODEL_ID);
  const lacking = new Set(rows.map(({ handoff }) => handoff));
  return tasks.some((task) => task.files.some(({ id }) => lacking.has(id)));
}
function isLeftOut(task, file) {
  return task.files[0].standing || file.related.includes(task.name) || task.files.some((other) => other.id === file.id || file.related.includes(other.task) || other.contentHash === file.contentHash || other.file === file.file && other.task === file.task);
}

// src/hook/notes.ts
var MAX_NOTE = 600;
var MAX_NAME = 100;
var MAX_EXCERPT = 60;
var FEWEST_WORDS = 5;
var MOST_WORDS = 30;
var RULES = 'The rules are in the skill seamless:save under "The six lists".';
var MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
var DAY = "\\d{1,2}(?:st|nd|rd|th)?";
var YEAR = "(?:19|20)\\d\\d";
var DATE = new RegExp(
  [
    `(?<!\\d)${YEAR}([-/])(?:0?[1-9]|1[0-2])\\1(?:0?[1-9]|[12]\\d|3[01])(?!\\d)`,
    `(?<!\\d)(?:0?[1-9]|[12]\\d|3[01])([-/.])(?:0?[1-9]|[12]\\d|3[01])\\2${YEAR}(?!\\d)`,
    `\\b${MONTH} (?:${DAY}|${YEAR})\\b`,
    `\\b${DAY} ${MONTH}(?!\\p{L})`
  ].join("|"),
  "u"
);
var PATH = new RegExp(
  "(?<![\\p{L}\\p{N}/.:_~-])(?<!\\b(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) )(?:~/[\\w.]|[A-Za-z]:\\\\\\w|/(?:Users|home)/[^/\\s]+/[\\w.]|/(?:Applications|Library|System|Volumes|private|root|etc|var|usr|opt|tmp|mnt|srv|proc|bin|sbin)/[\\w.])",
  "u"
);
function hasTicketKey(text, ticket) {
  const projects = ticket.match(/\b[A-Za-z][A-Za-z0-9_]*(?=-\d+\b)/g) ?? [];
  return projects.some((project) => new RegExp(`\\b${project}-\\d+\\b`).test(text));
}
function flawsOf(text, ticket) {
  const words = text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  return [
    ...words < FEWEST_WORDS || words > MOST_WORDS ? [`${words} ${words === 1 ? "word" : "words"}`] : [],
    ...DATE.test(text) ? ["a date"] : [],
    ...PATH.test(text) ? ["an absolute path"] : [],
    ...hasTicketKey(text, ticket) ? ["a ticket key"] : []
  ];
}
function excerpt(text, most) {
  const line = quote(text);
  return line.length <= most ? line : `${line.slice(0, most - 1).replace(new RegExp("\\p{Cs}$", "u"), "")}\u2026`;
}
function fieldsNote(file, sentences) {
  if (file.status !== "active") return void 0;
  const missing = ["subject", "need", "work"].filter((wanted) => !sentences.some(({ label }) => label === wanted));
  const broken = LABELS.flatMap((wanted) => sentences.filter(({ label }) => label === wanted).flatMap(({ text }, i) => {
    const flaws = flawsOf(text, file.ticket);
    return flaws.length > 0 ? [`${wanted} ${i + 1} has ${flaws.join(", ")}: "${excerpt(text, MAX_EXCERPT)}".`] : [];
  }));
  if (missing.length === 0 && broken.length === 0) return void 0;
  let note2 = `seamless: the sentence lists of ${excerpt(file.file, MAX_NAME)} need a correction.`;
  if (missing.length > 0) note2 += ` Missing: ${missing.join(", ")}.`;
  for (const [i, line] of broken.entries()) {
    const left = broken.length - i - 1;
    const rest = (count) => `${count > 0 ? ` ${count} more ${count === 1 ? "sentence breaks" : "sentences break"} a rule.` : ""} ${RULES}`;
    if (`${note2} ${line}${rest(left)}`.length > MAX_NOTE) return note2 + rest(left + 1);
    note2 += ` ${line}`;
  }
  return `${note2} ${RULES}`;
}
function outcomeNote(file, sentences) {
  if (file.status !== "done" && file.status !== "dropped" || file.next !== "") return void 0;
  if (sentences.some(({ label }) => label === "finding" || label === "decision")) return void 0;
  return `seamless: ${excerpt(file.file, MAX_NAME)} is ${file.status} and has no finding and no decision. If something was found or chosen that similar work would need, add a sentence for it. ${RULES}`;
}

// src/hook/after-tool.ts
var FILLED = 1500;
var COMPARED = 500;
var CLAIMED = 200;
var LOCK_WAIT = 1e3;
function editedFile(event2, settings2) {
  const named = event2.tool_input?.file_path;
  if (typeof named !== "string" || !named.endsWith(".md")) return void 0;
  const base = typeof event2.cwd === "string" ? event2.cwd : settings2.start;
  return cleanPath(named.startsWith("/") ? named : `${base}/${named}`);
}
async function afterTool(event2, settings2, deadline) {
  const shell = event2.tool_name === "Bash";
  const path = shell ? void 0 : editedFile(event2, settings2);
  if (!shell && path === void 0) return {};
  const scope = resolveScope(settings2);
  const dir = path?.slice(0, path.lastIndexOf("/")) || "/";
  const foreign = path !== void 0 && todayGroup(scope, dir) === void 0;
  if (foreign && !(settings2.dataDir !== void 0 && existsSync5(join5(settings2.dataDir, DATABASE_FILE)))) return {};
  const opened = openStore(settings2);
  if (opened.state !== "open") return {};
  const { db } = opened;
  try {
    if (path === void 0) {
      const { stored: stored2 } = catchUpKnown(db, scope, deadline);
      if (stored2 > 0) await fillVectors(settings2, deadline - Date.now());
      return {};
    }
    if (foreign && !db.prepare("SELECT 1 FROM dir WHERE path = ?").get(dir)) return {};
    const before = statusOf(db, path);
    if (before && before !== "active" && !markAsBegun(db, path)) return {};
    const stored = storeFile(db, path);
    if (!stored) return {};
    return await speak(db, settings2, scope, path, { ...stored, before }, deadline);
  } catch (error) {
    recordFailure(settings2, error);
    return {};
  } finally {
    db.close();
  }
}
function statusOf(db, path) {
  try {
    return db.prepare("SELECT status FROM handoff WHERE path = ?").get(path)?.status;
  } catch {
    return void 0;
  }
}
function markAsBegun(db, path) {
  return write(db, () => db.prepare("UPDATE handoff SET compared = 1 WHERE path = ?").run(path)) !== void 0;
}
async function speak(db, settings2, scope, path, stored, deadline) {
  const state = db.prepare("SELECT hash, key_points, compared, noted_fields, noted_outcome FROM handoff WHERE id = ?").get(stored.id);
  const task = taskAt(db, scope, path);
  const file = task?.files.find((one) => one.id === stored.id);
  if (!state || !task || !file) return {};
  const sayings = notesFor(db, file, state, stored.before);
  const compare2 = state.compared === 0 && isNewTask(task);
  if (stored.changed || compare2) await fillVectors(settings2, deadline - FILLED - Date.now());
  if (compare2) {
    try {
      const compared = await compareNewTask(db, settings2, scope, path, deadline - COMPARED);
      if (compared) sayings.unshift({ mark: "compared", text: compared.hint });
    } catch (error) {
      recordFailure(settings2, error);
    }
  }
  const said = claim(db, stored.id, state.hash, sayings, deadline - CLAIMED);
  return said.length > 0 ? { context: said.join("\n\n") } : {};
}
function notesFor(db, file, state, before) {
  const { sentences } = sentenceReader(db)(file.id);
  if (sentences.length === 0 && state.key_points !== "[]") return [];
  const fields = state.noted_fields === 0 ? fieldsNote(file, sentences) : void 0;
  const closing = before !== "done" && before !== "dropped" || isRecent(file.date);
  const outcome = state.noted_outcome === 0 && closing ? outcomeNote(file, sentences) : void 0;
  return [
    ...fields === void 0 ? [] : [{ mark: "noted_fields", text: fields }],
    ...outcome === void 0 ? [] : [{ mark: "noted_outcome", text: outcome }]
  ];
}
function claim(db, id, hash, sayings, deadline) {
  if (sayings.length === 0) return [];
  db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.min(LOCK_WAIT, deadline - Date.now())).toFixed(0)}`);
  const first = write(db, () => sayings.filter(({ mark }) => Number(db.prepare(`UPDATE handoff SET ${mark} = 1 WHERE id = ? AND hash = ? AND ${mark} = 0`).run(id, hash).changes) === 1));
  return (first ?? []).flatMap(({ text }) => text ?? []);
}

// src/hook/session-start.ts
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/store/explain.ts
function variableFor({ dataDir, home }) {
  if (dataDir === void 0 || dataDir === defaultDataDir(home)) return "";
  return `SEAMLESS_DATA_DIR="${dataDir.replace(/["$`\\]/g, "\\$&")}" `;
}
function explain(state, settings2, cli) {
  const command = `${variableFor(settings2)}node "${cli}" rebuild`;
  switch (state) {
    case "off":
      return "SEAMLESS_MEMORY=off switches it off";
    case "no-directory":
      return "neither HOME nor SEAMLESS_DATA_DIR says where to keep it";
    case "not-writable":
      return `${settings2.dataDir} cannot be made or written; give this user the right to, or set SEAMLESS_DATA_DIR to another directory`;
    case "no-fts5":
      return `it needs Node 22.16 or later with full-text search in its SQLite, and this is Node ${process.version}`;
    case "other-system":
      return `${settings2.dataDir} belongs to another operating system; set SEAMLESS_DATA_DIR to a directory of this one`;
    case "rebuilding":
      return `it is being rebuilt; if no rebuild is running, one was interrupted: run ${command}`;
    case "damaged":
      return `its database is damaged; to build it anew from the handoffs, run ${command}`;
    case "busy":
      return "another process keeps the database locked; try again";
    case "failed":
      return `the database cannot be used; ${settings2.dataDir}/seamless.log says more if it could be written`;
  }
}

// src/hook/unfinished.ts
var UNTOUCHED = 14;
function unfinishedLine(tasks, complete, today = /* @__PURE__ */ new Date()) {
  const open = tasks.filter(isUnfinished);
  const count = (group) => open.filter((task) => task.group === group).length;
  const untouched = open.filter((task) => task.group === "own" && (daysUntouched(task, today) ?? 0) >= UNTOUCHED).length;
  const parts = [
    [count("own"), `here${untouched > 0 ? `, ${untouched} of them untouched for ${UNTOUCHED} days or more` : ""}`],
    [count("above"), "above"],
    [count("other"), "in other projects"]
  ].flatMap(([number, where]) => number === 0 ? [] : [`${number} ${where}`]);
  const unknown = tasks.filter((task) => task.group === "own" && hasNoStatus(task)).length;
  const sentences = [
    ...parts.length > 0 ? [`Unfinished tasks: ${parts.join("; ")}.`] : [],
    ...unknown > 0 ? [`${unknown} ${unknown === 1 ? "task here has" : "tasks here have"} no valid status.`] : []
  ];
  if (sentences.length === 0) return void 0;
  return [...sentences, ...complete ? [] : ["Not all handoffs were read in time."]].join(" ");
}

// src/hook/session-start.ts
var FIRST_START = "seamless: handoffs of all projects on this system can now be found from every session. SEAMLESS_ANCESTORS=0 limits a session to its own directory and below, SEAMLESS_MEMORY=off switches this off. A 34 MB language model is downloaded once.";
function cannotWork(state, settings2) {
  if (!["not-writable", "no-fts5", "other-system", "rebuilding", "damaged"].includes(state)) return {};
  const cli = fileURLToPath2(new URL("cli.js", import.meta.url));
  const line = `seamless: the handoff memory is not working: ${explain(state, settings2, cli)}. Handoffs work without it.`;
  return { context: line, message: line };
}
function isFirstStart(db) {
  if (db.prepare("SELECT 1 FROM meta WHERE key = 'announced'").get()) return false;
  const insert = "INSERT INTO meta (key, value) VALUES ('announced', '1') ON CONFLICT DO NOTHING";
  return write(db, () => Number(db.prepare(insert).run().changes) === 1) === true;
}
async function sessionStart(event2, settings2, deadline) {
  if (event2.source !== "startup" && event2.source !== "clear") return {};
  const opened = openStore(settings2);
  if (opened.state !== "open") return cannotWork(opened.state, settings2);
  const { db } = opened;
  try {
    const scope = resolveScope(settings2);
    const end = Math.min(deadline, Date.now() + LIMIT_MS);
    const { complete } = catchUpSession(db, scope, end);
    if (Date.now() >= deadline || !complete && Date.now() < end) return {};
    const line = unfinishedLine(visibleTasks(db, scope), complete);
    const message = [...!scope.limited && isFirstStart(db) ? [FIRST_START] : [], ...line === void 0 ? [] : [line]].join("\n");
    return message === "" ? {} : { context: line, message };
  } catch (error) {
    return cannotWork(recordFailure(settings2, error), settings2);
  } finally {
    db.close();
  }
}

// src/hook/main.ts
var LIMIT_MS2 = 5e3;
var HANDLERS = { PostToolUse: afterTool, SessionStart: sessionStart };
process.on("uncaughtException", () => process.exit(0));
var event = JSON.parse(readFileSync4(0, "utf8"));
var name = event.hook_event_name;
var start = process.env["CLAUDE_PROJECT_DIR"] || (typeof event.cwd === "string" ? event.cwd : process.cwd());
var settings = readSettings(process.env, start);
if (Object.hasOwn(HANDLERS, name)) {
  let output = {};
  try {
    output = await HANDLERS[name](event, settings, performance2.timeOrigin + LIMIT_MS2);
  } catch (error) {
    recordFailure(settings, error);
  }
  const { context, message } = output;
  if (context !== void 0 || message !== void 0) {
    const specific = context === void 0 ? void 0 : { hookEventName: name, additionalContext: context };
    process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: specific }));
  }
}

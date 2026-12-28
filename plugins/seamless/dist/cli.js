// src/cli/main.ts
import { accessSync as accessSync2, constants as constants2, existsSync as existsSync4, readFileSync as readFileSync5, statSync as statSync3 } from "node:fs";
import { join as join5 } from "node:path";
import { fileURLToPath } from "node:url";

// src/contract.ts
var LABELS = ["subject", "need", "work", "setting", "finding", "decision"];
var STATUSES = ["active", "frozen", "done", "dropped"];
var MODEL_ID = "gte-small-q8-5927d17";

// src/model/files.ts
import { createHash, randomUUID as randomUUID2 } from "node:crypto";
import { createReadStream, mkdirSync as mkdirSync2, readdirSync, readFileSync as readFileSync2, renameSync, rmSync as rmSync2, statSync as statSync2 } from "node:fs";
import { open } from "node:fs/promises";
import { join as join3 } from "node:path";
import { pipeline } from "node:stream/promises";

// src/store/store.ts
import { join as join2 } from "node:path";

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
function obstacle(dataDir) {
  try {
    if (isOurs(dataDir) === false) return "other-system";
    let nearest = dataDir;
    while (!lstatSync(nearest, { throwIfNoEntry: false })) nearest = dirname(nearest);
    if (!statSync(nearest).isDirectory()) return "not-writable";
    mustWrite(nearest);
  } catch {
    return "not-writable";
  }
  return markedState(dataDir);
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

// src/model/lease.ts
var LEASE_MS = 6e4;
function holdLease(db, name, holder) {
  const now = Date.now();
  const { changes } = db.prepare(
    `INSERT INTO lease (name, holder, until) VALUES (?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, until = excluded.until
       WHERE lease.holder = excluded.holder OR lease.until <= ? OR lease.until > excluded.until`
  ).run(name, holder, now + LEASE_MS, now);
  return Number(changes) === 1;
}
function freeLease(db, name, holder) {
  db.prepare("DELETE FROM lease WHERE name = ? AND holder = ?").run(name, holder);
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
var PARTIAL = ".part";
var LEFTOVER = /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.part$/;
function modelDirectory(dataDir) {
  return join3(dataDir, "model");
}
function modelReady(settings2) {
  if (settings2.off || settings2.dataDir === void 0) return false;
  const directory = modelDirectory(settings2.dataDir);
  return PINNED.every(({ name, bytes }) => {
    const found = statSync2(join3(directory, name), { throwIfNoEntry: false });
    return found !== void 0 && found.isFile() && found.size === bytes;
  });
}
function downloadModel(settings2, options = {}) {
  return download(settings2, PINNED, TIME_LIMIT, options.force === true);
}
async function download(settings2, files, timeLimit, force) {
  if (settings2.off || settings2.dataDir === void 0) return "failed";
  const directory = modelDirectory(settings2.dataDir);
  const holder = randomUUID2();
  let renewal;
  try {
    if ((await missing(directory, files)).length === 0) return "ready";
    const claim = inStore(settings2, (db) => {
      const failed = Date.now() - Number(value(db, "model_attempt") ?? 0);
      if (!force && failed >= 0 && failed < RETRY_AFTER) return false;
      return holdLease(db, "model", holder);
    });
    if (claim !== true) return claim === void 0 ? "failed" : "later";
    renewal = setInterval(() => {
      try {
        inStore(settings2, (db) => holdLease(db, "model", holder));
      } catch {
      }
    }, LEASE_MS / 3);
  } catch {
    return "failed";
  }
  const partial = (file) => join3(directory, `${file.name}.${holder}${PARTIAL}`);
  let done = false;
  try {
    mkdirSync2(directory, { recursive: true, mode: 448 });
    removeLeftovers(directory, files);
    const wanted = await missing(directory, files);
    const signal = AbortSignal.timeout(timeLimit);
    for (const file of wanted) await fetchFile(file, partial(file), signal);
    for (const file of wanted) renameSync(partial(file), join3(directory, file.name));
    done = true;
  } catch {
  }
  clearInterval(renewal);
  for (const file of files) {
    try {
      rmSync2(partial(file), { force: true });
    } catch {
    }
  }
  try {
    inStore(settings2, (db) => {
      if (done) {
        setValue(db, "model", MODEL_ID);
        db.prepare("DELETE FROM meta WHERE key = 'model_attempt'").run();
      } else {
        setValue(db, "model_attempt", String(Date.now()));
      }
      freeLease(db, "model", holder);
    });
  } catch {
  }
  return done ? "ready" : "failed";
}
async function missing(directory, files) {
  const result = [];
  for (const file of files) if (!await isWhole(join3(directory, file.name), file)) result.push(file);
  return result;
}
async function isWhole(path, file) {
  try {
    const found = statSync2(path);
    if (!found.isFile() || found.size !== file.bytes) return false;
    const hash = createHash("sha256");
    await pipeline(createReadStream(path), hash);
    return hash.digest("hex") === file.sha256;
  } catch {
    return false;
  }
}
async function fetchFile(file, target, signal) {
  const response = await fetch(file.url, { signal });
  try {
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    await store(response.body, file, target, signal);
  } catch (error) {
    await response.body?.cancel().catch(() => {
    });
    throw error;
  }
}
async function store(body, file, target, signal) {
  const hash = createHash("sha256");
  let size = 0;
  const output = await open(target, "wx", 384);
  try {
    await pipeline(
      body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > file.bytes) throw new Error("too large");
          hash.update(chunk);
          yield chunk;
        }
      },
      output.createWriteStream({ flush: true }),
      { signal }
    );
  } finally {
    await output.close();
  }
  if (size !== file.bytes || hash.digest("hex") !== file.sha256) throw new Error("not the pinned file");
}
function removeLeftovers(directory, files) {
  try {
    for (const name of readdirSync(directory)) {
      const own = files.some((file) => name.startsWith(`${file.name}.`) && LEFTOVER.test(name.slice(file.name.length)));
      if (own) rmSync2(join3(directory, name), { force: true });
    }
  } catch {
  }
}
function inStore(settings2, work) {
  const store3 = openStore(settings2);
  if (store3.state !== "open") return store3.state === "busy" || store3.state === "rebuilding" ? false : void 0;
  try {
    return write(store3.db, () => work(store3.db)) ?? false;
  } finally {
    store3.db.close();
  }
}
function value(db, key) {
  return db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
}
function setValue(db, key, text) {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, text);
}

// src/scope.ts
import { existsSync as existsSync2, readdirSync as readdirSync2 } from "node:fs";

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
function readSettings(env, start) {
  const home = env["HOME"] ?? "";
  const cleanStart = cleanPath(start.startsWith("/") ? start : `${process.cwd()}/${start}`);
  const resolve = (value2, base) => {
    if (!value2) return void 0;
    if (value2.startsWith("/")) return cleanPath(value2);
    if (value2 === "~" || value2.startsWith("~/")) return cleanPath(home + value2.slice(1));
    return cleanPath(`${base}/${value2}`);
  };
  const agentDir = env["AGENT_WORKING_DIR"];
  return {
    off: env["SEAMLESS_MEMORY"] === "off",
    home: cleanPath(home),
    start: cleanStart,
    dataDir: resolve(env["SEAMLESS_DATA_DIR"], home) ?? (home === "" ? void 0 : cleanPath(`${home}/.local/share/seamless`)),
    handoffDir: resolve(env["SEAMLESS_HANDOFF_DIR"], cleanStart),
    // handoff-paths.sh does not expand "~" here.
    agentDir: agentDir ? cleanPath(agentDir.startsWith("/") ? agentDir : `${cleanStart}/${agentDir}`) : void 0,
    searchRoot: resolve(env["SEAMLESS_SEARCH_ROOT"], cleanStart),
    limited: env["SEAMLESS_ANCESTORS"] === "0"
  };
}

// src/scope.ts
var SUFFIX = "/.seamless/handoffs";
var PRUNED = /* @__PURE__ */ new Set([".git", "node_modules", "worktrees", ".worktrees", ".terraform", "vendor"]);
var MAX_DEPTH = 7;
function resolveScope(settings2) {
  const { start, home, handoffDir, agentDir, searchRoot, limited } = settings2;
  const inStart = start === "/" ? SUFFIX : start + SUFFIX;
  const inAgent = agentDir && (agentDir === "/" ? "/workspace/handoffs" : `${agentDir}/workspace/handoffs`);
  return {
    start,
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
  const start = scope.start === "/" ? "" : scope.start;
  if (project === start) return "own";
  if (dir.startsWith(`${start}/`)) {
    const below = dir.slice(start.length + 1).split("/");
    const name = start.slice(start.lastIndexOf("/") + 1);
    return below.length <= MAX_DEPTH && ![name, ...below].some((segment) => PRUNED.has(segment)) ? "own" : void 0;
  }
  if (scope.limited) return void 0;
  for (let above = start; ; ) {
    above = above.slice(0, above.lastIndexOf("/"));
    if (above === "" || above === scope.home) return void 0;
    if (project === above) return "above";
  }
}
function sessionDirectories(scope, deadline) {
  const dirs = /* @__PURE__ */ new Set();
  const add = (dir) => {
    if (existsSync2(dir) && todayGroup(scope, dir) !== void 0) dirs.add(dir);
  };
  add(scope.location);
  if (scope.override !== void 0) return { dirs: [...dirs], complete: true };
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
        if (entry.name === ".seamless") add(parent + SUFFIX);
        deeper.push(`${parent}/${entry.name}`);
      }
    }
    level = deeper;
  }
  return { dirs: [...dirs], complete: true };
}

// src/store/explain.ts
function explain(state, settings2, cli) {
  const command2 = `node "${cli}" rebuild`;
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
      return `it is being rebuilt; if no rebuild is running, one was interrupted: run ${command2}`;
    case "damaged":
      return `its database is damaged; to build it anew from the handoffs, run ${command2}`;
    case "busy":
      return "another process keeps the database locked; try again";
    case "failed":
      return `the database cannot be used; ${settings2.dataDir}/seamless.log says more if it could be written`;
  }
}

// src/store/rebuild.ts
import { existsSync as existsSync3, readFileSync as readFileSync4, renameSync as renameSync2, rmSync as rmSync3, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join4 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// src/store/sync.ts
import { createHash as createHash2 } from "node:crypto";
import { lstatSync as lstatSync2, readdirSync as readdirSync3, readFileSync as readFileSync3 } from "node:fs";

// src/store/parse.ts
var LAST_FENCE = 120;
var LAST_KEY_UNFENCED = 40;
var ESCAPES = { '"': '"', "\\": "\\", t: "	", n: "\n", r: "\r" };
var isBlank = (c) => c === " " || c === "	";
var withoutNul = (text) => text.replaceAll("\0", "�");
function trim(text) {
  let start = 0;
  let end = text.length;
  while (start < end && isBlank(text[start])) start++;
  while (end > start && isBlank(text[end - 1])) end--;
  return text.slice(start, end);
}
var isRest = (text) => trim(text) === "" || /^[ \t]+#/.test(text);
function unquote(text) {
  const quote = text[0];
  let value2 = "";
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (c === quote) {
      if (quote === '"' || text[i + 1] !== quote) return { value: value2, rest: text.slice(i + 1) };
      value2 += quote;
      i++;
    } else if (c === "\\" && quote === '"') {
      const escaped = text[++i] ?? "";
      value2 += ESCAPES[escaped] ?? `\\${escaped}`;
    } else {
      value2 += c;
    }
  }
  return void 0;
}
function scalar(text) {
  const value2 = trim(text);
  if (/^["']/.test(value2)) {
    const quoted = unquote(value2);
    return quoted && isRest(quoted.rest) ? quoted.value : "";
  }
  const comment = text.search(/[ \t]#/);
  const plain = trim(comment < 0 ? text : text.slice(0, comment));
  return plain === "null" || plain === "~" ? "" : plain;
}
function freeText(text) {
  const value2 = trim(text);
  if (/^["']/.test(value2)) {
    const quoted = unquote(value2);
    if (!quoted) return "";
    if (quoted.rest === "") return quoted.value;
  }
  return /^([|>][-+0-9]*|null|~)$/.test(value2) ? "" : value2;
}
function sentence(text) {
  const value2 = trim(text);
  const quoted = /^["']/.test(value2) ? unquote(value2) : void 0;
  return quoted?.rest === "" ? trim(quoted.value) : value2;
}
function plainItem(text) {
  const value2 = scalar(text);
  return /^[[{]/.test(value2) ? "" : value2;
}
function flowItems(text) {
  const items = [];
  for (let rest = text; ; ) {
    const value2 = trim(rest);
    let item;
    if (/^["']/.test(value2)) {
      const quoted = unquote(value2);
      if (!quoted) return void 0;
      item = quoted.value;
      rest = quoted.rest;
    }
    const end = rest.search(/[,\]]/);
    if (end < 0 || rest.indexOf("]", end) < 0) return void 0;
    if (item === void 0) item = plainItem(rest.slice(0, end));
    else if (!isRest(rest.slice(0, end))) item = "";
    items.push(item);
    const last = rest[end] === "]";
    rest = rest.slice(end + 1);
    if (last) return isRest(rest) ? items : void 0;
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
  let open2 = "";
  for (const line of lines) {
    if (isBlank(line[0])) {
      const item = /^[ \t]+-(?=[ \t])/.exec(line);
      if (open2 === "" || !item) continue;
      const text2 = line.slice(item[0].length);
      const asLabel = open2 !== "tags" && open2 !== "related";
      const value2 = asLabel ? sentence(text2) : /^[ \t]*["']/.test(text2) ? scalar(text2) : plainItem(text2);
      if (value2 !== "") lists.get(open2).push(value2);
      continue;
    }
    if (line === "" || line.startsWith("#")) continue;
    open2 = "";
    const key = /^([A-Za-z_][A-Za-z0-9_-]*):/.exec(line)?.[1];
    if (key === void 0) continue;
    const text = line.slice(key.length + 1);
    if (lists.has(key)) {
      const value2 = trim(text);
      if (value2.startsWith("[")) {
        const items = flowItems(value2.slice(1));
        if (items) lists.set(key, items.filter((item) => item !== ""));
      } else if (isRest(text)) {
        lists.set(key, []);
        open2 = key;
      }
    } else if (Object.hasOwn(SCALARS, key)) {
      const value2 = SCALARS[key](text);
      if (value2 !== "") values.set(key, value2);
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
  const value2 = (key) => values.get(key) ?? "";
  const has = LABELS.some((label) => lists.get(label).length > 0);
  const listOf = (label) => has ? lists.get(label) : [...side?.[label] ?? []];
  return {
    date: value2("date") || dayInName(file),
    status: value2("status"),
    task: value2("task"),
    ticket: value2("ticket"),
    started: value2("started"),
    previous: value2("previous"),
    next: value2("next"),
    standing: value2("standing") === "true",
    title: titleOf(lines.slice(titleStart)),
    summary: value2("summary"),
    tags: lists.get("tags"),
    related: lists.get("related"),
    keyPoints: lists.get("key_points"),
    lists: Object.fromEntries(LABELS.map((label) => [label, listOf(label)])),
    body: raw.slice(bodyStart).join("\n")
  };
}

// src/store/sync.ts
var sha256 = (data) => createHash2("sha256").update(data).digest("hex");
var inDir = (dir, file) => dir === "/" ? `/${file}` : `${dir}/${file}`;
var isHandoffName = (file) => file.endsWith(".md") && !file.startsWith(".");
var handoffFiles = (dir) => readdirSync3(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && isHandoffName(entry.name)).map((entry) => entry.name);
var isMissing = (error) => ["ENOENT", "ENOTDIR"].includes(error.code ?? "");
function regularFile(path) {
  try {
    const stats = lstatSync2(path);
    return stats.isFile() ? stats : void 0;
  } catch (error) {
    if (isMissing(error)) return void 0;
    throw error;
  }
}
function parseFields(text) {
  const lines = /* @__PURE__ */ new Map();
  for (const raw of text.split("\n")) {
    let value2;
    try {
      value2 = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof value2?.["file"] !== "string") continue;
    const lists = {};
    for (const label of LABELS) {
      const items = value2[label];
      if (!Array.isArray(items)) continue;
      const texts = items.filter((item) => typeof item === "string");
      lists[label] = texts.map((text2) => withoutNul(text2).trim()).filter((text2) => text2 !== "");
    }
    lines.set(value2["file"], { raw, lists });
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
function store2(db, dir, file, fields) {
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
function forget(db, directory) {
  return write(db, () => {
    let handoffs = 0;
    const dirs = knownDirectories(db).filter((dir) => isWithin(dir, directory));
    for (const dir of dirs) {
      const rows = db.prepare("SELECT h.id FROM handoff h JOIN dir d ON d.id = h.dir WHERE d.path = ?").all(dir);
      for (const { id } of rows) removeHandoff(db, id);
      db.prepare("DELETE FROM dir WHERE path = ?").run(dir);
      handoffs += rows.length;
    }
    db.exec("DELETE FROM vector WHERE hash NOT IN (SELECT hash FROM sentence)");
    return { dirs: dirs.length, handoffs };
  });
}
function compact(db) {
  const merged = write(db, () => {
    for (const table of ["page", "brief"]) db.exec(`INSERT INTO ${table} (${table}) VALUES ('optimize')`);
    return true;
  });
  if (!merged) return false;
  try {
    db.exec("VACUUM");
    return true;
  } catch (error) {
    if (isBusy(error)) return false;
    throw error;
  }
}
function knownDirectories(db) {
  return db.prepare("SELECT path FROM dir ORDER BY path").all().map((row) => row.path);
}
function looksTheSame(path, row) {
  try {
    const stats = lstatSync2(path);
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
      const result = store2(db, dir, file, fields);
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

// src/store/rebuild.ts
function isRunning(pid) {
  if (!(pid > 0) || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function readOld(file) {
  if (!existsSync3(file)) return { dirs: [], announced: false };
  let announced = true;
  const db = new (loadSqlite()).DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=1000; BEGIN EXCLUSIVE");
    if (isEmpty(db)) return { dirs: [], announced: false };
    announced = db.prepare("SELECT 1 FROM meta WHERE key = 'announced'").get() !== void 0;
    return { dirs: knownDirectories(db), announced };
  } catch (error) {
    if (isDamage(error)) return { dirs: void 0, announced };
    throw error;
  } finally {
    db.close();
  }
}
async function rebuild(settings2, waitMs) {
  const { dataDir } = settings2;
  if (settings2.off) return { state: "off" };
  if (dataDir === void 0) return { state: "no-directory" };
  const mark = join4(dataDir, REBUILDING);
  const file = join4(dataDir, DATABASE_FILE);
  const fresh = `${file}.new`;
  const dropFresh = () => [fresh, `${fresh}-journal`].forEach((path) => rmSync3(path, { force: true }));
  let holding = false;
  try {
    const opened = openAt(settings2, `${DATABASE_FILE}.new`, () => {
      if (isRunning(Number(readIfThere(mark)))) return "rebuilding";
      writeFileSync2(mark, String(process.pid));
      holding = true;
      dropFresh();
      return void 0;
    });
    if (opened.state !== "open") return opened;
    const { db } = opened;
    let stored;
    let dirs;
    try {
      await sleep(waitMs);
      if (readFileSync4(mark, "utf8") !== String(process.pid)) {
        holding = false;
        return { state: "rebuilding" };
      }
      const old = readOld(file);
      dirs = old.dirs;
      write(db, () => {
        if (old.announced) db.exec("INSERT INTO meta VALUES ('announced', '1')");
        dirs?.forEach((dir) => db.prepare("INSERT INTO dir (path) VALUES (?)").run(dir));
      });
      stored = catchUp(db, dirs ?? [], Infinity).stored;
    } finally {
      db.close();
    }
    rmSync3(`${file}-journal`, { force: true });
    renameSync2(fresh, file);
    rmSync3(join4(dataDir, DAMAGED), { force: true });
    return { state: "done", dirs: dirs?.length, stored };
  } catch (error) {
    return { state: recordFailure(settings2, error) };
  } finally {
    if (holding) {
      dropFresh();
      rmSync3(mark, { force: true });
    }
  }
}

// src/cli/main.ts
var USAGE = `Usage: node cli.js <command>

  import <directory>...  take in the handoffs of a handoff directory, or of all below a directory
  rebuild                build the database anew from the handoff files; takes at least 10 seconds
  forget <directory>     remove what is stored of a directory and all below it; no file is touched
  model                  download the language model now
  status                 show what is stored
`;
var REBUILD_WAIT_MS = 1e4;
var IMPORT_SLICE_MS = 5e3;
var settings = readSettings(process.env, process.cwd());
var say = (line) => void process.stdout.write(`${line}
`);
var count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
var Failure = class extends Error {
};
var unavailable = (state, used) => new Failure(`The handoff memory is not available: ${explain(state, used, fileURLToPath(import.meta.url))}.`);
function withStore(used, work) {
  const opened = openStore(used);
  if (opened.state !== "open") throw unavailable(opened.state, used);
  try {
    return work(opened.db);
  } catch (error) {
    throw error instanceof Failure ? error : unavailable(recordFailure(used, error), used);
  } finally {
    opened.db.close();
  }
}
var absolute = (path) => cleanPath(path.startsWith("/") ? path : `${process.cwd()}/${path}`);
function isHandoffDirectory(dir) {
  if (dir.endsWith("/handoffs") || dir === settings.handoffDir) return true;
  try {
    return readFileSync5(join5(dir, "index.tsv"), "utf8").startsWith("date	modified	status	task	");
  } catch {
    return false;
  }
}
function isReadable(dir) {
  let problem = "No such directory";
  try {
    if (statSync3(dir).isDirectory()) {
      accessSync2(dir, constants2.R_OK | constants2.X_OK);
      return true;
    }
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes(error.code ?? "")) problem = "This directory cannot be read";
  }
  process.stderr.write(`${problem}: ${dir}
`);
  return false;
}
function importDirectories(named) {
  const dirs = /* @__PURE__ */ new Set();
  const left = /* @__PURE__ */ new Set();
  for (const dir of named.map(absolute)) {
    if (!isReadable(dir)) {
      left.add(dir);
      continue;
    }
    const scope = resolveScope({ ...settings, start: dir, handoffDir: void 0, agentDir: void 0, limited: true });
    const found = isHandoffDirectory(dir) ? [dir] : sessionDirectories(scope, Infinity).dirs;
    if (found.length === 0) say(`No handoff directory in ${dir}`);
    for (const each of found) {
      if (dirs.has(each) || left.has(each)) continue;
      (each === dir || isReadable(each) ? dirs : left).add(each);
    }
  }
  let stored = 0;
  for (let idle = 0; dirs.size > 0; ) {
    const result = withStore(settings, (db) => catchUp(db, [...dirs], Date.now() + IMPORT_SLICE_MS));
    stored += result.stored;
    if (result.complete) break;
    idle = result.stored > 0 ? 0 : idle + 1;
    if (idle === 5) throw unavailable("busy", settings);
  }
  if (dirs.size > 0) say(`${count(stored, "new or changed handoff")} stored from ${count(dirs.size, "directory", "directories")}.`);
  if (left.size > 0) throw new Failure("Not every directory was imported.");
}
async function rebuildStore() {
  say(`A rebuild takes at least ${REBUILD_WAIT_MS / 1e3} seconds: sessions at work have to let go of the database first.`);
  const result = await rebuild(settings, REBUILD_WAIT_MS);
  if (result.state !== "done") throw unavailable(result.state, settings);
  if (result.dirs === void 0) {
    say('The damaged database could not name its directories. The new one is empty: run "import" for the directories of your projects.');
  } else {
    say(`${count(result.stored, "handoff")} stored from ${count(result.dirs, "directory", "directories")}.`);
  }
}
function forgetDirectory(named) {
  const dir = absolute(named);
  const used = { ...settings, off: false };
  const removed = withStore(used, (db) => forget(db, dir));
  if (!removed) throw unavailable("busy", settings);
  say(`${count(removed.handoffs, "handoff")} from ${count(removed.dirs, "directory", "directories")} forgotten. The files are untouched; a session that starts there stores them again.`);
  let compacted = false;
  try {
    compacted = withStore(used, compact);
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    process.stderr.write(`${error.message}
`);
  }
  if (!compacted) throw new Failure("The database could not be compacted: what was forgotten is no longer found, but its text may still be in the file. Run the same command again.");
}
async function getModel() {
  if (settings.off) throw unavailable("off", settings);
  const result = await downloadModel(settings, { force: true });
  if (result === "later") throw new Failure("Another process is downloading the model.");
  if (result === "failed") throw new Failure("The model could not be downloaded.");
  say("The model is ready.");
}
function showStatus() {
  const used = { ...settings, off: false };
  if (settings.off) say("SEAMLESS_MEMORY=off: sessions here do not use the memory.");
  say(`Data directory: ${settings.dataDir ?? "none"}`);
  if (settings.dataDir !== void 0 && !existsSync4(join5(settings.dataDir, DATABASE_FILE))) {
    const state = obstacle(settings.dataDir);
    if (state) throw unavailable(state, used);
    return say("Nothing is stored yet.");
  }
  withStore(used, (db) => {
    const number = (sql, ...values) => db.prepare(sql).get(...values).n;
    const megabytes = statSync3(join5(settings.dataDir, DATABASE_FILE)).size / 1e6;
    const without = number(
      "SELECT count(DISTINCT hash) AS n FROM sentence WHERE hash NOT IN (SELECT hash FROM vector WHERE model = ?)",
      MODEL_ID
    );
    say(`Database: ${megabytes.toFixed(1)} MB, ${count(number("SELECT count(*) AS n FROM handoff"), "handoff")}`);
    say(`Sentences: ${number("SELECT count(DISTINCT hash) AS n FROM sentence")}, ${without} of them without a vector`);
    say(`Model: ${modelReady(used) ? "ready" : "not there"}`);
    say("Directories:");
    for (const dir of knownDirectories(db)) {
      const files = number("SELECT count(*) AS n FROM handoff h JOIN dir d ON d.id = h.dir WHERE d.path = ?", dir);
      say(`  ${dir}: ${files}${existsSync4(dir) ? "" : ", missing now"}`);
    }
  });
}
var [command, ...args] = process.argv.slice(2);
var usage = (code) => {
  (code === 0 ? process.stdout : process.stderr).write(USAGE);
  process.exitCode = code;
};
try {
  if (command === "import" && args.length > 0) importDirectories(args);
  else if (command === "forget" && args.length === 1) forgetDirectory(args[0]);
  else if (command === "rebuild" && args.length === 0) await rebuildStore();
  else if (command === "model" && args.length === 0) await getModel();
  else if (command === "status" && args.length === 0) showStatus();
  else usage(command === "help" || command === "--help" ? 0 : 2);
} catch (error) {
  if (!(error instanceof Failure)) throw error;
  process.stderr.write(`${error.message}
`);
  process.exitCode = 1;
}

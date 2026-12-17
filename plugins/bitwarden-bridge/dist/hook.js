// src/board.ts
import { readdirSync, readFileSync as readFileSync2, renameSync as renameSync2, rmSync, statSync, utimesSync as utimesSync2 } from "node:fs";
import { join as join2 } from "node:path";
import { performance } from "node:perf_hooks";

// src/paths.ts
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

// src/version.ts
var PROTOCOL_VERSION = 1;

// src/paths.ts
var STATE_DIR_NAME = "bitwarden-bridge";
var MAX_SOCKET_PATH_BYTES = 100;
var SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
function resolveStateDir(env = process.env) {
  const pluginData = env.CLAUDE_PLUGIN_DATA;
  if (pluginData !== void 0 && pluginData !== "") {
    return resolve(pluginData);
  }
  const xdgState = env.XDG_STATE_HOME;
  if (xdgState !== void 0 && isAbsolute(xdgState)) {
    return join(xdgState, STATE_DIR_NAME);
  }
  const home = env.HOME !== void 0 && env.HOME !== "" ? env.HOME : homedir();
  return join(home, ".local", "state", STATE_DIR_NAME);
}
function isSessionId(value) {
  return SESSION_ID_PATTERN.test(value);
}
function sessionsDir(stateDir) {
  return join(stateDir, "sessions");
}
function sessionDir(stateDir, sessionId) {
  if (!isSessionId(sessionId)) {
    throw new TypeError(`Invalid session id ${JSON.stringify(sessionId)}`);
  }
  return join(sessionsDir(stateDir), sessionId);
}
function boardDir(stateDir, id) {
  return join(sessionDir(stateDir, id), "board");
}
var BRIDGE_NAME = "bitwarden-bridge";
var TICKET_PREFIX = "bwt_";
function lastSeenPath(stateDir, id) {
  return join(sessionDir(stateDir, id), "last-seen");
}
function sessionInfoPath(stateDir, id) {
  return join(sessionDir(stateDir, id), "session.json");
}
function socketPath(stateDir, uid, tmp, runtimeDir) {
  const name = `broker-v${PROTOCOL_VERSION}.sock`;
  const preferred = join(stateDir, "run", name);
  if (Buffer.byteLength(preferred) <= MAX_SOCKET_PATH_BYTES) {
    return preferred;
  }
  if (runtimeDir !== void 0 && isAbsolute(runtimeDir)) {
    const runtime = join(runtimeDir, STATE_DIR_NAME, name);
    if (Buffer.byteLength(runtime) <= MAX_SOCKET_PATH_BYTES) {
      return runtime;
    }
  }
  return join(tmp, `${STATE_DIR_NAME}-${uid}`, name);
}

// src/session-files.ts
import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute as isAbsolute2, resolve as resolve2 } from "node:path";
function errCode(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}
function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 448 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 384 });
  renameSync(tmp, path);
}
function touchLastSeen(stateDir, id, now) {
  const path = lastSeenPath(stateDir, id);
  const time = new Date(now);
  try {
    utimesSync(path, time, time);
  } catch (err) {
    if (errCode(err) !== "ENOENT") throw err;
    mkdirSync(sessionDir(stateDir, id), { recursive: true, mode: 448 });
    writeFileSync(path, "", { mode: 384 });
    utimesSync(path, time, time);
  }
}
function writeSessionInfo(stateDir, id, info) {
  writeAtomic(sessionInfoPath(stateDir, id), `${JSON.stringify(info)}
`);
}
function normalizedAbsolute(value) {
  return typeof value === "string" && isAbsolute2(value) && resolve2(value) === value;
}
function readSessionInfo(stateDir, id) {
  try {
    const parsed = JSON.parse(readFileSync(sessionInfoPath(stateDir, id), "utf8"));
    if (parsed === null || typeof parsed !== "object") return {};
    const { cwd, sharedDir: sharedDir2 } = parsed;
    return { ...typeof cwd === "string" ? { cwd } : {}, ...normalizedAbsolute(sharedDir2) ? { sharedDir: sharedDir2 } : {} };
  } catch {
    return {};
  }
}

// src/ticket-lifetime.ts
var TICKET_TTL_MS = 10 * 60 * 1e3;

// src/board.ts
var DEFAULT_COMMAND_TIMEOUT_MS = 6e5;
var STALE_GRACE_MS = 3e4;
var BACKGROUND_PRUNE_MARGIN_MS = 1e4;
var MAX_SCAN_ATTEMPTS = 5;
var FILE_ID = /^[A-Za-z0-9_-]{1,128}$/;
var BACKGROUND_PREFIX = "bg-";
function errCode2(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}
function positive(v) {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : void 0;
}
function hasBackgroundPrefix(id) {
  return id.startsWith(BACKGROUND_PREFIX);
}
function isTaskId(id) {
  return FILE_ID.test(id);
}
function isForegroundId(id) {
  return FILE_ID.test(id) && !hasBackgroundPrefix(id);
}
function commandTimeoutMs(toolInput, env) {
  const own = toolInput !== null && typeof toolInput === "object" ? toolInput.timeout : void 0;
  return positive(own) ?? positive(env["BASH_MAX_TIMEOUT_MS"]) ?? DEFAULT_COMMAND_TIMEOUT_MS;
}
function writeEntry(stateDir, session, entry) {
  if (!isForegroundId(entry.tool_use_id)) return;
  writeAtomic(join2(boardDir(stateDir, session), `${entry.tool_use_id}.json`), JSON.stringify(entry));
}
function removeEntry(stateDir, session, toolUseId) {
  if (!isForegroundId(toolUseId)) return;
  rmSync(join2(boardDir(stateDir, session), `${toolUseId}.json`), { force: true });
}
function moveToBackground(stateDir, session, toolUseId, taskId, now = Date.now()) {
  if (!isForegroundId(toolUseId) || !isTaskId(taskId)) return;
  const dir = boardDir(stateDir, session);
  const from = join2(dir, `${toolUseId}.json`);
  const time = new Date(now);
  try {
    utimesSync2(from, time, time);
  } catch {
  }
  try {
    renameSync2(from, join2(dir, `${BACKGROUND_PREFIX}${taskId}.json`));
  } catch (err) {
    if (errCode2(err) !== "ENOENT") throw err;
  }
}
function parseEntry(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return void 0;
  }
  if (v === null || typeof v !== "object") return void 0;
  const e = v;
  const { agent_id, agent_type, tool_use_id, command, cwd, startedAt, timeoutMs } = e;
  if (typeof agent_id !== "string" || typeof tool_use_id !== "string" || typeof command !== "string" || typeof cwd !== "string") return void 0;
  if (typeof startedAt !== "number" || typeof timeoutMs !== "number") return void 0;
  if (agent_type !== void 0 && typeof agent_type !== "string") return void 0;
  const entry = { agent_id, tool_use_id, command, cwd, startedAt, timeoutMs };
  if (agent_type !== void 0) entry.agent_type = agent_type;
  return entry;
}
function listNames(dir) {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch (err) {
    if (errCode2(err) === "ENOENT") return [];
    throw err;
  }
}
function sameNames(a, b) {
  const names = new Set(a);
  return a.length === b.length && b.every((name) => names.has(name));
}
function list(stateDir, session) {
  const dir = boardDir(stateDir, session);
  const seen = /* @__PURE__ */ new Map();
  for (let attempt = 0; attempt < MAX_SCAN_ATTEMPTS; attempt += 1) {
    const names = listNames(dir);
    const pass = [];
    let vanished = false;
    for (const name of names) {
      const path = join2(dir, name);
      let entry;
      try {
        entry = parseEntry(readFileSync2(path, "utf8"));
      } catch (err) {
        if (errCode2(err) !== "ENOENT") throw err;
        vanished = true;
        continue;
      }
      const base = name.slice(0, -".json".length);
      pass.push({ path, taskId: base.startsWith(BACKGROUND_PREFIX) ? base.slice(BACKGROUND_PREFIX.length) : void 0, entry });
    }
    if (!vanished && sameNames(names, listNames(dir))) return pass;
    for (const item of pass) seen.set(item.entry === void 0 ? `path:${item.path}` : `id:${item.entry.tool_use_id}`, item);
  }
  return [...seen.values()];
}
function stale(entry, now) {
  return now - entry.startedAt > Math.max(entry.timeoutMs, TICKET_TTL_MS) + STALE_GRACE_MS;
}
function pruneStale(stateDir, session, now) {
  for (const { path, taskId, entry } of list(stateDir, session)) {
    if (taskId === void 0 && (entry === void 0 || stale(entry, now))) rmSync(path, { force: true });
  }
}
function pruneForeground(stateDir, session, agentId) {
  for (const { path, taskId, entry } of list(stateDir, session)) {
    if (taskId === void 0 && entry?.agent_id === agentId) rmSync(path, { force: true });
  }
}
function pruneBackground(stateDir, session, live, hookStart = performance.timeOrigin) {
  const movedBefore = hookStart - BACKGROUND_PRUNE_MARGIN_MS;
  for (const { path, taskId } of list(stateDir, session)) {
    if (taskId === void 0 || live.has(taskId)) continue;
    const movedAt = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (movedAt !== void 0 && movedAt < movedBefore) rmSync(path, { force: true });
  }
}

// src/coexist/paths.ts
import { homedir as homedir2 } from "node:os";
import { isAbsolute as isAbsolute3, join as join3 } from "node:path";
var SHARED_DIR_NAME = "claude-secret-bridges";
var BRIDGE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
var TICKET_PREFIX_PATTERN = /^[a-z]{2,3}_$/;
var SESSION_ID_PATTERN2 = /^[A-Za-z0-9_-]{1,128}$/;
function sharedDir(env = process.env) {
  const xdg = env["XDG_STATE_HOME"];
  if (xdg !== void 0 && isAbsolute3(xdg)) return join3(xdg, SHARED_DIR_NAME);
  const home = env["HOME"] !== void 0 && env["HOME"] !== "" ? env["HOME"] : homedir2();
  return join3(home, ".local", "state", SHARED_DIR_NAME);
}
function checked(value, pattern, what) {
  if (!pattern.test(value)) throw new TypeError(`Invalid ${what} ${JSON.stringify(value)}`);
  return value;
}
function sharedSessionsDir(shared) {
  return join3(shared, "sessions");
}
function sharedSessionDir(shared, session) {
  return join3(sharedSessionsDir(shared), checked(session, SESSION_ID_PATTERN2, "session id"));
}
function isSharedSessionId(value) {
  return SESSION_ID_PATTERN2.test(value);
}
function registryDir(shared, session) {
  return join3(sharedSessionDir(shared, session), "bridges");
}
function registryPath(shared, session, bridge) {
  return join3(registryDir(shared, session), `${checked(bridge, BRIDGE_NAME_PATTERN, "bridge name")}.json`);
}
function markerDir(shared, session) {
  return join3(sharedSessionDir(shared, session), "masked");
}
function markerPath(shared, session, bridge) {
  return join3(markerDir(shared, session), checked(bridge, BRIDGE_NAME_PATTERN, "bridge name"));
}
function ticketPattern(prefix) {
  return new RegExp(`^${checked(prefix, TICKET_PREFIX_PATTERN, "ticket prefix")}[a-z2-7]{16}$`);
}

// src/coexist/registry.ts
import { readFileSync as readFileSync3, rmSync as rmSync2, utimesSync as utimesSync3 } from "node:fs";
import { isAbsolute as isAbsolute4 } from "node:path";

// src/coexist/files.ts
import { mkdirSync as mkdirSync2, renameSync as renameSync3, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname2 } from "node:path";
function errCode3(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}
function writeAtomic2(path, text) {
  mkdirSync2(dirname2(path), { recursive: true, mode: 448 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync2(tmp, text, { mode: 384 });
  renameSync3(tmp, path);
}

// src/coexist/registry.ts
var KEYS = ["bridge", "socket", "v", "ticket_prefix"];
function validEntry(value, bridge) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const o = value;
  const keys = Object.keys(o);
  if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k))) return false;
  return o["bridge"] === bridge && BRIDGE_NAME_PATTERN.test(bridge) && typeof o["socket"] === "string" && isAbsolute4(o["socket"]) && Number.isInteger(o["v"]) && o["v"] >= 1 && o["v"] <= 1e3 && typeof o["ticket_prefix"] === "string" && TICKET_PREFIX_PATTERN.test(o["ticket_prefix"]);
}
function writeEntry2(shared, session, entry) {
  const name = entry.bridge;
  const given = entry;
  if (!validEntry(given, name)) throw new TypeError(`Invalid registry entry for ${JSON.stringify(name)}`);
  const plain = { bridge: entry.bridge, socket: entry.socket, v: entry.v, ticket_prefix: entry.ticket_prefix };
  writeAtomic2(registryPath(shared, session, entry.bridge), `${JSON.stringify(plain)}
`);
}
function readEntry(shared, session, bridge) {
  let text;
  try {
    text = readFileSync3(registryPath(shared, session, bridge), "utf8");
  } catch (err) {
    if (errCode3(err) === "ENOENT") return void 0;
    throw err;
  }
  try {
    const parsed = JSON.parse(text);
    return validEntry(parsed, bridge) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function touchEntry(shared, session, bridge, now) {
  const time = new Date(now);
  try {
    utimesSync3(registryPath(shared, session, bridge), time, time);
  } catch (err) {
    if (errCode3(err) !== "ENOENT") throw err;
  }
}
function removeEntry2(shared, session, bridge) {
  rmSync2(registryPath(shared, session, bridge), { force: true });
}

// src/mcp/broker-client.ts
import { lstatSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname as dirname3, join as join4 } from "node:path";

// src/protocol.ts
var TICKET_ID_PATTERN = ticketPattern(TICKET_PREFIX);
var FAILURE_CODES = [
  "denied",
  "no_dialog",
  "not_found",
  "ambiguous",
  "bad_ref",
  "expired",
  "busy",
  "not_owner",
  "other_agent",
  "no_command",
  "unknown",
  "used",
  "voided",
  "field_gone",
  // The broker lost its socket path to another broker; broker-client reconnects and retries once.
  "displaced",
  "internal",
  // The Bitwarden backend (bw CLI): no usable bw, its login and lock state, a deadline, a field
  // the account may not view.
  "bw_missing",
  "bw_too_old",
  "not_logged_in",
  "locked",
  "timeout",
  "no_permission"
];
var RELEASE_RESULTS = ["voided", "in_flight", "unmasked", "mask_kept", "final", "unknown", "not_owner"];
var MAX_LINE_BYTES = 1024 * 1024;
var MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
var FrameError = class extends Error {
  code = "EFRAME";
  constructor(message) {
    super(message);
    this.name = "FrameError";
  }
};
function encodeLine(message) {
  return `${JSON.stringify(message)}
`;
}
function readLine(stream, maxBytes = MAX_LINE_BYTES) {
  return new Promise((resolve3, reject) => {
    const chunks = [];
    let size = 0;
    const finish = (settle) => {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("close", onEnd);
      stream.off("error", onEnd);
      stream.pause();
      settle();
    };
    const onData = (chunk) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      const end = bytes.indexOf(10);
      if (end >= 0 && size + end <= maxBytes) {
        chunks.push(bytes.subarray(0, end));
        finish(() => resolve3(Buffer.concat(chunks).toString("utf8")));
        return;
      }
      size += end >= 0 ? end : bytes.length;
      if (size > maxBytes) {
        finish(() => reject(new FrameError(`No newline within ${maxBytes} bytes`)));
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = () => finish(() => resolve3(null));
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("close", onEnd);
    stream.once("error", onEnd);
  });
}
function parseObject(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  return isObject(value) ? value : null;
}
function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function isString(v) {
  return typeof v === "string";
}
function isOptionalString(v) {
  return v === void 0 || typeof v === "string";
}
function isTicketId(v) {
  return isString(v) && TICKET_ID_PATTERN.test(v);
}
var FIELD_ENTRY_CLASSES = ["secret", "plain", "short", "hidden"];
var FIELD_CLASSES = ["secret", "plain"];
function isStringArray(v) {
  return Array.isArray(v) && v.every(isString);
}
function parseVault(v) {
  if (!isObject(v) || !(v["id"] === null || isString(v["id"])) || !isString(v["name"])) return null;
  return { id: v["id"], name: v["name"] };
}
function parseItemMeta(v) {
  if (!isObject(v) || !isString(v["id"]) || !isString(v["name"]) || !isString(v["type"])) return null;
  return { id: v["id"], name: v["name"], type: v["type"] };
}
function parseEntry2(v) {
  if (!isObject(v)) return null;
  const { path, ref, label, type, cls } = v;
  if (!isString(path) || !isString(ref) || !isString(label) || !isString(type)) return null;
  if (!FIELD_ENTRY_CLASSES.includes(cls)) return null;
  return { path, ref, label, type, cls };
}
function parseHit(v) {
  if (!isObject(v)) return null;
  const { ref, folder, collections, field } = v;
  const vault = parseVault(v["vault"]);
  const item = parseItemMeta(v["item"]);
  if (!isString(ref) || vault === null || item === null || !isOptionalString(folder)) return null;
  if (collections !== void 0 && !isStringArray(collections)) return null;
  const hit = { ref, vault, item };
  if (folder !== void 0) hit.folder = folder;
  if (collections !== void 0) hit.collections = [...collections];
  if (field === void 0) return hit;
  if (!isObject(field) || !isString(field["path"]) || !isString(field["ref"])) return null;
  hit.field = { path: field["path"], ref: field["ref"] };
  return hit;
}
function parseDescription(m) {
  const { ref, folder, collections, reprompt, fields } = m;
  const vault = parseVault(m["vault"]);
  const item = parseItemMeta(m["item"]);
  if (!isString(ref) || vault === null || item === null || !isOptionalString(folder)) return null;
  if (!isStringArray(collections) || typeof reprompt !== "boolean" || !Array.isArray(fields)) return null;
  const entries = [];
  for (const f of fields) {
    const entry = parseEntry2(f);
    if (entry === null) return null;
    entries.push(entry);
  }
  const d = { ref, vault, item, collections: [...collections], reprompt, fields: entries };
  if (folder !== void 0) d.folder = folder;
  return d;
}
function parseSummary(v) {
  if (!isObject(v)) return null;
  const { ref, vault, item, itemType, path, cls, masked, short } = v;
  if (!isString(ref) || !isString(vault) || !isString(item) || !isString(itemType) || !isString(path)) return null;
  if (!FIELD_CLASSES.includes(cls) || typeof masked !== "boolean" || typeof short !== "boolean") return null;
  return { ref, vault, item, itemType, path, cls, masked, short };
}
function parseResponse(line, op) {
  const m = parseObject(line);
  if (m === null) return null;
  if (m["ok"] === false) {
    const { code, message } = m;
    return FAILURE_CODES.includes(code) && isString(message) ? { ok: false, code, message } : null;
  }
  if (m["ok"] !== true || m["op"] !== op) return null;
  switch (op) {
    case "status": {
      const { account, exitsAt } = m;
      if (!isString(exitsAt)) return null;
      if (account === null) return { ok: true, op, account: null, exitsAt };
      if (!isObject(account) || !isString(account["email"]) || !isString(account["server"])) return null;
      return { ok: true, op, account: { email: account["email"], server: account["server"] }, exitsAt };
    }
    case "fields": {
      const d = parseDescription(m);
      return d === null ? null : { ok: true, op, ...d };
    }
    case "search": {
      const { results, truncated } = m;
      if (!Array.isArray(results) || typeof truncated !== "boolean") return null;
      const hits = [];
      for (const r of results) {
        const hit = parseHit(r);
        if (hit === null) return null;
        hits.push(hit);
      }
      return { ok: true, op, results: hits, truncated };
    }
    case "issue_tickets": {
      const { tickets, expiresAt } = m;
      if (!Array.isArray(tickets) || !tickets.every(isTicketId) || !isString(expiresAt)) return null;
      const field = parseSummary(m["field"]);
      return field === null ? null : { ok: true, op, tickets: [...tickets], expiresAt, field };
    }
    case "redeem": {
      const value = m["value"];
      return isString(value) ? { ok: true, op, value } : null;
    }
    case "mask": {
      const { known, changed, missing } = m;
      if (typeof known !== "boolean" || typeof changed !== "boolean" || !Object.hasOwn(m, "output")) return null;
      if (!Array.isArray(missing) || !missing.every(isString)) return null;
      return { ok: true, op, known, changed, output: m["output"], missing: [...missing] };
    }
    case "release": {
      const results = m["results"];
      if (!Array.isArray(results)) return null;
      const list2 = [];
      for (const r of results) {
        if (!isObject(r) || !isString(r["ticket"])) return null;
        const result = r["result"];
        if (!RELEASE_RESULTS.includes(result)) return null;
        list2.push({ ticket: r["ticket"], result });
      }
      return { ok: true, op, results: list2 };
    }
    case "end_session":
      return { ok: true, op };
  }
}

// src/mcp/broker-client.ts
var BrokerError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "BrokerError";
    this.code = code;
  }
};
function brokerSocketPath(stateDir, env = process.env) {
  return socketPath(stateDir, process.getuid?.() ?? 0, tmpdir(), env["XDG_RUNTIME_DIR"]);
}
function errorCode(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}
function untrusted(path, reason) {
  return new BrokerError("untrusted", `Refusing to connect to the bitwarden-bridge broker socket ${path}: ${reason}.`);
}
function lstatIfPresent(lstat, path) {
  try {
    return lstat(path);
  } catch (err) {
    if (errorCode(err) === "ENOENT") return void 0;
    throw err;
  }
}
function checkSocket(path, uid, lstat) {
  const dir = lstatIfPresent(lstat, dirname3(path));
  if (dir === void 0) return "absent";
  if (dir.isSymbolicLink()) throw untrusted(path, "its directory is a symbolic link");
  if (!dir.isDirectory()) throw untrusted(path, "its directory is not a directory");
  if (dir.uid !== uid) throw untrusted(path, "its directory is owned by another user");
  if ((dir.mode & 63) !== 0) throw untrusted(path, "its directory is open to other users");
  const socket = lstatIfPresent(lstat, path);
  if (socket === void 0) return "absent";
  if (!socket.isSocket()) throw untrusted(path, "it is not a socket");
  if (socket.uid !== uid) throw untrusted(path, "the socket is owned by another user");
  return "present";
}
async function connectOnce(path, lstat) {
  const uid = process.getuid?.();
  if (uid !== void 0 && checkSocket(path, uid, lstat) === "absent") {
    throw Object.assign(new Error(`${path} does not exist`), { code: "ENOENT" });
  }
  return new Promise((resolve3, reject) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve3(socket);
    });
    socket.once("error", reject);
  });
}
function notRunning(err) {
  const code = errorCode(err);
  const why = typeof code === "string" ? ` (${code})` : "";
  return new BrokerError("unavailable", `The bitwarden-bridge broker is not reachable${why}.`);
}
async function connectSocket(path, lstat = lstatSync) {
  try {
    return await connectOnce(path, lstat);
  } catch (err) {
    if (err instanceof BrokerError) throw err;
    throw notRunning(err);
  }
}
async function exchange(socket, req, timeoutMs, maxBytes = MAX_LINE_BYTES) {
  socket.on("error", () => {
  });
  let timer;
  try {
    socket.write(encodeLine(req));
    const reading = readLine(socket, maxBytes);
    const line = timeoutMs === void 0 ? await reading : await Promise.race([
      reading,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new BrokerError("timeout", `The bitwarden-bridge broker did not answer within ${timeoutMs} ms.`)), timeoutMs);
      })
    ]);
    if (line === null) return null;
    const response = parseResponse(line, req.op);
    if (response === null) throw new BrokerError("protocol", "The bitwarden-bridge broker sent an answer this server does not understand.");
    return response;
  } catch (err) {
    if (err instanceof BrokerError) throw err;
    throw new BrokerError("protocol", "The bitwarden-bridge broker sent an answer this server does not understand.");
  } finally {
    if (timer !== void 0) clearTimeout(timer);
    socket.destroy();
  }
}
async function requestRunning(req, options) {
  const socket = await connectSocket(brokerSocketPath(options.stateDir, options.env), options.lstat);
  const response = await exchange(socket, req, options.timeoutMs, options.maxBytes);
  if (response === null) throw new BrokerError("closed", "The bitwarden-bridge broker closed the connection without an answer.");
  return response;
}

// src/coexist/markers.ts
import { lstatSync as lstatSync2, readdirSync as readdirSync2, readFileSync as readFileSync4, rmdirSync, rmSync as rmSync3, statSync as statSync2 } from "node:fs";
import { join as join5 } from "node:path";
function readMarker(shared, session, bridge) {
  let text;
  try {
    text = readFileSync4(markerPath(shared, session, bridge), "utf8");
  } catch (err) {
    if (errCode3(err) === "ENOENT") return void 0;
    throw err;
  }
  return text.split("\n").filter((line) => line !== "");
}
function listMarkers(shared, session) {
  let names;
  try {
    names = readdirSync2(markerDir(shared, session));
  } catch (err) {
    if (errCode3(err) === "ENOENT") return [];
    throw err;
  }
  return names.filter((n) => BRIDGE_NAME_PATTERN.test(n)).sort();
}
function removeIfEmpty(dir) {
  try {
    rmdirSync(dir);
  } catch (err) {
    const code = errCode3(err);
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw err;
  }
}
function removeBridgeFiles(shared, session, bridge) {
  removeEntry2(shared, session, bridge);
  rmSync3(markerPath(shared, session, bridge), { force: true });
  removeIfEmpty(markerDir(shared, session));
  removeIfEmpty(registryDir(shared, session));
  removeIfEmpty(sharedSessionDir(shared, session));
}
function newestMtime(dir) {
  let newest = lstatSync2(dir).mtimeMs;
  for (const sub of ["bridges", "masked"]) {
    let names;
    try {
      names = readdirSync2(join5(dir, sub));
    } catch (err) {
      if (errCode3(err) === "ENOENT") continue;
      throw err;
    }
    for (const n of names) {
      try {
        newest = Math.max(newest, statSync2(join5(dir, sub, n)).mtimeMs);
      } catch (err) {
        if (errCode3(err) !== "ENOENT") throw err;
      }
    }
  }
  return newest;
}
function sweepShared(shared, keep, now, maxAgeMs, onError) {
  let names;
  try {
    names = readdirSync2(sharedSessionsDir(shared));
  } catch (err) {
    if (errCode3(err) === "ENOENT") return;
    onError(err);
    return;
  }
  for (const name of names) {
    if (name === keep || !isSharedSessionId(name)) continue;
    const dir = sharedSessionDir(shared, name);
    try {
      if (!lstatSync2(dir).isDirectory()) continue;
      if (now - newestMtime(dir) > maxAgeMs) rmSync3(dir, { recursive: true, force: true });
    } catch (err) {
      onError(err);
    }
  }
}

// src/hooks/common.ts
var HOOK_EVENTS = ["SessionStart", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop", "SubagentStop", "SessionEnd"];
function isPlainObject(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
function liveSessionId(input) {
  const id = input["session_id"];
  return typeof id === "string" && isSessionId(id) ? id : void 0;
}
function maskedSession(ctx) {
  const id = liveSessionId(ctx.input);
  if (id === void 0) return void 0;
  let tickets;
  try {
    tickets = readMarker(ctx.sharedDir, id, BRIDGE_NAME);
  } catch {
    return { id, tickets: [], unreadable: true };
  }
  if (tickets === void 0) return void 0;
  if (tickets.length === 0 || !tickets.every((t) => TICKET_ID_PATTERN.test(t))) return { id, tickets: [], unreadable: true };
  return { id, tickets, unreadable: false };
}

// src/hooks/log.ts
import { appendFileSync, chmodSync, mkdirSync as mkdirSync3, statSync as statSync3, truncateSync } from "node:fs";
import { join as join6 } from "node:path";
var MAX_HOOK_LOG_BYTES = 1024 * 1024;
var ERROR_CODE = /^[A-Z][A-Z0-9_]{0,31}$/;
var ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
var STEP = /^[a-z][a-z-]{0,31}$/;
var BROKER_ERROR_CODES = { unavailable: true, untrusted: true, closed: true, timeout: true, protocol: true };
var BROKER_CODES = /* @__PURE__ */ new Set([...Object.keys(BROKER_ERROR_CODES), ...FAILURE_CODES]);
function hookLogPath(stateDir) {
  return join6(stateDir, "log", "hook.log");
}
function errorCode2(err) {
  if (err !== null && typeof err === "object") {
    const code = err.code;
    if (typeof code === "string" && ERROR_CODE.test(code)) return code;
    if (typeof code === "string" && BROKER_CODES.has(code)) return code.toUpperCase();
    const name = err.name;
    if (typeof name === "string" && ERROR_NAME.test(name)) return name;
  }
  return "unknown";
}
function logHookError(stateDir, event, step, err, now = /* @__PURE__ */ new Date()) {
  try {
    const line = {
      at: now.toISOString(),
      event: HOOK_EVENTS.includes(event) ? event : "unknown",
      step: STEP.test(step) ? step : "unknown",
      code: errorCode2(err)
    };
    const path = hookLogPath(stateDir);
    mkdirSync3(join6(stateDir, "log"), { recursive: true, mode: 448 });
    try {
      if (statSync3(path).size > MAX_HOOK_LOG_BYTES) truncateSync(path, 0);
    } catch {
    }
    appendFileSync(path, `${JSON.stringify(line)}
`, { mode: 384 });
    chmodSync(path, 384);
  } catch {
  }
}

// src/hooks/board-hooks.ts
var BoardRefusal = class extends Error {
  code;
  constructor(code) {
    super(code);
    this.name = "BoardRefusal";
    this.code = code;
  }
};
function agentOf(ctx) {
  const agent = ctx.input["agent_id"];
  return typeof agent === "string" && agent !== "" ? agent : "main";
}
function refuseBackgroundPrefix(toolUseId) {
  if (hasBackgroundPrefix(toolUseId)) throw new BoardRefusal("BACKGROUND_TOOL_USE_ID");
}
function boardBefore(ctx, now = Date.now()) {
  const id = liveSessionId(ctx.input);
  const toolUseId = ctx.input["tool_use_id"];
  const toolInput = ctx.input["tool_input"];
  if (id === void 0 || typeof toolUseId !== "string" || !isPlainObject(toolInput)) return;
  const command = toolInput["command"];
  if (typeof command !== "string") return;
  refuseBackgroundPrefix(toolUseId);
  const cwd = ctx.input["cwd"];
  const type = ctx.input["agent_type"];
  const entry = {
    agent_id: agentOf(ctx),
    tool_use_id: toolUseId,
    command,
    cwd: typeof cwd === "string" ? cwd : "",
    startedAt: now,
    timeoutMs: commandTimeoutMs(toolInput, ctx.env)
  };
  if (typeof type === "string" && type !== "") entry.agent_type = type;
  writeEntry(ctx.stateDir, id, entry);
}
function boardAfter(ctx) {
  const id = liveSessionId(ctx.input);
  const toolUseId = ctx.input["tool_use_id"];
  if (id === void 0 || typeof toolUseId !== "string") return;
  refuseBackgroundPrefix(toolUseId);
  const response = ctx.input["tool_response"];
  const taskId = isPlainObject(response) ? response["backgroundTaskId"] : void 0;
  if (taskId === void 0) {
    removeEntry(ctx.stateDir, id, toolUseId);
    return;
  }
  const name = typeof taskId === "number" ? String(taskId) : taskId;
  if (typeof name !== "string" || !isTaskId(name)) throw new BoardRefusal("UNUSABLE_TASK_ID");
  moveToBackground(ctx.stateDir, id, toolUseId, name);
}
function boardFailed(ctx) {
  const id = liveSessionId(ctx.input);
  const toolUseId = ctx.input["tool_use_id"];
  if (id === void 0 || typeof toolUseId !== "string") return;
  refuseBackgroundPrefix(toolUseId);
  removeEntry(ctx.stateDir, id, toolUseId);
}
function backgroundTaskIds(v) {
  if (!Array.isArray(v)) return void 0;
  const ids = /* @__PURE__ */ new Set();
  for (const task of v) {
    const id = typeof task === "string" ? task : isPlainObject(task) ? task["id"] ?? task["task_id"] ?? task["taskId"] : void 0;
    if (typeof id !== "string" || id === "") return void 0;
    ids.add(id);
  }
  return ids;
}
function stop(ctx) {
  const id = liveSessionId(ctx.input);
  if (id === void 0) return void 0;
  const event = ctx.input["hook_event_name"] === "SubagentStop" ? "SubagentStop" : "Stop";
  const agent = event === "Stop" ? "main" : agentOf(ctx);
  if (event === "Stop" || agent !== "main") {
    try {
      pruneForeground(ctx.stateDir, id, agent);
    } catch (err) {
      logHookError(ctx.stateDir, event, "board", err);
    }
  }
  const live = backgroundTaskIds(ctx.input["background_tasks"]);
  if (live !== void 0) {
    try {
      pruneBackground(ctx.stateDir, id, live);
    } catch (err) {
      logHookError(ctx.stateDir, event, "board", err);
    }
  }
  return void 0;
}

// src/coexist/peer.ts
function coded(code, message) {
  return Object.assign(new Error(message), { code });
}
function parseMaskAnswer(line) {
  const m = JSON.parse(line);
  if (m === null || typeof m !== "object" || Array.isArray(m)) throw coded("protocol", "mask answer is not an object");
  const o = m;
  if (o["ok"] !== true) {
    const code = typeof o["code"] === "string" ? o["code"] : "unknown";
    throw coded(code, `mask failed: ${code}`);
  }
  if (o["op"] !== "mask" || typeof o["known"] !== "boolean" || typeof o["changed"] !== "boolean" || !Object.hasOwn(o, "output")) {
    throw coded("protocol", "mask answer has the wrong shape");
  }
  const missing = o["missing"];
  if (!Array.isArray(missing) || !missing.every((x) => typeof x === "string")) throw coded("protocol", "mask answer has the wrong shape");
  return { known: o["known"], changed: o["changed"], output: o["output"], missing: [...missing] };
}
function socketAsk(maxBytes, connect2 = connectSocket) {
  return async (peer, session, tickets, output, timeoutMs) => {
    const late = () => coded("timeout", `${peer.bridge} did not answer within ${timeoutMs} ms`);
    if (timeoutMs <= 0) throw late();
    let timer;
    let timedOut = false;
    let socket;
    const expired = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        socket?.destroy();
        reject(late());
      }, timeoutMs);
    });
    try {
      const work = (async () => {
        const s = await connect2(peer.socket);
        if (timedOut) {
          s.destroy();
          throw late();
        }
        socket = s;
        s.on("error", () => {
        });
        s.write(`${JSON.stringify({ v: peer.v, op: "mask", session, tickets: [...tickets], output })}
`);
        return readLine(s, maxBytes);
      })();
      work.catch(() => {
      });
      const line = await Promise.race([work, expired]);
      if (line === null) throw coded("closed", `${peer.bridge} closed the connection without an answer`);
      try {
        return parseMaskAnswer(line);
      } catch (err) {
        if (err instanceof SyntaxError) throw coded("protocol", "mask answer is not JSON");
        throw err;
      }
    } finally {
      if (timer !== void 0) clearTimeout(timer);
      socket?.destroy();
    }
  };
}

// src/hooks/broker.ts
var BrokerFailure = class extends Error {
  code;
  constructor(code) {
    super(`The bitwarden-bridge broker answered ${code}.`);
    this.name = "BrokerFailure";
    this.code = code;
  }
};
var HOOK_BROKER_TIMEOUT_MS = 8e3;
var END_SESSION_TIMEOUT_MS = 2e3;
function brokerAsk(ctx, timeoutMs = HOOK_BROKER_TIMEOUT_MS) {
  return (req) => requestRunning(req, { stateDir: ctx.stateDir, env: ctx.env, timeoutMs, maxBytes: MAX_OUTPUT_BYTES });
}

// src/hooks/post-tool-use-failure.ts
var MASK_LABEL = new RegExp(`<masked ticket=(${TICKET_PREFIX}[a-z2-7]{16})>`, "g");
function labelCounts(text) {
  const counts = /* @__PURE__ */ new Map();
  for (const m of text.matchAll(MASK_LABEL)) {
    const id = m[1] ?? "";
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
async function postToolUseFailure(ctx, ask = socketAsk(MAX_OUTPUT_BYTES)) {
  if (ctx.input["tool_name"] !== "Bash") return void 0;
  try {
    boardFailed(ctx);
  } catch (err) {
    logHookError(ctx.stateDir, "PostToolUseFailure", "board", err);
  }
  const masked = maskedSession(ctx);
  if (masked === void 0) return void 0;
  const error = ctx.input["error"];
  if (typeof error !== "string" || error === "") return void 0;
  let leaked;
  if (!masked.unreadable) {
    try {
      const answer = await ask(ctx.self, masked.id, masked.tickets, error, HOOK_BROKER_TIMEOUT_MS);
      if (answer.known) {
        if (!answer.changed) return void 0;
        const quoted = labelCounts(error);
        const added = [...labelCounts(String(answer.output))].filter(([id, n]) => n > (quoted.get(id) ?? 0)).map(([id]) => id);
        if (added.length > 0) leaked = added;
      }
    } catch (err) {
      logHookError(ctx.stateDir, "PostToolUseFailure", "scan", err);
    }
  }
  const additionalContext = leaked === void 0 ? "The failed output above may contain an unmasked secret value of this session, and no ticket could be named for it (failed Bash output cannot be rewritten). Do not repeat anything that looks like a secret; tell the user." : `The failed output above contains the unmasked value of ticket ${leaked.join(", ")} (failed Bash output cannot be rewritten). Do not repeat it; tell the user it may need rotating.`;
  return { hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext } };
}

// src/mask/masker.ts
function isPlainObject2(v) {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
var DISCRIMINATOR_KEYS = /* @__PURE__ */ new Set(["type", "mode"]);
function withholdDeep(v, note) {
  if (typeof v === "string") return note;
  if (Array.isArray(v)) return v.map((item) => withholdDeep(item, note));
  if (isPlainObject2(v)) {
    return Object.fromEntries(
      Object.entries(v).map(([key, item]) => [key, typeof item === "string" && DISCRIMINATOR_KEYS.has(key) ? item : withholdDeep(item, note)])
    );
  }
  return v;
}

// src/coexist/chain.ts
var CHAIN_BUDGET_MS = 12e3;
async function maskChain(o) {
  let bridges;
  try {
    bridges = listMarkers(o.shared, o.session);
  } catch (err) {
    o.onError?.("*", err);
    return { kind: "withheld", shortfalls: [{ bridge: "*", reason: "unreadable", tickets: [] }] };
  }
  if (bridges.length === 0) return { kind: "none" };
  let output = o.output;
  let changed = false;
  const shortfalls = [];
  for (const bridge of bridges) {
    let entry;
    try {
      entry = bridge === o.self.bridge ? o.self : readEntry(o.shared, o.session, bridge);
    } catch (err) {
      o.onError?.(bridge, err);
      entry = void 0;
    }
    if (entry === void 0) {
      shortfalls.push({ bridge, reason: "unregistered", tickets: [] });
      continue;
    }
    let tickets;
    try {
      tickets = readMarker(o.shared, o.session, bridge);
    } catch (err) {
      o.onError?.(bridge, err);
      shortfalls.push({ bridge, reason: "unreadable", tickets: [] });
      continue;
    }
    if (tickets === void 0) continue;
    const pattern = ticketPattern(entry.ticket_prefix);
    if (tickets.length === 0 || !tickets.every((t) => pattern.test(t))) {
      shortfalls.push({ bridge, reason: "unreadable", tickets: [] });
      continue;
    }
    const remaining = o.deadline - o.now();
    if (remaining <= 0) {
      shortfalls.push({ bridge, reason: "failed", tickets });
      continue;
    }
    try {
      const answer = await o.ask(entry, o.session, tickets, output, remaining);
      if (!answer.known) {
        shortfalls.push({ bridge, reason: "missing", tickets: answer.missing });
        continue;
      }
      if (answer.changed) {
        output = answer.output;
        changed = true;
      }
    } catch (err) {
      o.onError?.(bridge, err);
      shortfalls.push({ bridge, reason: "failed", tickets });
    }
  }
  if (shortfalls.length > 0) return { kind: "withheld", shortfalls };
  return changed ? { kind: "masked", output } : { kind: "none" };
}
function shortfallText(s) {
  switch (s.reason) {
    case "missing":
    case "failed":
      return `${s.bridge}: call its release tool with ${s.tickets.length === 0 ? "the tickets of this session" : s.tickets.join(", ")} to stop masking`;
    case "unregistered":
      return `${s.bridge}: its masks cannot be reached in this session; the Bash output stays withheld until the session ends`;
    case "unreadable":
      return s.bridge === "*" ? "the masking markers of this session cannot be read; the Bash output stays withheld until the session ends" : `${s.bridge}: its masking marker cannot be read; the Bash output stays withheld until the session ends, or, when the marker is only empty, until its next redeem delivers a masked value`;
  }
}
function withheldNote(shortfalls) {
  return `[secret bridges: output withheld, masking failed; ${shortfalls.map(shortfallText).join("; ")}]`;
}
function withheldOutput(response, note) {
  try {
    return { output: withholdDeep(response, note), fallback: false };
  } catch {
    return { output: { stdout: note, stderr: note, interrupted: false, isImage: false }, fallback: true };
  }
}

// src/hooks/post-tool-use.ts
function replaced(updatedToolOutput) {
  return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput } };
}
function maskStep(bridge) {
  if (bridge === BRIDGE_NAME) return "mask";
  return bridge === "*" ? "marker" : "mask-peer";
}
async function postToolUse(ctx, ask = socketAsk(MAX_OUTPUT_BYTES)) {
  if (ctx.input["tool_name"] !== "Bash") return void 0;
  try {
    boardAfter(ctx);
  } catch (err) {
    logHookError(ctx.stateDir, "PostToolUse", "board", err);
  }
  const id = liveSessionId(ctx.input);
  if (id === void 0) return void 0;
  const response = ctx.input["tool_response"];
  const result = await maskChain({
    shared: ctx.sharedDir,
    session: id,
    self: ctx.self,
    output: response,
    ask,
    deadline: Date.now() + CHAIN_BUDGET_MS,
    now: Date.now,
    onError: (bridge, err) => logHookError(ctx.stateDir, "PostToolUse", maskStep(bridge), err)
  });
  if (result.kind === "none") return void 0;
  if (result.kind === "masked") return replaced(result.output);
  const { output, fallback } = withheldOutput(response, withheldNote(result.shortfalls));
  if (fallback) logHookError(ctx.stateDir, "PostToolUse", "withhold", new Error("response too deep"));
  return replaced(output);
}

// src/hooks/pre-tool-use.ts
var BRIDGE_TOOL = /^mcp__plugin_bitwarden-bridge_bw__(fields|issue_tickets|release)$/;
var BASH_TOOL = /^Bash$/;
var INJECTED = ["session_id", "transcript_path", "agent_id", "agent_type", "cwd"];
function preToolUse(ctx) {
  const tool = ctx.input["tool_name"];
  if (typeof tool === "string" && BASH_TOOL.test(tool)) {
    try {
      boardBefore(ctx);
    } catch (err) {
      logHookError(ctx.stateDir, "PreToolUse", "board", err);
    }
    return void 0;
  }
  const toolInput = ctx.input["tool_input"];
  if (typeof tool !== "string" || !BRIDGE_TOOL.test(tool) || !isPlainObject(toolInput)) return void 0;
  const updatedInput = {};
  for (const [key, value] of Object.entries(toolInput)) {
    if (!INJECTED.includes(key)) updatedInput[key] = value;
  }
  const sessionId = liveSessionId(ctx.input);
  if (sessionId !== void 0) updatedInput["session_id"] = sessionId;
  for (const key of ["transcript_path", "agent_type", "cwd"]) {
    const value = ctx.input[key];
    if (typeof value === "string" && value !== "") updatedInput[key] = value;
  }
  const agent = ctx.input["agent_id"];
  updatedInput["agent_id"] = typeof agent === "string" && agent !== "" ? agent : "main";
  return { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } };
}

// src/hooks/session-end.ts
import { rmSync as rmSync4 } from "node:fs";
async function sessionEnd(ctx, ask = brokerAsk(ctx, END_SESSION_TIMEOUT_MS)) {
  const id = liveSessionId(ctx.input);
  if (id === void 0) return void 0;
  try {
    const answer = await ask({ v: PROTOCOL_VERSION, op: "end_session", session: id });
    if (!answer.ok) throw new BrokerFailure(answer.code);
  } catch (err) {
    if (!(err instanceof BrokerError && err.code === "unavailable")) logHookError(ctx.stateDir, "SessionEnd", "end-session", err);
  }
  try {
    rmSync4(sessionDir(ctx.stateDir, id), { recursive: true, force: true });
  } catch (err) {
    logHookError(ctx.stateDir, "SessionEnd", "remove", err);
  }
  try {
    removeBridgeFiles(ctx.sharedDir, id, BRIDGE_NAME);
  } catch (err) {
    logHookError(ctx.stateDir, "SessionEnd", "shared", err);
  }
  return void 0;
}

// src/hooks/session-start.ts
import { appendFileSync as appendFileSync2, chmodSync as chmodSync2, lstatSync as lstatSync3, mkdirSync as mkdirSync4, readdirSync as readdirSync3, readFileSync as readFileSync5, rmSync as rmSync5, statSync as statSync6 } from "node:fs";
import { join as join9 } from "node:path";

// src/session-lifetime.ts
var SESSION_FORGET_MS = 7 * 24 * 60 * 60 * 1e3;
var FORGET_SCAN_MS = 10 * 60 * 1e3;
var SWEEP_AGE_MS = SESSION_FORGET_MS + 60 * 60 * 1e3;

// src/hooks/diagnostics.ts
import { accessSync as accessSync2, constants as constants2, statSync as statSync5 } from "node:fs";
import { delimiter as delimiter2, join as join8 } from "node:path";

// src/broker/backend.ts
var BackendError = class extends Error {
  name = "BackendError";
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};

// src/broker/bw-binary.ts
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync as statSync4 } from "node:fs";
import { delimiter, isAbsolute as isAbsolute5, join as join7 } from "node:path";
var SYSTEM_FILES = {
  realpath: (p) => realpathSync(p),
  isExecutableFile: (p) => {
    try {
      if (!statSync4(p).isFile()) return false;
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  head: (p, n) => {
    const fd = openSync(p, "r");
    try {
      const buf = Buffer.alloc(n);
      return buf.subarray(0, readSync(fd, buf, 0, n, 0)).toString("latin1");
    } finally {
      closeSync(fd);
    }
  }
};
var INSTALL_HINT = "Install @bitwarden/cli 2026.11.2 or later, or set the bw_path setting.";
function found(path, files) {
  try {
    return { path, real: files.realpath(path) };
  } catch {
    throw new BackendError("bw_missing", `The bridge could not resolve ${path}. ${INSTALL_HINT}`);
  }
}
function bwPathFromSetting(raw) {
  return raw === void 0 || raw === "" || /^\$\{[^}]*\}$/.test(raw) ? void 0 : raw;
}
function findBw(setting, path, files = SYSTEM_FILES) {
  if (setting !== void 0 && setting !== "") {
    if (!isAbsolute5(setting)) throw new BackendError("bw_missing", "The bw_path setting must be an absolute path.");
    if (!files.isExecutableFile(setting)) throw new BackendError("bw_missing", `No executable file at the bw_path setting (${setting}).`);
    return found(setting, files);
  }
  for (const dir of (path ?? "").split(delimiter)) {
    if (!isAbsolute5(dir)) continue;
    const candidate = join7(dir, "bw");
    if (files.isExecutableFile(candidate)) return found(candidate, files);
  }
  throw new BackendError("bw_missing", `The Bitwarden CLI (bw) was not found on PATH. ${INSTALL_HINT}`);
}

// src/hooks/diagnostics.ts
function isFile(path) {
  try {
    return statSync5(path).isFile();
  } catch {
    return false;
  }
}
var SYSTEM_PROBE = {
  platform: process.platform,
  isFile,
  isExecutable(path) {
    if (!isFile(path)) return false;
    try {
      accessSync2(path, constants2.X_OK);
      return true;
    } catch {
      return false;
    }
  }
};
var INSTALL_COMMAND = "install it with `npm install -g @bitwarden/cli` (2026.11.2 or later)";
function bwPathSetting(env) {
  for (const name of ["CLAUDE_PLUGIN_OPTION_BW_PATH", "BW_BRIDGE_BW_PATH"]) {
    const value = bwPathFromSetting(env[name]);
    if (value !== void 0) return value;
  }
  return void 0;
}
function bwMissing(env, probe) {
  const files = {
    // Only whether an executable file is there matters here; the broker resolves the real path.
    realpath: (p) => p,
    isExecutableFile: (p) => probe.isExecutable(p),
    head: () => ""
  };
  const setting = bwPathSetting(env);
  try {
    findBw(setting, env["PATH"], files);
    return void 0;
  } catch (err) {
    if (!(err instanceof BackendError)) throw err;
    return setting === void 0 ? `the Bitwarden CLI (bw) was not found on PATH; ${INSTALL_COMMAND}, or set the bw_path setting to its absolute path.` : `the bw_path setting (${setting}) does not name an executable file; correct the setting, or ${INSTALL_COMMAND}.`;
  }
}
function onPath(command, env, probe) {
  const dirs = (env["PATH"] ?? "").split(delimiter2).filter((dir) => dir !== "");
  return dirs.some((dir) => probe.isExecutable(join8(dir, command)));
}
function missingDependencies(env, probe) {
  const missing = [];
  switch (probe.platform) {
    case "darwin": {
      if (!probe.isExecutable("/usr/bin/osascript")) {
        missing.push({
          text: "/usr/bin/osascript is missing, so the approval window cannot open; it ships with macOS, so check the system installation.",
          stops: "redeem"
        });
      }
      break;
    }
    case "linux": {
      if (!onPath("zenity", env, probe)) {
        missing.push({
          text: "zenity is not on PATH, so the approval window cannot open; install it with the package manager (for example `apt install zenity` or `dnf install zenity`).",
          stops: "redeem"
        });
      }
      break;
    }
    default:
      missing.push({ text: `this platform (${probe.platform}) is not supported; only macOS and Linux are.`, stops: "all" });
      return missing;
  }
  const bw = bwMissing(env, probe);
  if (bw !== void 0) missing.push({ text: bw, stops: "all" });
  return missing;
}
function diagnosticsOutput(missing) {
  if (missing.length === 0) return void 0;
  const message = `bitwarden-bridge: ${missing.map((m) => m.text).join(" ")}`;
  const effect = missing.some((m) => m.stops === "all") ? "bitwarden-bridge tickets cannot be issued or redeemed." : "bitwarden-bridge tickets can be issued but not redeemed: every redeem needs the approval window.";
  return {
    systemMessage: message,
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: `${message} Until this is fixed, ${effect}`
    }
  };
}

// src/hooks/session-start.ts
function shellQuote(s) {
  return `'${s.replace(/'/g, "'\\''")}'`;
}
function inDoubleQuotes(s) {
  return s.replace(/[\\"$`]/g, "\\$&");
}
function pathLine(pluginRoot) {
  return `export PATH="${inDoubleQuotes(pluginRoot)}/bin:$PATH"`;
}
function stateDirLine(stateDir) {
  return `export BW_BRIDGE_STATE_DIR=${shellQuote(stateDir)}`;
}
function sharedDirLine(shared) {
  return `export CLAUDE_SECRET_BRIDGES_DIR=${shellQuote(shared)}`;
}
function exitTrapLine(pluginRoot) {
  const quoted = shellQuote(join9(pluginRoot, "bin", "exit-trap.sh"));
  return `[ -f ${quoted} ] && . ${quoted}`;
}
function errCode4(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}
function holdsStatement(content, statement) {
  return `
${content}
`.includes(`
${statement}
`);
}
function appendLine(file, statement) {
  let current = "";
  try {
    current = readFileSync5(file, "utf8");
  } catch (err) {
    if (errCode4(err) !== "ENOENT") throw err;
  }
  if (holdsStatement(current, statement)) return;
  const separator = current === "" || current.endsWith("\n") ? "" : "\n";
  appendFileSync2(file, `${separator}${statement}
`);
}
function lastSeen(stateDir, id, dirMtimeMs) {
  try {
    return statSync6(lastSeenPath(stateDir, id)).mtimeMs;
  } catch {
    return dirMtimeMs;
  }
}
function sweepSessions(stateDir, keep, now) {
  let names;
  try {
    names = readdirSync3(sessionsDir(stateDir));
  } catch (err) {
    if (errCode4(err) === "ENOENT") return;
    throw err;
  }
  for (const name of names) {
    if (!isSessionId(name)) continue;
    const dir = sessionDir(stateDir, name);
    try {
      const stat = lstatSync3(dir);
      if (!stat.isDirectory()) continue;
      if (name !== keep && now - lastSeen(stateDir, name, stat.mtimeMs) > SWEEP_AGE_MS) rmSync5(dir, { recursive: true, force: true });
    } catch (err) {
      logHookError(stateDir, "SessionStart", "sweep", err);
    }
  }
}
function sessionStart(ctx, probe = SYSTEM_PROBE, now = Date.now()) {
  const id = liveSessionId(ctx.input);
  if (id !== void 0) {
    try {
      const dir = sessionDir(ctx.stateDir, id);
      mkdirSync4(dir, { recursive: true, mode: 448 });
      chmodSync2(dir, 448);
      touchLastSeen(ctx.stateDir, id, now);
      const cwd = ctx.input["cwd"];
      const startDir = typeof cwd === "string" && cwd !== "" ? cwd : readSessionInfo(ctx.stateDir, id).cwd;
      writeSessionInfo(ctx.stateDir, id, { ...startDir === void 0 ? {} : { cwd: startDir }, sharedDir: ctx.sharedDir });
    } catch (err) {
      logHookError(ctx.stateDir, "SessionStart", "session", err);
    }
    try {
      const shared = sharedSessionDir(ctx.sharedDir, id);
      mkdirSync4(shared, { recursive: true, mode: 448 });
      chmodSync2(ctx.sharedDir, 448);
      chmodSync2(shared, 448);
    } catch (err) {
      logHookError(ctx.stateDir, "SessionStart", "shared", err);
    }
    try {
      writeEntry2(ctx.sharedDir, id, ctx.self);
    } catch (err) {
      logHookError(ctx.stateDir, "SessionStart", "registry", err);
    }
    try {
      const envFile = ctx.env["CLAUDE_ENV_FILE"];
      if (envFile !== void 0 && envFile !== "") {
        appendLine(envFile, stateDirLine(ctx.stateDir));
        appendLine(envFile, sharedDirLine(ctx.sharedDir));
        if (ctx.pluginRoot !== "") {
          appendLine(envFile, pathLine(ctx.pluginRoot));
          appendLine(envFile, exitTrapLine(ctx.pluginRoot));
        }
      }
    } catch (err) {
      logHookError(ctx.stateDir, "SessionStart", "env", err);
    }
  }
  try {
    sweepSessions(ctx.stateDir, id, now);
  } catch (err) {
    logHookError(ctx.stateDir, "SessionStart", "sweep", err);
  }
  sweepShared(ctx.sharedDir, id, now, SWEEP_AGE_MS, (err) => logHookError(ctx.stateDir, "SessionStart", "shared-sweep", err));
  return diagnosticsOutput(missingDependencies(ctx.env, probe));
}

// src/hooks/run.ts
async function dispatch(ctx) {
  switch (ctx.input["hook_event_name"]) {
    case "SessionStart":
      return sessionStart(ctx);
    case "PreToolUse":
      return preToolUse(ctx);
    case "PostToolUse":
      return postToolUse(ctx);
    case "PostToolUseFailure":
      return postToolUseFailure(ctx);
    case "Stop":
    case "SubagentStop":
      return stop(ctx);
    case "SessionEnd":
      return sessionEnd(ctx);
    default:
      return void 0;
  }
}
function keepSession(ctx, now = Date.now(), fail = (step, err) => logHookError(ctx.stateDir, ctx.input["hook_event_name"], step, err)) {
  const id = liveSessionId(ctx.input);
  if (id === void 0 || ctx.input["hook_event_name"] === "SessionEnd") return;
  try {
    touchLastSeen(ctx.stateDir, id, now);
  } catch (err) {
    fail("touch", err);
  }
  try {
    touchEntry(ctx.sharedDir, id, BRIDGE_NAME, now);
  } catch (err) {
    fail("registry", err);
  }
  try {
    pruneStale(ctx.stateDir, id, now);
  } catch (err) {
    fail("prune", err);
  }
}
async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}
async function runHook(io) {
  let stateDir;
  try {
    stateDir = resolveStateDir(io.env);
  } catch {
    return;
  }
  let event;
  try {
    const parsed = JSON.parse(await readAll(io.stdin));
    if (!isPlainObject(parsed)) return;
    const input = parsed;
    event = input["hook_event_name"];
    const ctx = {
      input,
      stateDir,
      sharedDir: sharedDir(io.env),
      self: { bridge: BRIDGE_NAME, socket: brokerSocketPath(stateDir, io.env), v: PROTOCOL_VERSION, ticket_prefix: TICKET_PREFIX },
      pluginRoot: io.env["CLAUDE_PLUGIN_ROOT"] ?? "",
      env: io.env
    };
    keepSession(ctx);
    const output = await dispatch(ctx);
    if (output !== void 0) io.write(`${JSON.stringify(output)}
`);
  } catch (err) {
    logHookError(stateDir, event, "run", err);
  }
}

// src/hooks/main.ts
process.stdout.on("error", () => {
});
await runHook({ stdin: process.stdin, env: process.env, write: (text) => process.stdout.write(text) }).catch(() => {
});
process.exitCode = 0;

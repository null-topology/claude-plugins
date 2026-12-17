// src/cli/main.ts
import { fstatSync, statSync } from "node:fs";

// src/cli/redeem.ts
import { isAbsolute as isAbsolute4 } from "node:path";

// src/coexist/paths.ts
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
var SHARED_DIR_NAME = "claude-secret-bridges";
var BRIDGE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
var TICKET_PREFIX_PATTERN = /^[a-z]{2,3}_$/;
var SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
function sharedDir(env = process.env) {
  const xdg = env["XDG_STATE_HOME"];
  if (xdg !== void 0 && isAbsolute(xdg)) return join(xdg, SHARED_DIR_NAME);
  const home = env["HOME"] !== void 0 && env["HOME"] !== "" ? env["HOME"] : homedir();
  return join(home, ".local", "state", SHARED_DIR_NAME);
}
function checked(value, pattern, what) {
  if (!pattern.test(value)) throw new TypeError(`Invalid ${what} ${JSON.stringify(value)}`);
  return value;
}
function sharedSessionsDir(shared) {
  return join(shared, "sessions");
}
function sharedSessionDir(shared, session) {
  return join(sharedSessionsDir(shared), checked(session, SESSION_ID_PATTERN, "session id"));
}
function registryDir(shared, session) {
  return join(sharedSessionDir(shared, session), "bridges");
}
function registryPath(shared, session, bridge) {
  return join(registryDir(shared, session), `${checked(bridge, BRIDGE_NAME_PATTERN, "bridge name")}.json`);
}
function ticketPattern(prefix) {
  return new RegExp(`^${checked(prefix, TICKET_PREFIX_PATTERN, "ticket prefix")}[a-z2-7]{16}$`);
}

// src/coexist/registry.ts
import { readFileSync, rmSync, utimesSync } from "node:fs";
import { isAbsolute as isAbsolute2 } from "node:path";

// src/coexist/files.ts
function errCode(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}

// src/coexist/registry.ts
var KEYS = ["bridge", "socket", "v", "ticket_prefix"];
function validEntry(value, bridge) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const o = value;
  const keys = Object.keys(o);
  if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k))) return false;
  return o["bridge"] === bridge && BRIDGE_NAME_PATTERN.test(bridge) && typeof o["socket"] === "string" && isAbsolute2(o["socket"]) && Number.isInteger(o["v"]) && o["v"] >= 1 && o["v"] <= 1e3 && typeof o["ticket_prefix"] === "string" && TICKET_PREFIX_PATTERN.test(o["ticket_prefix"]);
}
function readEntry(shared, session, bridge) {
  let text;
  try {
    text = readFileSync(registryPath(shared, session, bridge), "utf8");
  } catch (err) {
    if (errCode(err) === "ENOENT") return void 0;
    throw err;
  }
  try {
    const parsed = JSON.parse(text);
    return validEntry(parsed, bridge) ? parsed : void 0;
  } catch {
    return void 0;
  }
}

// src/mcp/broker-client.ts
import { lstatSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join as join3 } from "node:path";

// src/paths.ts
import { isAbsolute as isAbsolute3, join as join2, resolve } from "node:path";

// src/version.ts
var PROTOCOL_VERSION = 1;

// src/paths.ts
var STATE_DIR_NAME = "bitwarden-bridge";
var MAX_SOCKET_PATH_BYTES = 100;
var SESSION_ID_PATTERN2 = /^[A-Za-z0-9_-]{1,128}$/;
function isSessionId(value) {
  return SESSION_ID_PATTERN2.test(value);
}
var TICKET_PREFIX = "bwt_";
function socketPath(stateDir, uid, tmp, runtimeDir) {
  const name = `broker-v${PROTOCOL_VERSION}.sock`;
  const preferred = join2(stateDir, "run", name);
  if (Buffer.byteLength(preferred) <= MAX_SOCKET_PATH_BYTES) {
    return preferred;
  }
  if (runtimeDir !== void 0 && isAbsolute3(runtimeDir)) {
    const runtime = join2(runtimeDir, STATE_DIR_NAME, name);
    if (Buffer.byteLength(runtime) <= MAX_SOCKET_PATH_BYTES) {
      return runtime;
    }
  }
  return join2(tmp, `${STATE_DIR_NAME}-${uid}`, name);
}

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
function lineReader(stream, maxBytes = MAX_LINE_BYTES) {
  let max = maxBytes;
  const lines = [];
  let partial = [];
  let partialSize = 0;
  let ended = false;
  let failure;
  let wake;
  const notify = () => {
    const resolve2 = wake;
    wake = void 0;
    resolve2?.();
  };
  const tooLong = () => {
    failure = new FrameError(`No newline within ${max} bytes`);
    stream.off("data", onData);
    stream.pause();
  };
  const onData = (chunk) => {
    let bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10)) {
      if (partialSize + end > max) {
        tooLong();
        notify();
        return;
      }
      partial.push(bytes.subarray(0, end));
      lines.push(Buffer.concat(partial, partialSize + end).toString("utf8"));
      partial = [];
      partialSize = 0;
      bytes = bytes.subarray(end + 1);
    }
    partial.push(bytes);
    partialSize += bytes.length;
    if (partialSize > max) tooLong();
    notify();
  };
  const onEnd = () => {
    ended = true;
    notify();
  };
  stream.on("data", onData);
  stream.once("end", onEnd);
  stream.once("close", onEnd);
  stream.once("error", onEnd);
  return {
    async next() {
      for (; ; ) {
        const line = lines.shift();
        if (line !== void 0 && Buffer.byteLength(line) > max) tooLong();
        else if (line !== void 0) return line;
        if (failure !== void 0) throw failure;
        if (ended) return null;
        await new Promise((resolve2) => {
          wake = resolve2;
        });
      }
    },
    limit(bytes) {
      max = bytes;
      if (failure === void 0 && partialSize > max) {
        tooLong();
        notify();
      }
    }
  };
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
function parseEntry(v) {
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
    const entry = parseEntry(f);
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
      const list = [];
      for (const r of results) {
        if (!isObject(r) || !isString(r["ticket"])) return null;
        const result = r["result"];
        if (!RELEASE_RESULTS.includes(result)) return null;
        list.push({ ticket: r["ticket"], result });
      }
      return { ok: true, op, results: list };
    }
    case "end_session":
      return { ok: true, op };
  }
}
function encodeAck(op) {
  return encodeLine({ v: PROTOCOL_VERSION, op });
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
  const dir = lstatIfPresent(lstat, dirname(path));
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
  return new Promise((resolve2, reject) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve2(socket);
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

// src/cli/redeem.ts
var EXIT_CODES = {
  usage: 2,
  denied: 10,
  expired: 11,
  busy: 12,
  not_owner: 13,
  other_agent: 14,
  no_command: 15,
  unknown: 16,
  used: 17,
  voided: 18,
  field_gone: 19,
  broker_down: 20,
  not_delivered: 21,
  not_set_up: 22,
  locked: 23,
  not_logged_in: 24,
  bw_missing: 25,
  bw_too_old: 26,
  no_permission: 27,
  peer_outdated: 28,
  timeout: 29
  // 30 is retired: it was used once and is not given to another code.
};
var OTHER_FAILURE_EXIT = 1;
var USAGE = "usage: bw-bridge redeem <ticket>";
var NOT_SET_UP_MESSAGE = "BW_BRIDGE_STATE_DIR is not set, so this shell lacks the setup of the plugin's SessionStart hook (the session started or was cleared while an older version was loaded); nothing was sent and the ticket is unchanged: ask the user to run /reload-plugins and then /clear, or to restart the session";
var BROKER_DOWN_MESSAGE = "The bitwarden-bridge broker is not reachable; if it stopped, its tickets are gone: call issue_tickets for a new one";
var PROTOCOL_MESSAGE = "The broker sent an answer bw-bridge does not understand";
var PEER_BRIDGE = "1password-bridge";
var PEER_OUTDATED_MESSAGE = "1password-bridge is active in this session in a version older than 0.4.0, which cannot mask Bitwarden values; nothing was sent and the ticket is unchanged: ask the user to update 1password-bridge to 0.4.0 or later, then run /reload-plugins and /clear";
function sessionSharedDir(env) {
  const exported = env["CLAUDE_SECRET_BRIDGES_DIR"];
  return exported !== void 0 && isAbsolute4(exported) ? exported : sharedDir(env);
}
function peerOutdated(env, session) {
  const peerState = env["OP_BRIDGE_STATE_DIR"];
  if (peerState === void 0 || peerState === "") return false;
  try {
    return readEntry(sessionSharedDir(env), session, PEER_BRIDGE) === void 0;
  } catch {
    return true;
  }
}
function exitFor(code) {
  return Object.hasOwn(EXIT_CODES, code) ? EXIT_CODES[code] : OTHER_FAILURE_EXIT;
}
function oneLine(s) {
  return s.replace(/\s+/g, " ").trim();
}
function writeOut(out, text) {
  return new Promise((resolve2) => {
    out.on("error", () => resolve2(false));
    try {
      out.write(text, (err) => resolve2(err === null || err === void 0));
    } catch {
      resolve2(false);
    }
  });
}
async function finish(socket, closed, ack) {
  if (!socket.destroyed) socket.end(encodeAck(ack));
  await closed;
}
async function runCli(argv, io) {
  const failed = (code, message) => {
    io.writeError(`bw-bridge: ${code}: ${oneLine(message)}`);
    return exitFor(code);
  };
  const ticket = argv[1];
  if (argv.length !== 2 || argv[0] !== "redeem" || ticket === void 0 || !TICKET_ID_PATTERN.test(ticket)) {
    io.writeError(USAGE);
    return EXIT_CODES.usage;
  }
  const session = io.env["CLAUDE_CODE_SESSION_ID"];
  if (session === void 0 || session === "") {
    return failed("not_owner", "CLAUDE_CODE_SESSION_ID is not set; run bw-bridge inside a Bash command of the Claude Code session that issued the ticket");
  }
  if (!isSessionId(session)) {
    return failed("not_owner", "CLAUDE_CODE_SESSION_ID is not a Claude Code session id; run bw-bridge inside a Bash command of the Claude Code session that issued the ticket");
  }
  if (io.stdoutDiscarded()) {
    return failed("usage", 'stdout is closed or /dev/null, so the value would be lost; nothing was sent: capture it with "$(bw-bridge redeem <ticket>)"');
  }
  const stateDir = io.env["BW_BRIDGE_STATE_DIR"];
  if (stateDir === void 0 || stateDir === "") return failed("not_set_up", NOT_SET_UP_MESSAGE);
  if (peerOutdated(io.env, session)) return failed("peer_outdated", PEER_OUTDATED_MESSAGE);
  let socket;
  try {
    socket = await connectSocket(brokerSocketPath(stateDir, io.env));
  } catch (err) {
    if (err instanceof BrokerError && err.code === "untrusted") return failed("untrusted", err.message);
    return failed("broker_down", BROKER_DOWN_MESSAGE);
  }
  socket.on("error", () => {
  });
  const closed = new Promise((resolve2) => socket.once("close", () => resolve2()));
  const lines = lineReader(socket);
  socket.write(encodeLine({ v: PROTOCOL_VERSION, op: "redeem", ticket, session }));
  const line = await lines.next().catch(() => void 0);
  if (line === null) {
    socket.destroy();
    return failed("broker_down", BROKER_DOWN_MESSAGE);
  }
  const response = line === void 0 ? null : parseResponse(line, "redeem");
  if (response === null || response.ok && response.op !== "redeem") {
    socket.destroy();
    return failed("protocol", PROTOCOL_MESSAGE);
  }
  if (!response.ok) {
    socket.destroy();
    return failed(response.code, response.message);
  }
  socket.write(encodeAck("received"));
  const written = await writeOut(io.stdout, response.value);
  await finish(socket, closed, written ? "delivered" : "not_delivered");
  return written ? 0 : failed(
    "not_delivered",
    "Delivering the value to stdout failed; the ticket can be redeemed again while its 10 minutes last, unless it was released or the broker had stopped waiting for this redeem (then it is used)"
  );
}

// src/cli/main.ts
function stdoutDiscarded() {
  let out;
  try {
    out = fstatSync(1);
  } catch {
    return true;
  }
  if (!out.isCharacterDevice()) return false;
  try {
    return out.rdev === statSync("/dev/null").rdev;
  } catch {
    return false;
  }
}
process.exitCode = await runCli(process.argv.slice(2), {
  env: process.env,
  stdout: process.stdout,
  stdoutDiscarded,
  writeError: (line) => process.stderr.write(`${line}
`)
});

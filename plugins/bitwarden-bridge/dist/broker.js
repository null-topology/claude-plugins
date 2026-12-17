// src/broker/main.ts
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

// src/coexist/paths.ts
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
var SHARED_DIR_NAME = "claude-secret-bridges";
var BRIDGE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
var TICKET_PREFIX_PATTERN = /^[a-z]{2,3}_$/;
var SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
function sharedDir(env2 = process.env) {
  const xdg = env2["XDG_STATE_HOME"];
  if (xdg !== void 0 && isAbsolute(xdg)) return join(xdg, SHARED_DIR_NAME);
  const home = env2["HOME"] !== void 0 && env2["HOME"] !== "" ? env2["HOME"] : homedir();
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
function markerDir(shared, session) {
  return join(sharedSessionDir(shared, session), "masked");
}
function markerPath(shared, session, bridge) {
  return join(markerDir(shared, session), checked(bridge, BRIDGE_NAME_PATTERN, "bridge name"));
}
function ticketPattern(prefix) {
  return new RegExp(`^${checked(prefix, TICKET_PREFIX_PATTERN, "ticket prefix")}[a-z2-7]{16}$`);
}

// src/paths.ts
import { homedir as homedir2 } from "node:os";
import { isAbsolute as isAbsolute2, join as join2, resolve } from "node:path";

// src/version.ts
var PROTOCOL_VERSION = 1;

// src/paths.ts
var STATE_DIR_NAME = "bitwarden-bridge";
var MAX_SOCKET_PATH_BYTES = 100;
var SESSION_ID_PATTERN2 = /^[A-Za-z0-9_-]{1,128}$/;
function resolveStateDir(env2 = process.env) {
  const pluginData = env2.CLAUDE_PLUGIN_DATA;
  if (pluginData !== void 0 && pluginData !== "") {
    return resolve(pluginData);
  }
  const xdgState = env2.XDG_STATE_HOME;
  if (xdgState !== void 0 && isAbsolute2(xdgState)) {
    return join2(xdgState, STATE_DIR_NAME);
  }
  const home = env2.HOME !== void 0 && env2.HOME !== "" ? env2.HOME : homedir2();
  return join2(home, ".local", "state", STATE_DIR_NAME);
}
function isSessionId(value) {
  return SESSION_ID_PATTERN2.test(value);
}
function sessionsDir(stateDir2) {
  return join2(stateDir2, "sessions");
}
function sessionDir(stateDir2, sessionId) {
  if (!isSessionId(sessionId)) {
    throw new TypeError(`Invalid session id ${JSON.stringify(sessionId)}`);
  }
  return join2(sessionsDir(stateDir2), sessionId);
}
function boardDir(stateDir2, id) {
  return join2(sessionDir(stateDir2, id), "board");
}
var BRIDGE_NAME = "bitwarden-bridge";
var TICKET_PREFIX = "bwt_";
function sessionInfoPath(stateDir2, id) {
  return join2(sessionDir(stateDir2, id), "session.json");
}
function socketPath(stateDir2, uid, tmp, runtimeDir) {
  const name = `broker-v${PROTOCOL_VERSION}.sock`;
  const preferred = join2(stateDir2, "run", name);
  if (Buffer.byteLength(preferred) <= MAX_SOCKET_PATH_BYTES) {
    return preferred;
  }
  if (runtimeDir !== void 0 && isAbsolute2(runtimeDir)) {
    const runtime = join2(runtimeDir, STATE_DIR_NAME, name);
    if (Buffer.byteLength(runtime) <= MAX_SOCKET_PATH_BYTES) {
      return runtime;
    }
  }
  return join2(tmp, `${STATE_DIR_NAME}-${uid}`, name);
}

// src/broker/backend.ts
var BackendError = class extends Error {
  name = "BackendError";
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};

// src/fields.ts
var ITEM_TYPES = {
  1: { name: "Login", group: "login" },
  2: { name: "Secure note" },
  3: { name: "Card", group: "card" },
  4: { name: "Identity", group: "identity" },
  5: { name: "SSH key", group: "ssh" },
  6: { name: "Bank account", group: "bank" },
  7: { name: "Driver's license", group: "license" },
  8: { name: "Passport", group: "passport" }
};
var TYPE_OBJECTS = {
  1: "login",
  2: "secureNote",
  3: "card",
  4: "identity",
  5: "sshKey",
  6: "bankAccount",
  7: "driversLicense",
  8: "passport"
};
var STANDARD_FIELDS = [
  ["login", "username", "login", "username", "plain", 100],
  ["login", "password", "login", "password", "secret", 101],
  ["card", "holder", "card", "cardholderName", "plain", 300],
  ["card", "exp-month", "card", "expMonth", "plain", 301],
  ["card", "exp-year", "card", "expYear", "plain", 302],
  ["card", "code", "card", "code", "secret", 303],
  ["card", "brand", "card", "brand", "plain", 304],
  ["card", "number", "card", "number", "secret", 305],
  ["identity", "title", "identity", "title", "plain", 400],
  ["identity", "middle-name", "identity", "middleName", "plain", 401],
  ["identity", "address1", "identity", "address1", "plain", 402],
  ["identity", "address2", "identity", "address2", "plain", 403],
  ["identity", "address3", "identity", "address3", "plain", 404],
  ["identity", "city", "identity", "city", "plain", 405],
  ["identity", "state", "identity", "state", "plain", 406],
  ["identity", "postal-code", "identity", "postalCode", "plain", 407],
  ["identity", "country", "identity", "country", "plain", 408],
  ["identity", "company", "identity", "company", "plain", 409],
  ["identity", "email", "identity", "email", "plain", 410],
  ["identity", "phone", "identity", "phone", "plain", 411],
  ["identity", "ssn", "identity", "ssn", "secret", 412],
  ["identity", "username", "identity", "username", "plain", 413],
  ["identity", "passport-number", "identity", "passportNumber", "secret", 414],
  ["identity", "license-number", "identity", "licenseNumber", "secret", 415],
  ["identity", "first-name", "identity", "firstName", "plain", 416],
  ["identity", "last-name", "identity", "lastName", "plain", 417],
  ["ssh", "private-key", "sshKey", "privateKey", "secret", void 0],
  ["ssh", "public-key", "sshKey", "publicKey", "plain", void 0],
  ["ssh", "fingerprint", "sshKey", "keyFingerprint", "plain", void 0],
  ["bank", "bank-name", "bankAccount", "bankName", "plain", void 0],
  ["bank", "name-on-account", "bankAccount", "nameOnAccount", "plain", void 0],
  ["bank", "account-type", "bankAccount", "accountType", "plain", void 0],
  ["bank", "account-number", "bankAccount", "accountNumber", "secret", void 0],
  ["bank", "routing-number", "bankAccount", "routingNumber", "plain", void 0],
  ["bank", "branch-number", "bankAccount", "branchNumber", "plain", void 0],
  ["bank", "pin", "bankAccount", "pin", "secret", void 0],
  ["bank", "swift-code", "bankAccount", "swiftCode", "plain", void 0],
  ["bank", "iban", "bankAccount", "iban", "secret", void 0],
  ["bank", "contact-phone", "bankAccount", "bankContactPhone", "plain", void 0],
  ["license", "first-name", "driversLicense", "firstName", "plain", void 0],
  ["license", "middle-name", "driversLicense", "middleName", "plain", void 0],
  ["license", "last-name", "driversLicense", "lastName", "plain", void 0],
  ["license", "date-of-birth", "driversLicense", "dateOfBirth", "plain", void 0],
  ["license", "number", "driversLicense", "licenseNumber", "secret", void 0],
  ["license", "issuing-country", "driversLicense", "issuingCountry", "plain", void 0],
  ["license", "issuing-state", "driversLicense", "issuingState", "plain", void 0],
  ["license", "issue-date", "driversLicense", "issueDate", "plain", void 0],
  ["license", "expiration-date", "driversLicense", "expirationDate", "plain", void 0],
  ["license", "issuing-authority", "driversLicense", "issuingAuthority", "plain", void 0],
  ["license", "class", "driversLicense", "licenseClass", "plain", void 0],
  ["passport", "surname", "passport", "surname", "plain", void 0],
  ["passport", "given-name", "passport", "givenName", "plain", void 0],
  ["passport", "date-of-birth", "passport", "dateOfBirth", "plain", void 0],
  ["passport", "sex", "passport", "sex", "plain", void 0],
  ["passport", "birth-place", "passport", "birthPlace", "plain", void 0],
  ["passport", "nationality", "passport", "nationality", "plain", void 0],
  ["passport", "issuing-country", "passport", "issuingCountry", "plain", void 0],
  ["passport", "number", "passport", "passportNumber", "secret", void 0],
  ["passport", "type", "passport", "passportType", "plain", void 0],
  ["passport", "national-id", "passport", "nationalIdentificationNumber", "secret", void 0],
  ["passport", "issuing-authority", "passport", "issuingAuthority", "plain", void 0],
  ["passport", "issue-date", "passport", "issueDate", "plain", void 0],
  ["passport", "expiration-date", "passport", "expirationDate", "plain", void 0]
];
var STANDARD_KEYS = (() => {
  const keys = { login: [], card: [], identity: [], ssh: [], bank: [], license: [], passport: [] };
  for (const [group, key] of STANDARD_FIELDS) keys[group].push(key);
  return keys;
})();
var LINKED_IDS = new Map(
  STANDARD_FIELDS.filter((row) => row[5] !== void 0).map((row) => [row[5], row])
);
var FULL_NAME = 418;
var CUSTOM_FIELD_TYPES = { 0: "Text", 1: "Hidden", 2: "Boolean", 3: "Linked" };
var OBJECT_PROPERTIES = (() => {
  const m = /* @__PURE__ */ new Map();
  for (const row of STANDARD_FIELDS) {
    const list2 = m.get(row[2]) ?? [];
    list2.push(row[3]);
    m.set(row[2], list2);
  }
  return m;
})();
var SHAPE = "bw returned an item in an unexpected shape";
var SEALED = "bw returned this item in a form the bridge does not read";
function shape() {
  return new BackendError("internal", SHAPE);
}
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function raw(value) {
  if (value === void 0 || value === null || typeof value === "string") return value;
  throw shape();
}
function optionalId(value) {
  const v = raw(value);
  return v === void 0 || v === null ? null : v;
}
function typeObject(value, properties, extra = []) {
  if (value === void 0 || value === null) return void 0;
  const o = record(value);
  if (o === void 0) throw shape();
  const out = {};
  for (const p of [...properties, ...extra]) {
    const v = raw(o[p]);
    if (v !== void 0) out[p] = v;
  }
  return out;
}
function customField(value) {
  const f = record(value);
  if (f === void 0) throw shape();
  const type = f["type"];
  if (type !== 0 && type !== 1 && type !== 2 && type !== 3) throw shape();
  const linkedId = f["linkedId"];
  if (linkedId !== void 0 && linkedId !== null && (typeof linkedId !== "number" || !Number.isInteger(linkedId))) throw shape();
  return { name: raw(f["name"]) ?? "", value: raw(f["value"]), type, linkedId: linkedId ?? void 0 };
}
function parseItem(input) {
  const o = record(input);
  if (o === void 0) throw shape();
  const type = o["type"];
  if (typeof type !== "number" || !Number.isInteger(type)) throw shape();
  const objectName = TYPE_OBJECTS[type];
  if (o["data"] !== void 0 && (objectName === void 0 || o[objectName] === void 0 || o[objectName] === null)) {
    throw new BackendError("internal", SEALED);
  }
  const id = o["id"];
  const name = o["name"];
  const revisionDate = o["revisionDate"];
  if (typeof id !== "string" || id === "" || typeof name !== "string" || typeof revisionDate !== "string") throw shape();
  const collections = o["collectionIds"] ?? [];
  if (!Array.isArray(collections) || !collections.every((c) => typeof c === "string")) throw shape();
  const reprompt = o["reprompt"] ?? 0;
  if (typeof reprompt !== "number") throw shape();
  const fields = o["fields"] ?? [];
  if (!Array.isArray(fields)) throw shape();
  const objects = {};
  for (const [objName, properties] of OBJECT_PROPERTIES) {
    const parsed2 = typeObject(o[objName], properties, objName === "login" ? ["totp"] : []);
    if (parsed2 !== void 0) objects[objName] = parsed2;
  }
  let totp;
  let uris = [];
  const loginObject = objects.login;
  if (loginObject !== void 0) {
    totp = loginObject["totp"];
    delete loginObject["totp"];
    const list2 = (record(o["login"]) ?? {})["uris"] ?? [];
    if (!Array.isArray(list2)) throw shape();
    uris = list2.map((u) => {
      const r = record(u);
      if (r === void 0) throw shape();
      return raw(r["uri"]);
    });
  }
  return {
    id,
    organizationId: optionalId(o["organizationId"]),
    folderId: optionalId(o["folderId"]),
    collectionIds: [...collections],
    type,
    name,
    notes: raw(o["notes"]),
    reprompt,
    revisionDate,
    deletedDate: raw(o["deletedDate"]) ?? null,
    ...objects,
    totp,
    uris,
    fields: fields.map(customField)
  };
}
function itemTypeName(type) {
  return ITEM_TYPES[type]?.name ?? "Unknown";
}
function groupOf(item) {
  return ITEM_TYPES[item.type]?.group;
}
function valueOf(v, hideable) {
  if (v === null) return hideable ? { state: "hidden" } : { state: "none" };
  if (v === void 0 || v === "") return { state: "none" };
  return { state: "value", value: v };
}
function rowValue(item, row) {
  const hideable = row[2] === "login" && row[3] === "password";
  return valueOf(item[row[2]]?.[row[3]], hideable);
}
function standardField(item, row) {
  return { row, group: row[0], key: row[1], path: `${row[0]}/${row[1]}`, cls: row[4], value: rowValue(item, row) };
}
function standardFieldOf(item, group, key) {
  if (groupOf(item) !== group) return void 0;
  const row = STANDARD_FIELDS.find((r) => r[0] === group && r[1] === key);
  return row === void 0 ? void 0 : standardField(item, row);
}
function standardFieldsOf(item) {
  const group = groupOf(item);
  if (group === void 0) return [];
  return STANDARD_FIELDS.filter((row) => row[0] === group).map((row) => standardField(item, row)).filter((f) => f.value.state !== "none");
}
function totpOf(item) {
  return groupOf(item) === "login" ? valueOf(item.totp, true) : { state: "none" };
}
function urisOf(item) {
  return groupOf(item) === "login" ? item.uris.map((u) => valueOf(u, false)) : [];
}
function notesOf(item) {
  return valueOf(item.notes, false);
}
function linkedValue(item, linkedId) {
  if (linkedId === FULL_NAME) {
    const parts = ["title", "firstName", "middleName", "lastName"].map((p) => valueOf(item.identity?.[p], false)).flatMap((v) => v.state === "value" && v.value.trim() !== "" ? [v.value] : []);
    return { cls: "plain", value: parts.length === 0 ? { state: "none" } : { state: "value", value: parts.join(" ") } };
  }
  const row = linkedId === void 0 ? void 0 : LINKED_IDS.get(linkedId);
  if (row === void 0) return void 0;
  return { cls: row[4], value: rowValue(item, row) };
}
function custom(item, f, index) {
  if (f.type === 3) {
    const linked = linkedValue(item, f.linkedId);
    return linked === void 0 ? void 0 : { index, name: f.name, type: 3, ...linked };
  }
  return { index, name: f.name, type: f.type, cls: f.type === 1 ? "secret" : "plain", value: valueOf(f.value, f.type === 1) };
}
function customFieldsOf(item) {
  return item.fields.flatMap((f, i) => {
    const c = custom(item, f, i + 1);
    return c === void 0 ? [] : [c];
  });
}
function customFieldAt(item, index) {
  const f = item.fields[index - 1];
  if (f === void 0 || index < 1) throw new BackendError("not_found", `This item has no custom field #${index}.`);
  const c = custom(item, f, index);
  if (c === void 0) throw new BackendError("not_found", `Custom field #${index}: this field links to a field the bridge does not read.`);
  return c;
}
var MIN_MASK_LENGTH = 8;
function kindOf(cls, value) {
  const secret = cls === "secret";
  const masked = secret && value.length >= MIN_MASK_LENGTH;
  return { masked, short: secret && !masked };
}

// src/bw-ref.ts
var SCHEME = "bw://";
var MAX_REF_LENGTH = 1e3;
var RefError = class extends Error {
  name = "RefError";
  code = "bad_ref";
};
var POSITIVE = /^[1-9][0-9]{0,3}$/;
function segments(ref) {
  if (ref.length > MAX_REF_LENGTH) throw new RefError(`A reference is at most ${MAX_REF_LENGTH} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(ref)) throw new RefError("A reference cannot hold control characters.");
  if (!ref.startsWith(SCHEME)) throw new RefError(`A reference starts with ${SCHEME}.`);
  const parts = ref.slice(SCHEME.length).split("/");
  if (parts.length < 2 || parts[0] === "" || parts[1] === "") throw new RefError("A reference names a vault and an item: bw://<vault>/<item>.");
  return parts;
}
function parseItemRef(ref) {
  const parts = segments(ref);
  if (parts.length !== 2) throw new RefError("An item reference has two segments: bw://<vault>/<item>.");
  return { vault: parts[0], item: parts[1] };
}
function parsePath(parts) {
  const [head, second, third, ...rest] = parts;
  if (head === "notes" && parts.length === 1) return { kind: "notes" };
  if (head === "login" && second === "totp" && parts.length === 2) return { kind: "totp" };
  if (head === "login" && second === "uri" && third !== void 0 && rest.length === 0) {
    if (!POSITIVE.test(third)) throw new RefError("login/uri/<n> counts from 1.");
    return { kind: "uri", index: Number(third) };
  }
  if (head === "fields") {
    if (second === void 0 || second === "") throw new RefError("fields/<name> or fields/#<n>.");
    if (third !== void 0) throw new RefError('A custom field whose name holds "/" is addressed as fields/#<n>.');
    if (second.startsWith("#")) {
      const n = second.slice(1);
      if (!POSITIVE.test(n)) throw new RefError("fields/#<n> counts from 1.");
      return { kind: "customIndex", index: Number(n) };
    }
    return { kind: "custom", name: second };
  }
  if (head !== void 0 && second !== void 0 && third === void 0 && Object.hasOwn(STANDARD_KEYS, head)) {
    const group = head;
    if (STANDARD_KEYS[group].includes(second)) return { kind: "standard", group, key: second };
  }
  throw new RefError("Unknown field path; the fields tool lists the paths of an item.");
}
function parseFieldRef(ref) {
  const parts = segments(ref);
  if (parts.length < 3) throw new RefError("A field reference is bw://<vault>/<item>/<field path>.");
  return { vault: parts[0], item: parts[1], path: parsePath(parts.slice(2)) };
}
function formatPath(p) {
  switch (p.kind) {
    case "standard":
      return `${p.group}/${p.key}`;
    case "uri":
      return `login/uri/${p.index}`;
    case "totp":
      return "login/totp";
    case "notes":
      return "notes";
    case "custom":
      return `fields/${p.name}`;
    case "customIndex":
      return `fields/#${p.index}`;
  }
}
function itemRef(vault, item) {
  return `${SCHEME}${vault}/${item}`;
}
function fieldRef(vault, item, path) {
  return `${itemRef(vault, item)}/${formatPath(path)}`;
}

// src/broker/bw-lookup.ts
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var PERSONAL = "~";
var PERSONAL_NAME = "My vault";
var ALIASES = ["my vault", "personal", "private"];
var MISS_SYNC_AGE_MS = 6e4;
var CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
function quote(text) {
  return JSON.stringify(text);
}
function nameable(text) {
  return text !== "" && !text.includes("/") && !CONTROL.test(text) && !UUID.test(text) && SCHEME.length + text.length + 2 <= MAX_REF_LENGTH;
}
function resolveVault(segment, names) {
  if (segment === PERSONAL) return { organizationId: null, name: PERSONAL_NAME };
  if (UUID.test(segment)) {
    const name = names.organizations.get(segment);
    if (name === void 0) throw new BackendError("not_found", `No organization with id ${segment} in this account.`);
    return { organizationId: segment, name };
  }
  const lower = segment.toLowerCase();
  const matches = [...names.organizations].filter(([, name]) => name.toLowerCase() === lower);
  if (matches.length > 1) {
    throw new BackendError("ambiguous", `Vault ${quote(segment)} matches ${matches.length} organizations (ids ${matches.map(([id]) => id).join(", ")}); use an organization id.`);
  }
  const [match] = matches;
  if (match !== void 0) return { organizationId: match[0], name: match[1] };
  if (ALIASES.includes(lower)) return { organizationId: null, name: PERSONAL_NAME };
  throw new BackendError("not_found", `No vault ${quote(segment)} in this account; ~ is the personal vault, and an organization is named by its name or id.`);
}
function canonicalVault(organizationId, names) {
  if (organizationId === null) return PERSONAL;
  const name = names.organizations.get(organizationId);
  if (name === void 0 || !nameable(name)) return organizationId;
  const lower = name.toLowerCase();
  if (lower === PERSONAL || ALIASES.includes(lower)) return organizationId;
  for (const [id, other] of names.organizations) if (id !== organizationId && other.toLowerCase() === lower) return organizationId;
  return name;
}
function canonicalItem(item, index) {
  if (!nameable(item.name)) return item.id;
  const ids = index.get(item.name.toLowerCase());
  return ids !== void 0 && ids.length === 1 && ids[0] === item.id ? item.name : item.id;
}
function vaultName(organizationId, names) {
  return organizationId === null ? PERSONAL_NAME : names.organizations.get(organizationId) ?? organizationId;
}
function vaultOf(organizationId, names) {
  return { id: organizationId, name: vaultName(organizationId, names) };
}
function vaultLabel(organizationId, names) {
  return organizationId === null ? PERSONAL_NAME : `${vaultName(organizationId, names)} (organization)`;
}
function folderOf(item, names) {
  return item.folderId === null ? void 0 : names.folders.get(item.folderId) ?? item.folderId;
}
function collectionsOf(item, names) {
  return item.collectionIds.map((id) => names.collections.get(id)?.name ?? id);
}
async function resolveItem(job, session, vault, segment) {
  const where = vault.organizationId === null ? "the personal vault" : `organization ${quote(vault.name)}`;
  let id;
  if (UUID.test(segment)) {
    id = segment;
  } else {
    const ids = (await session.nameIndex(job, vault.organizationId)).get(segment.toLowerCase()) ?? [];
    if (ids.length > 1) throw new BackendError("ambiguous", `Item ${quote(segment)} matches ${ids.length} items in ${where} (ids ${ids.join(", ")}); use an item id.`);
    const [only] = ids;
    if (only === void 0) throw new BackendError("not_found", `No item ${quote(segment)} in ${where}.`);
    id = only;
  }
  let item;
  try {
    item = parseItem(await job.bw.getItem(job.ctx, id));
  } catch (err) {
    if (err instanceof BackendError && err.code === "not_found") throw new BackendError("not_found", `No item ${quote(segment)} in ${where}.`);
    throw err;
  }
  if (item.organizationId !== vault.organizationId) throw new BackendError("not_found", `No item ${quote(segment)} in ${where}.`);
  if (item.deletedDate !== null) throw new BackendError("not_found", `Item ${item.id} is in the trash.`);
  return item;
}
async function withRetry(job, session, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BackendError && err.code === "not_found" && await session.syncIfOlder(job, MISS_SYNC_AGE_MS)) return fn();
    throw err;
  }
}
function customPath(item, field) {
  const lower = field.name.toLowerCase();
  const shared = item.fields.filter((f) => f.name.toLowerCase() === lower).length > 1;
  return nameable(field.name) && !field.name.startsWith("#") && !shared ? { kind: "custom", name: field.name } : { kind: "customIndex", index: field.index };
}
function refsFor(item, names, index) {
  const vault = canonicalVault(item.organizationId, names);
  const name = canonicalItem(item, index);
  const idVault = item.organizationId ?? PERSONAL;
  const ownItem = itemRef(vault, name);
  return {
    item: sameItem(ownItem, vault, name) ? ownItem : itemRef(idVault, item.id),
    field(path, idPath) {
      const ref = fieldRef(vault, name, path);
      if (sameField(ref, vault, name, path)) return { ref, path };
      return { ref: fieldRef(idVault, item.id, idPath), path: idPath };
    }
  };
}
function sameItem(ref, vault, item) {
  try {
    const p = parseItemRef(ref);
    return p.vault === vault && p.item === item;
  } catch {
    return false;
  }
}
function sameField(ref, vault, item, path) {
  try {
    const p = parseFieldRef(ref);
    return p.vault === vault && p.item === item && JSON.stringify(p.path) === JSON.stringify(path);
  } catch {
    return false;
  }
}
async function locate(job, session, ref) {
  const names = await session.names(job);
  const vault = resolveVault(ref.vault, names);
  const item = await resolveItem(job, session, vault, ref.item);
  const index = await session.nameIndex(job, vault.organizationId);
  return { names, item, refs: refsFor(item, names, index) };
}
function entryClass(cls, value) {
  if (value.state === "hidden") return "hidden";
  if (value.state === "value" && kindOf(cls, value.value).short) return "short";
  return cls;
}
function readable(key) {
  const words = key.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
async function describeItem(job, session, ref) {
  const { names, item, refs } = await locate(job, session, ref);
  const typeName = itemTypeName(item.type);
  const fields = [];
  const add = (path, idPath, label, type, cls, value) => {
    if (value.state === "none") return;
    const out = refs.field(path, idPath);
    fields.push({ path: formatPath(out.path), ref: out.ref, label, type, cls: entryClass(cls, value) });
  };
  for (const f of standardFieldsOf(item)) {
    const path = { kind: "standard", group: f.group, key: f.key };
    add(path, path, readable(f.key), typeName, f.cls, f.value);
  }
  add({ kind: "totp" }, { kind: "totp" }, "TOTP", typeName, "plain", totpOf(item));
  urisOf(item).forEach((uri, i) => add({ kind: "uri", index: i + 1 }, { kind: "uri", index: i + 1 }, `URI ${i + 1}`, typeName, "plain", uri));
  add({ kind: "notes" }, { kind: "notes" }, "Notes", typeName, "secret", notesOf(item));
  for (const c of customFieldsOf(item)) {
    add(customPath(item, c), { kind: "customIndex", index: c.index }, c.name === "" ? `#${c.index}` : c.name, `${CUSTOM_FIELD_TYPES[c.type]} field`, c.cls, c.value);
  }
  const description = {
    ref: refs.item,
    vault: vaultOf(item.organizationId, names),
    item: { id: item.id, name: item.name, type: typeName },
    collections: collectionsOf(item, names),
    reprompt: item.reprompt !== 0,
    fields
  };
  const folder = folderOf(item, names);
  if (folder !== void 0) description.folder = folder;
  return description;
}
var HIDES = "The organization hides this field from this account.";
function locateField(item, path) {
  switch (path.kind) {
    case "standard": {
      const f = standardFieldOf(item, path.group, path.key);
      if (f === void 0) throw new BackendError("not_found", `${formatPath(path)} does not exist here: this item is a ${itemTypeName(item.type)}.`);
      return { path, idPath: path, cls: f.cls, value: f.value, totp: false };
    }
    case "uri": {
      if (groupOf(item) !== "login") throw new BackendError("not_found", `${formatPath(path)} does not exist here: this item is a ${itemTypeName(item.type)}.`);
      const uri = urisOf(item)[path.index - 1];
      if (uri === void 0) throw new BackendError("not_found", `This login has no URI ${path.index}.`);
      return { path, idPath: path, cls: "plain", value: uri, totp: false };
    }
    case "totp":
      if (groupOf(item) !== "login") throw new BackendError("not_found", `login/totp does not exist here: this item is a ${itemTypeName(item.type)}.`);
      return { path, idPath: path, cls: "plain", value: totpOf(item), totp: true };
    case "notes":
      return { path, idPath: path, cls: "secret", value: notesOf(item), totp: false };
    case "custom": {
      if (UUID.test(path.name)) throw new BackendError("bad_ref", "A custom field whose name looks like an id: address this field as fields/#<n> (the fields tool lists it).");
      const lower = path.name.toLowerCase();
      const positions = item.fields.flatMap((f, i) => f.name.toLowerCase() === lower ? [i + 1] : []);
      if (positions.length > 1) {
        throw new BackendError("ambiguous", `${positions.length} custom fields are named ${quote(path.name)}: ${positions.map((n2) => `fields/#${n2}`).join(", ")}.`);
      }
      const [n] = positions;
      if (n === void 0) throw new BackendError("not_found", `This item has no custom field ${quote(path.name)}.`);
      return customLocated(item, customFieldAt(item, n));
    }
    case "customIndex":
      return customLocated(item, customFieldAt(item, path.index));
  }
}
function customLocated(item, c) {
  return { path: customPath(item, c), idPath: { kind: "customIndex", index: c.index }, cls: c.cls, value: c.value, totp: false, custom: c };
}
async function valueOf2(job, item, f) {
  if (f.value.state === "hidden") throw new BackendError("no_permission", HIDES);
  if (f.value.state === "none") throw new BackendError("not_found", `${formatPath(f.path)} has no value in this item.`);
  return f.totp ? job.bw.getTotp(job.ctx, item.id) : f.value.value;
}
function bindingOf(path, item, custom2) {
  if (path.kind === "customIndex" || path.kind === "uri") return { kind: "revision", revisionDate: item.revisionDate };
  if (path.kind === "custom" && custom2 !== void 0) return { kind: "named", name: custom2.name, type: custom2.type };
  return { kind: "fixed" };
}
function accountLabel(session) {
  const a = session.account();
  return a === void 0 ? "" : `${a.email} · ${a.server}`;
}
async function resolveField(job, session, ref) {
  const { names, item, refs } = await locate(job, session, ref);
  const f = locateField(item, ref.path);
  const value = await valueOf2(job, item, f);
  const out = refs.field(f.path, f.idPath);
  const target = {
    ref: out.ref,
    itemId: item.id,
    organizationId: item.organizationId,
    vault: vaultLabel(item.organizationId, names),
    folder: folderOf(item, names),
    collections: collectionsOf(item, names),
    item: item.name,
    itemType: itemTypeName(item.type),
    reprompt: item.reprompt !== 0,
    path: formatPath(out.path),
    cls: f.cls,
    binding: bindingOf(out.path, item, f.custom),
    account: accountLabel(session)
  };
  return { target, value };
}
var GONE = "The field changed after the ticket was issued; issue a new ticket.";
function gone() {
  return new BackendError("field_gone", GONE);
}
async function fetchField(job, session, target) {
  await session.syncIfOlder(job, MISS_SYNC_AGE_MS);
  try {
    const item = parseItem(await job.bw.getItem(job.ctx, target.itemId));
    if (item.organizationId !== target.organizationId) throw gone();
    if (item.deletedDate !== null) throw gone();
    const b = target.binding;
    if (b.kind === "revision" && item.revisionDate !== b.revisionDate) throw gone();
    let f;
    if (b.kind === "named") {
      const lower = b.name.toLowerCase();
      const matches = item.fields.flatMap((x, i) => x.name.toLowerCase() === lower && x.type === b.type ? [i + 1] : []);
      const [n] = matches;
      if (n === void 0 || matches.length > 1) throw gone();
      f = customLocated(item, customFieldAt(item, n));
    } else {
      f = locateField(item, parsePath(target.path.split("/")));
    }
    if (f.cls !== target.cls) throw gone();
    return await valueOf2(job, item, f);
  } catch (err) {
    if (err instanceof BackendError && (err.code === "not_found" || err.code === "ambiguous" || err.code === "bad_ref")) throw gone();
    if (err instanceof RefError) throw gone();
    throw err;
  }
}

// src/broker/bw-search.ts
var SEARCH_DEADLINE_MS = 6e4;
var SEARCH_MAX_HITS = 100;
var SEARCH_SYNC_AGE_MS = 3e5;
async function search(job, session, p, now) {
  await session.syncIfOlder(job, SEARCH_SYNC_AGE_MS);
  let names = await session.names(job);
  let scope;
  const segment = p.vault;
  if (segment !== void 0) {
    scope = await withRetry(job, session, async () => {
      names = await session.names(job);
      return resolveVault(segment, names);
    });
  }
  const listed = await job.bw.listItems(job.ctx, scope?.organizationId ?? void 0);
  if (now() >= p.deadline) return { results: [], truncated: true };
  const items = [];
  for (const raw2 of listed) {
    let item;
    try {
      item = parseItem(raw2);
    } catch {
      continue;
    }
    if (scope !== void 0 && item.organizationId !== scope.organizationId) continue;
    items.push(item);
  }
  const indexes = /* @__PURE__ */ new Map();
  for (const item of items) {
    if (!indexes.has(item.organizationId)) indexes.set(item.organizationId, await session.nameIndex(job, item.organizationId, listed));
  }
  const needle = p.query.toLowerCase();
  const holds = (name) => name.toLowerCase().includes(needle);
  const results = [];
  const add = (hit) => {
    if (results.length >= SEARCH_MAX_HITS) return false;
    results.push(hit);
    return true;
  };
  for (const item of items) {
    if (now() >= p.deadline) return { results, truncated: true };
    const refs = refsFor(item, names, indexes.get(item.organizationId) ?? /* @__PURE__ */ new Map());
    const base = { ref: refs.item, vault: vaultOf(item.organizationId, names), item: { id: item.id, name: item.name, type: itemTypeName(item.type) } };
    const folder = folderOf(item, names);
    if (folder !== void 0) base.folder = folder;
    const collections = collectionsOf(item, names);
    if (collections.length > 0) base.collections = collections;
    if (holds(item.name) && !add(base)) return { results, truncated: true };
    if (p.fields !== true) continue;
    for (const c of customFieldsOf(item)) {
      if (c.value.state === "none" || !holds(c.name)) continue;
      const out = refs.field(customPath(item, c), { kind: "customIndex", index: c.index });
      if (!add({ ...base, field: { path: formatPath(out.path), ref: out.ref } })) return { results, truncated: true };
    }
  }
  return { results, truncated: false };
}

// src/broker/bw-binary.ts
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute as isAbsolute3, join as join3 } from "node:path";
var MIN_BW_VERSION = [2026, 11, 2];
var SYSTEM_FILES = {
  realpath: (p) => realpathSync(p),
  isExecutableFile: (p) => {
    try {
      if (!statSync(p).isFile()) return false;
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
function bwPathFromSetting(raw2) {
  return raw2 === void 0 || raw2 === "" || /^\$\{[^}]*\}$/.test(raw2) ? void 0 : raw2;
}
function findBw(setting, path, files = SYSTEM_FILES) {
  if (setting !== void 0 && setting !== "") {
    if (!isAbsolute3(setting)) throw new BackendError("bw_missing", "The bw_path setting must be an absolute path.");
    if (!files.isExecutableFile(setting)) throw new BackendError("bw_missing", `No executable file at the bw_path setting (${setting}).`);
    return found(setting, files);
  }
  for (const dir of (path ?? "").split(delimiter)) {
    if (!isAbsolute3(dir)) continue;
    const candidate = join3(dir, "bw");
    if (files.isExecutableFile(candidate)) return found(candidate, files);
  }
  throw new BackendError("bw_missing", `The Bitwarden CLI (bw) was not found on PATH. ${INSTALL_HINT}`);
}
function launchFor(bw, node, files = SYSTEM_FILES) {
  let head;
  try {
    head = files.head(bw.real, 256);
  } catch {
    throw new BackendError("bw_missing", `The bridge could not read ${bw.path}. ${INSTALL_HINT}`);
  }
  const first = head.startsWith("#!") ? head.split("\n", 1)[0] ?? "" : "";
  if (/[/ ]node(\s|$)/.test(first)) return { runtime: node, prefix: [bw.real], bw: bw.path, real: bw.real };
  return { runtime: bw.path, prefix: [], bw: bw.path, real: bw.real };
}
function parseVersion(text) {
  const m = /^(\d{4})\.(\d{1,2})\.(\d{1,3})\b/.exec(text.trim());
  return m === null ? void 0 : [Number(m[1]), Number(m[2]), Number(m[3])];
}
function checkVersion(text) {
  const v = parseVersion(text);
  if (v === void 0) throw new BackendError("bw_missing", `bw --version printed no version. ${INSTALL_HINT}`);
  for (let i = 0; i < 3; i++) {
    if (v[i] > MIN_BW_VERSION[i]) break;
    if (v[i] < MIN_BW_VERSION[i]) throw new BackendError("bw_too_old", `bw ${v.join(".")} is too old: unlocking through Bitwarden Desktop needs 2026.11.2 or later.`);
  }
  return v.join(".");
}

// src/broker/bw-runner.ts
import { spawn } from "node:child_process";
var KEPT_ENV = [
  "PATH",
  "HOME",
  "TMPDIR",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "BITWARDENCLI_APPDATA_DIR",
  "XDG_CONFIG_HOME"
];
var KILL_GRACE_MS = 2e3;
var MAX_STDOUT_BYTES = 64 * 1024 * 1024;
var MAX_STDERR_BYTES = 64 * 1024;
var EXIT_DRAIN_MS = 200;
function childEnv(base, call) {
  const env2 = {};
  for (const name of KEPT_ENV) {
    const value = base[name];
    if (value !== void 0) env2[name] = value;
  }
  if (call.interactive !== true) env2["BW_NOINTERACTION"] = "true";
  if (call.key !== void 0) env2["BW_SESSION"] = call.key;
  return env2;
}
function runBw(launch, base, call, o = {}) {
  const spawnFn = o.spawn ?? spawn;
  const grace = o.killGraceMs ?? KILL_GRACE_MS;
  const maxOut = o.maxStdoutBytes ?? MAX_STDOUT_BYTES;
  const now = o.now ?? Date.now;
  return new Promise((resolve3) => {
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      call.signal?.removeEventListener("abort", onAbort);
      resolve3(outcome);
    };
    const onAbort = () => stop({ kind: "aborted" });
    if (call.signal?.aborted === true) {
      finish({ kind: "aborted" });
      return;
    }
    const remaining = call.deadline - now();
    if (remaining <= 0) {
      finish({ kind: "timeout" });
      return;
    }
    let child;
    try {
      child = spawnFn(launch.runtime, [...launch.prefix, ...call.args], {
        cwd: "/",
        env: childEnv(base, call),
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch {
      finish({ kind: "failed", reason: "spawn" });
      return;
    }
    const out = [];
    const err = [];
    let outBytes = 0;
    let errBytes = 0;
    let verdict;
    let killTimer;
    function stop(v) {
      if (verdict !== void 0) return;
      verdict = v;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), grace);
    }
    const deadline = setTimeout(() => stop({ kind: "timeout" }), remaining);
    call.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (b) => {
      if (verdict !== void 0) return;
      outBytes += b.length;
      if (outBytes > maxOut) stop({ kind: "failed", reason: "too_large" });
      else out.push(b);
    });
    child.stderr?.on("data", (b) => {
      const room = MAX_STDERR_BYTES - errBytes;
      if (room <= 0) return;
      const kept = b.length > room ? b.subarray(0, room) : b;
      err.push(kept);
      errBytes += kept.length;
    });
    let exited = false;
    let drainTimer;
    const spawnFailed = () => {
      clearTimeout(deadline);
      if (killTimer !== void 0) clearTimeout(killTimer);
      if (drainTimer !== void 0) clearTimeout(drainTimer);
      finish({ kind: "failed", reason: "spawn" });
    };
    const settle = (code) => {
      clearTimeout(deadline);
      if (killTimer !== void 0) clearTimeout(killTimer);
      if (drainTimer !== void 0) clearTimeout(drainTimer);
      finish(verdict ?? { kind: "exit", code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    };
    child.on("error", () => {
      if (child.pid === void 0) spawnFailed();
    });
    child.on("exit", (code) => {
      if (exited) return;
      exited = true;
      clearTimeout(deadline);
      if (killTimer !== void 0) clearTimeout(killTimer);
      drainTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(code);
      }, EXIT_DRAIN_MS);
    });
    child.on("close", (code) => {
      if (child.pid === void 0) {
        spawnFailed();
        return;
      }
      settle(code);
    });
  });
}
function parseEnvelope(stdout) {
  try {
    const m = JSON.parse(stdout);
    if (m === null || typeof m !== "object" || Array.isArray(m)) return void 0;
    const o = m;
    if (o["success"] === true) return { success: true, data: o["data"] };
    if (o["success"] === false && typeof o["message"] === "string") return { success: false, message: o["message"] };
    return void 0;
  } catch {
    return void 0;
  }
}
var BW_MESSAGES = [
  ["Not found.", "not_found", () => "No such item in the vault."],
  [/^More than one result was found/, "ambiguous", () => "More than one item matches; use the item id."],
  ["You are not logged in.", "not_logged_in", (h) => h.login],
  ["Vault is locked.", "locked", () => "The vault is locked."],
  ["Premium status is required to use this feature.", "no_permission", () => "This account may not generate TOTP codes for this item: it needs Bitwarden Premium, or an organization item of an organization that uses TOTP."],
  ["No TOTP available for this login.", "not_found", () => "This login has no TOTP key."],
  ["Couldn't generate TOTP code.", "internal", () => "bw could not generate a TOTP code from this login's key."],
  ["Access to this item type is restricted by organizational policy.", "no_permission", () => "An organization policy blocks this item type for this account."]
];
function failureFor(message, hints) {
  const trimmed = message.trim();
  for (const [match, code, text] of BW_MESSAGES) {
    if (typeof match === "string" ? trimmed === match : match.test(trimmed)) return new BackendError(code, text(hints));
  }
  return new BackendError("internal", "The bw command failed.");
}

// src/broker/bw-commands.ts
var KEY_PATTERN = /^[A-Za-z0-9+/]{40,200}={0,2}$/;
var TOTP_PATTERN = /^[A-Za-z0-9]{1,32}$/;
var STATUSES = ["unauthenticated", "locked", "unlocked"];
var UNEXPECTED = "bw printed an answer the bridge does not understand.";
var LOCKED_HINT = "The vault is locked and unlocking through Bitwarden Desktop did not succeed: Bitwarden Desktop must be running, with biometric unlock enabled for this account, and the prompt must be confirmed.";
function record2(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function unexpected() {
  return new BackendError("internal", UNEXPECTED);
}
function argument(value) {
  if (value === "" || value.startsWith("-")) throw new BackendError("internal", "The bridge refused an id that bw would read as an option.");
  return value;
}
function createBwCommands(o) {
  const run = o.run ?? runBw;
  const runner = { ...o.runner, now: o.now };
  async function exec(c, args, use, interactive = false) {
    let key;
    if (use === "held") {
      key = o.key();
      if (key === void 0) throw new BackendError("internal", "A bw command that needs the vault ran while the bridge held no session key.");
    }
    const now = o.now();
    let deadline = now + (interactive ? o.unlockTimeoutMs : o.operationTimeoutMs);
    if (c.cap !== void 0) {
      if (c.cap <= now) throw new BackendError("timeout", "The request ran out of time before bw could start.");
      deadline = Math.min(deadline, c.cap);
    }
    const outcome = await run(o.launch, o.env, { args, key, interactive, deadline, signal: c.signal }, runner);
    switch (outcome.kind) {
      case "exit":
        return { code: outcome.code, stdout: outcome.stdout };
      case "timeout":
        throw new BackendError("timeout", "bw did not answer in time.");
      case "aborted": {
        if (c.abortError !== void 0) throw c.abortError();
        const reason = c.signal?.reason;
        throw reason instanceof BackendError ? reason : new BackendError("internal", "The bw command was stopped.");
      }
      case "failed":
        throw new BackendError("internal", outcome.reason === "spawn" ? "bw could not be started." : "bw printed more than the bridge reads.");
    }
  }
  async function data(c, args, use, kind) {
    const { code, stdout } = await exec(c, [...args, "--response"], use);
    const envelope = parseEnvelope(stdout);
    if (envelope === void 0) throw unexpected();
    if (!envelope.success) throw failureFor(envelope.message, o.hints);
    const d = record2(envelope.data);
    if (code !== 0 || d === void 0 || d["object"] !== kind) throw unexpected();
    return d;
  }
  async function list2(c, args) {
    const d = await data(c, args, "held", "list");
    const items = d["data"];
    if (!Array.isArray(items)) throw unexpected();
    return items;
  }
  return {
    async version(c) {
      const { code, stdout } = await exec(c, ["--version"], "none");
      if (code !== 0) throw new BackendError("bw_missing", "bw --version failed. Install @bitwarden/cli 2026.11.2 or later, or set the bw_path setting.");
      return stdout.trim();
    },
    async status(c) {
      const d = await data(c, ["status"], "none", "template");
      const t = record2(d["template"]);
      const status = t?.["status"];
      if (t === void 0 || typeof status !== "string" || !STATUSES.includes(status)) throw unexpected();
      const result = { status };
      if (typeof t["userEmail"] === "string") result.userEmail = t["userEmail"];
      if (typeof t["serverUrl"] === "string") result.serverUrl = t["serverUrl"];
      return result;
    },
    async unlock(c) {
      const { code, stdout } = await exec(c, ["unlock", "--raw"], "none", true);
      const key = stdout.trim();
      if (code !== 0 || !KEY_PATTERN.test(key)) throw new BackendError("locked", LOCKED_HINT);
      return key;
    },
    listItems: (c, organizationId) => list2(c, organizationId === void 0 ? ["list", "items"] : ["list", "items", "--organizationid", argument(organizationId)]),
    async getItem(c, id) {
      return data(c, ["get", "item", argument(id)], "held", "item");
    },
    async getTotp(c, id) {
      const d = await data(c, ["get", "totp", argument(id)], "held", "string");
      const code = d["data"];
      if (typeof code !== "string" || !TOTP_PATTERN.test(code)) throw unexpected();
      return code;
    },
    listOrganizations: (c) => list2(c, ["list", "organizations"]),
    listFolders: (c) => list2(c, ["list", "folders"]),
    listCollections: (c) => list2(c, ["list", "collections"]),
    async sync(c) {
      await data(c, ["sync"], "held", "message");
    }
  };
}

// src/broker/bw-queue.ts
var OPERATION_TIMEOUT_MS = 12e4;
function createQueue(clock) {
  const waiters = [];
  let running;
  let controller;
  let abortError;
  const next = () => {
    if (running !== void 0 || abortError !== void 0) return;
    waiters.shift()?.start();
  };
  const abort = (code, message) => {
    if (abortError !== void 0) return;
    abortError = new BackendError(code, message);
    for (const w of waiters.splice(0)) w.fail(abortError);
    controller?.abort(abortError);
  };
  return {
    run(job, cap) {
      if (abortError !== void 0) return Promise.reject(abortError);
      if (cap !== void 0 && cap <= clock.now()) {
        return Promise.reject(new BackendError("timeout", "The request ran out of time before it started."));
      }
      return new Promise((resolve3, reject) => {
        let expiry;
        const expired = () => new BackendError("timeout", "The request ran out of time while waiting for bw.");
        const waiter = {
          fail: (e) => {
            if (expiry !== void 0) clock.clearTimeout(expiry);
            reject(e);
          },
          start: () => {
            if (expiry !== void 0) clock.clearTimeout(expiry);
            if (cap !== void 0 && cap <= clock.now()) {
              reject(expired());
              next();
              return;
            }
            const c = new AbortController();
            controller = c;
            const p = Promise.resolve().then(() => job(c.signal));
            running = p.then(
              () => void 0,
              () => void 0
            ).then(() => {
              running = void 0;
              controller = void 0;
              next();
            });
            p.then(resolve3, reject);
          }
        };
        waiters.push(waiter);
        if (cap !== void 0) {
          expiry = clock.setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i < 0) return;
            waiters.splice(i, 1);
            reject(expired());
          }, cap - clock.now());
        }
        next();
      });
    },
    abort,
    close: () => abort("displaced", "Another broker took over this state directory."),
    idle: () => running ?? Promise.resolve(),
    busy: () => running !== void 0 || waiters.length > 0,
    aborted: () => abortError
  };
}

// src/broker/session-key.ts
var UNLOCK_TIMEOUT_MS = 75e3;
var SHUTDOWN_LOCK_MS = 5e3;
var OFFICIAL_SERVERS = ["https://vault.bitwarden.com", "https://vault.bitwarden.eu"];
function record3(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function buildNameIndex(items) {
  const index = /* @__PURE__ */ new Map();
  for (const item of items) {
    const o = record3(item);
    const id = o?.["id"];
    const name = o?.["name"];
    if (typeof id !== "string" || typeof name !== "string") continue;
    const key = name.toLowerCase();
    const ids = index.get(key);
    if (ids === void 0) index.set(key, [id]);
    else ids.push(id);
  }
  return index;
}
function inVault(items, organizationId) {
  return items.filter((item) => {
    const org = record3(item)?.["organizationId"];
    return organizationId === null ? org === void 0 || org === null : org === organizationId;
  });
}
function shellQuote(s) {
  return `'${s.replace(/'/g, "'\\''")}'`;
}
function loginCommand(launch, serverUrl) {
  const bw = shellQuote(launch.bw);
  const intro = "bw is not logged in. Ask the user to run this in a terminal (bw asks for the email, the master password and the two-step code itself):";
  const server = serverUrl?.replace(/\/+$/, "");
  if (server === void 0 || server === "") return `${intro} ${bw} login; for a self-hosted server, first ${bw} config server <url> with its URL`;
  if (OFFICIAL_SERVERS.includes(server)) return `${intro} ${bw} login`;
  return `${intro} ${bw} config server ${shellQuote(server)} && ${bw} login`;
}
function createSession(o) {
  const { clock } = o;
  const files = o.files ?? SYSTEM_FILES;
  const operationTimeoutMs = o.operationTimeoutMs ?? OPERATION_TIMEOUT_MS;
  const unlockTimeoutMs = o.unlockTimeoutMs ?? UNLOCK_TIMEOUT_MS;
  const shutdownLockMs = o.shutdownLockMs ?? SHUTDOWN_LOCK_MS;
  const queue = createQueue(clock);
  let key;
  let currentAccount;
  let launch;
  let commands;
  let serverUrl;
  let lastSync;
  let cachedNames;
  const indexes = /* @__PURE__ */ new Map();
  let shutdown;
  const hints = {
    get login() {
      return launch === void 0 ? "The bridge has not found bw yet." : loginCommand(launch, serverUrl);
    }
  };
  const clearCaches = () => {
    cachedNames = void 0;
    indexes.clear();
  };
  const forget = () => {
    key = void 0;
    currentAccount = void 0;
    lastSync = void 0;
    clearCaches();
  };
  const contextFor = (signal, cap) => ({
    cap,
    signal,
    abortError: () => queue.aborted() ?? new BackendError("internal", "The bw command was stopped.")
  });
  async function bwReady(ctx) {
    if (commands !== void 0) return commands;
    const found2 = launchFor(findBw(o.bwPath, o.env["PATH"], files), o.node, files);
    launch = found2;
    const candidate = createBwCommands({
      launch: found2,
      env: o.env,
      key: () => key,
      hints,
      now: () => clock.now(),
      operationTimeoutMs,
      unlockTimeoutMs,
      runner: { ...o.runner, now: () => clock.now() }
    });
    checkVersion(await candidate.version(ctx));
    commands = candidate;
    return candidate;
  }
  async function syncNow(bw, ctx) {
    try {
      await bw.sync(ctx);
    } catch (err) {
      o.log("sync", { result: "failed" });
      throw err;
    }
    lastSync = clock.now();
    clearCaches();
    o.log("sync", { result: "ok" });
  }
  async function unlocked(bw, ctx) {
    if (key !== void 0) return;
    const status = await bw.status(ctx);
    serverUrl = status.serverUrl;
    if (status.status === "unauthenticated") throw new BackendError("not_logged_in", loginCommand(launch, status.serverUrl));
    let fresh;
    try {
      fresh = await bw.unlock(ctx);
    } catch (err) {
      o.log("unlock", { result: err instanceof BackendError && err.code === "timeout" ? "timeout" : "locked" });
      throw err;
    }
    key = fresh;
    currentAccount = { email: status.userEmail ?? "", server: status.serverUrl ?? "" };
    o.log("unlock", { result: "ok" });
    await syncNow(bw, ctx);
  }
  function withVault(fn, cap) {
    return queue.run(async (signal) => {
      const ctx = contextFor(signal, cap);
      try {
        const bw = await bwReady(ctx);
        const heldBefore = key !== void 0;
        await unlocked(bw, ctx);
        try {
          return await fn({ bw, ctx });
        } catch (err) {
          if (!heldBefore || !(err instanceof BackendError) || err.code !== "locked") throw err;
          forget();
          o.log("forget", { reason: "stale" });
          await unlocked(bw, ctx);
          return await fn({ bw, ctx });
        }
      } catch (err) {
        if (err instanceof BackendError && (err.code === "locked" || err.code === "not_logged_in")) forget();
        throw err;
      }
    }, cap);
  }
  async function forgetAtIdle() {
    await queue.run(async () => {
      if (key === void 0) return;
      forget();
      o.log("forget", { reason: "idle" });
    });
  }
  async function forgetAtShutdown() {
    let budget;
    const expired = new Promise((resolve3) => {
      budget = clock.setTimeout(() => resolve3("expired"), shutdownLockMs);
    });
    queue.abort("displaced", "The broker is shutting down.");
    try {
      await Promise.race([queue.idle(), expired]);
    } finally {
      clock.clearTimeout(budget);
      forget();
      o.log("forget", { reason: "shutdown" });
    }
  }
  return {
    withVault,
    async syncIfOlder(job, maxAgeMs) {
      if (lastSync !== void 0 && clock.now() - lastSync <= maxAgeMs) return false;
      await syncNow(job.bw, job.ctx);
      return true;
    },
    async names(job) {
      if (cachedNames !== void 0) return cachedNames;
      const organizations = /* @__PURE__ */ new Map();
      for (const org of await job.bw.listOrganizations(job.ctx)) {
        const r = record3(org);
        if (typeof r?.["id"] === "string" && typeof r["name"] === "string") organizations.set(r["id"], r["name"]);
      }
      const folders = /* @__PURE__ */ new Map();
      for (const folder of await job.bw.listFolders(job.ctx)) {
        const r = record3(folder);
        if (typeof r?.["id"] === "string" && typeof r["name"] === "string") folders.set(r["id"], r["name"]);
      }
      const collections = /* @__PURE__ */ new Map();
      for (const collection of await job.bw.listCollections(job.ctx)) {
        const r = record3(collection);
        if (typeof r?.["id"] === "string" && typeof r["name"] === "string" && typeof r["organizationId"] === "string") {
          collections.set(r["id"], { name: r["name"], organizationId: r["organizationId"] });
        }
      }
      cachedNames = { organizations, folders, collections };
      return cachedNames;
    },
    async nameIndex(job, organizationId, from) {
      const cached = indexes.get(organizationId);
      if (cached !== void 0) return cached;
      const items = from ?? await job.bw.listItems(job.ctx, organizationId ?? void 0);
      const index = buildNameIndex(inVault(items, organizationId));
      indexes.set(organizationId, index);
      return index;
    },
    account: () => currentAccount === void 0 ? void 0 : { ...currentAccount },
    forget(reason) {
      if (reason === "shutdown") {
        shutdown ??= forgetAtShutdown();
        return shutdown;
      }
      return forgetAtIdle();
    },
    busy: () => queue.busy(),
    abort: (code, message) => queue.abort(code, message)
  };
}

// src/broker/bitwarden.ts
var READ_SYNC_AGE_MS = 3e5;
function parsed(parse) {
  try {
    return parse();
  } catch (err) {
    if (err instanceof RefError) throw new BackendError("bad_ref", err.message);
    throw err;
  }
}
function createBitwardenBackend(o) {
  const session = createSession(o);
  return {
    search: (p) => session.withVault((job) => search(job, session, p, () => o.clock.now()), p.deadline),
    async describe(ref) {
      const r = parsed(() => parseItemRef(ref));
      return session.withVault(async (job) => {
        await session.syncIfOlder(job, READ_SYNC_AGE_MS);
        return withRetry(job, session, () => describeItem(job, session, r));
      });
    },
    async resolve(ref) {
      const r = parsed(() => parseFieldRef(ref));
      return session.withVault(async (job) => {
        await session.syncIfOlder(job, READ_SYNC_AGE_MS);
        return withRetry(job, session, () => resolveField(job, session, r));
      });
    },
    fetch: (target) => session.withVault((job) => fetchField(job, session, target)),
    account: () => session.account(),
    forget: (reason) => session.forget(reason),
    busy: () => session.busy(),
    abort: (code, message) => session.abort(code, message)
  };
}

// src/broker/clock.ts
var systemClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  setInterval: (fn, ms) => setInterval(fn, ms).unref(),
  clearInterval: (handle) => clearInterval(handle)
};

// src/broker/dialog.ts
import { spawn as spawn2 } from "node:child_process";
import { join as join4 } from "node:path";

// src/strings.ts
var STRINGS = {
  en: {
    title: "Bitwarden Bridge",
    session: "Session",
    sessionId: "Session ID",
    rowAccount: "Account",
    rowVault: "Vault",
    rowFolder: "Folder",
    rowCollections: "Collections",
    rowItem: "Item",
    rowReprompt: "Master password re-prompt",
    repromptOn: "on",
    rowField: "Field",
    type: "Type",
    agent: "Agent",
    startDir: "Started in",
    ticket: "Ticket",
    command: "Command",
    commandLiteral: "Command naming this ticket",
    expand: "Show all",
    approve: "Approve",
    deny: "Deny",
    notePlain: "not a secret, returned in plain text",
    noteShort: "secret shorter than 8 characters, NOT masked",
    noteMasked: "secret, masked in Bash output"
  },
  uk: {
    title: "Bitwarden Bridge",
    session: "Сесія",
    sessionId: "ID сесії",
    rowAccount: "Обліковий запис",
    rowVault: "Сховище",
    rowFolder: "Тека",
    rowCollections: "Колекції",
    rowItem: "Запис",
    rowReprompt: "Повторний запит головного пароля",
    repromptOn: "увімкнено",
    rowField: "Поле",
    type: "Тип",
    agent: "Агент",
    startDir: "Стартова тека",
    ticket: "Квиток",
    command: "Команда",
    commandLiteral: "Команда з цим квитком",
    expand: "Показати повністю",
    approve: "Погодити",
    deny: "Відхилити",
    notePlain: "не секрет, видається відкрито",
    noteShort: "секрет коротший за 8 символів, НЕ маскується",
    noteMasked: "секрет, буде замасковано у виводі Bash"
  }
};
function strings(lang) {
  return lang === "uk" ? STRINGS.uk : STRINGS.en;
}

// src/broker/dialog.ts
var MAX_STDOUT_BYTES2 = 64 * 1024;
var COMMAND_PREVIEW_CHARS = 100;
var ZENITY_COMMAND_LINES = 40;
function commandPreview(command) {
  const lines = command.split("\n");
  const first = Array.from(lines[0] ?? "");
  const cut = first.length > COMMAND_PREVIEW_CHARS;
  const shown = cut ? first.slice(0, COMMAND_PREVIEW_CHARS).join("") : first.join("");
  return cut || lines.length > 1 ? `${shown}…` : shown;
}
function cappedLines(text, max = ZENITY_COMMAND_LINES) {
  const lines = text.split("\n");
  return lines.length <= max ? text : [...lines.slice(0, max), "…"].join("\n");
}
var HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
var LINE_BREAKS = /\r\n|[\r\n\u{2028}\u{2029}]/gu;
function shownText(text, field) {
  const flat = field === "reason" ? text.replace(LINE_BREAKS, " ").replace(/\t/g, " ") : text;
  const keep = field === "command" ? "\n	" : field === "cwd" ? "	" : "";
  return flat.replace(
    HIDDEN_CHARS,
    (c) => keep.includes(c) ? c : `\\u{${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}}`
  );
}
var runCommand = (command, args, timeoutMs, signal) => new Promise((resolve3) => {
  if (signal?.aborted === true) {
    resolve3({ kind: "error" });
    return;
  }
  let settled = false;
  let timedOut = false;
  let stdout = "";
  const settle = (result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    resolve3(result);
  };
  const child = spawn2(command, args, { stdio: ["ignore", "pipe", "ignore"] });
  const timer = timeoutMs === void 0 ? void 0 : setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const onAbort = () => {
    child.kill("SIGKILL");
    settle({ kind: "error" });
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    if (stdout.length < MAX_STDOUT_BYTES2) stdout += chunk;
  });
  child.on("error", (err) => settle(err.code === "ENOENT" ? { kind: "missing" } : { kind: "error" }));
  child.on("close", (code) => {
    if (timedOut) settle({ kind: "timeout" });
    else if (code !== null) settle({ kind: "exit", code, stdout });
    else settle({ kind: "error" });
  });
});
function pangoEscape(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function zenityEscape(s) {
  return pangoEscape(s).replace(/\\/g, "\\\\");
}
function zenityText(a) {
  const rows = a.rows.map(([label, value, mono]) => {
    const shown = zenityEscape(value);
    return `<b>${zenityEscape(label)}</b>  ${mono === true ? `<tt>${shown}</tt>` : shown}`;
  });
  const commands = a.commands.map((c) => {
    const heading = zenityEscape(c.literal ? a.labels.literal : a.labels.command);
    return `<b>${heading}</b>  ${zenityEscape(c.cwd)}
<tt>${zenityEscape(cappedLines(c.full))}</tt>`;
  });
  return [rows.join("\n"), zenityEscape(a.reason), ...commands].join("\n\n");
}
async function askMac(run, pluginRoot2, a, signal) {
  const script = join4(pluginRoot2, "dialog", "macos-window.js");
  const result = await run("osascript", ["-l", "JavaScript", script, JSON.stringify(a)], void 0, signal);
  if (result.kind === "exit" && result.code === 0) {
    const answer = result.stdout.trim();
    if (answer === "approve" || answer === "deny") return answer;
  }
  return "unavailable";
}
async function askZenity(run, a, signal) {
  const args = ["--question", `--title=${a.title}`, `--text=${zenityText(a)}`, `--ok-label=${a.approve}`, `--cancel-label=${a.deny}`, "--width=520"];
  const result = await run("zenity", args, void 0, signal);
  if (result.kind === "exit" && result.code === 0) return "approve";
  if (result.kind === "exit" && result.code === 1) return "deny";
  return "unavailable";
}
function platformDialog(run, platform, pluginRoot2) {
  const closing = new AbortController();
  const show = (a, signal) => {
    if (signal.aborted) return Promise.resolve("unavailable");
    if (platform === "darwin") return askMac(run, pluginRoot2, a, signal);
    if (platform === "linux") return askZenity(run, a, signal);
    return Promise.resolve("unavailable");
  };
  let tail = Promise.resolve();
  return {
    ask(a, signal) {
      if (closing.signal.aborted) return Promise.resolve("unavailable");
      if (signal?.aborted === true) return Promise.resolve("cancelled");
      const both = signal === void 0 ? closing.signal : AbortSignal.any([closing.signal, signal]);
      const settle = (result) => closing.signal.aborted ? "unavailable" : signal?.aborted === true ? "cancelled" : result;
      const answer = tail.then(() => both.aborted ? "cancelled" : show(a, both)).then(settle).catch(() => "unavailable");
      tail = answer;
      if (signal === void 0) return answer;
      let onAbort = () => {
      };
      const cancelled = new Promise((resolve3) => {
        onAbort = () => resolve3(settle("cancelled"));
        signal.addEventListener("abort", onAbort, { once: true });
      });
      return Promise.race([answer, cancelled]).finally(() => signal.removeEventListener("abort", onAbort));
    },
    close() {
      closing.abort();
    }
  };
}
function kindNote(kind, lang) {
  const table = strings(lang);
  return kind.masked ? table.noteMasked : kind.short ? table.noteShort : table.notePlain;
}
function ticketApproval(d, lang) {
  const t = strings(lang);
  const rows = [];
  const line = (text) => shownText(text, "line");
  if (d.session.title !== void 0 && d.session.title !== "") rows.push([t.session, line(d.session.title)]);
  rows.push([t.sessionId, line(d.session.id), true]);
  rows.push([t.agent, d.agent.id === "main" ? "main" : line(`subagent · ${d.agent.type ?? d.agent.id}`)]);
  if (d.session.startDir !== void 0 && d.session.startDir !== "") rows.push([t.startDir, shownText(d.session.startDir, "cwd"), true]);
  rows.push([t.rowAccount, line(d.account)]);
  rows.push([t.rowVault, line(d.vault)]);
  if (d.folder !== void 0 && d.folder !== "") rows.push([t.rowFolder, line(d.folder)]);
  if (d.collections !== void 0 && d.collections.length > 0) rows.push([t.rowCollections, line(d.collections.join(", "))]);
  rows.push([t.rowItem, line(`${d.item} · ${d.itemType}`)]);
  if (d.reprompt) rows.push([t.rowReprompt, t.repromptOn]);
  rows.push([t.rowField, line(d.field), true]);
  rows.push([t.type, kindNote(d.kind, lang)]);
  rows.push([t.ticket, line(d.ticket), true]);
  return {
    title: t.title,
    reason: shownText(d.reason, "reason"),
    rows,
    commands: d.commands.map((c) => {
      const command = shownText(c.command, "command");
      return { short: commandPreview(command), full: command, cwd: shownText(c.cwd, "cwd"), literal: c.literal };
    }),
    labels: { command: t.command, literal: t.commandLiteral, expand: t.expand },
    approve: t.approve,
    deny: t.deny
  };
}

// src/broker/service.ts
import { appendFileSync, chmodSync, lstatSync as lstatSync2, mkdirSync as mkdirSync3, rmSync as rmSync3, statSync as statSync4, truncateSync, unlinkSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname as dirname3, join as join6 } from "node:path";

// src/board.ts
import { readdirSync, readFileSync as readFileSync2, renameSync as renameSync2, rmSync, statSync as statSync2, utimesSync as utimesSync2 } from "node:fs";
import { join as join5 } from "node:path";

// src/session-files.ts
import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute as isAbsolute4, resolve as resolve2 } from "node:path";
function normalizedAbsolute(value) {
  return typeof value === "string" && isAbsolute4(value) && resolve2(value) === value;
}
function readSessionInfo(stateDir2, id) {
  try {
    const parsed2 = JSON.parse(readFileSync(sessionInfoPath(stateDir2, id), "utf8"));
    if (parsed2 === null || typeof parsed2 !== "object") return {};
    const { cwd, sharedDir: sharedDir2 } = parsed2;
    return { ...typeof cwd === "string" ? { cwd } : {}, ...normalizedAbsolute(sharedDir2) ? { sharedDir: sharedDir2 } : {} };
  } catch {
    return {};
  }
}

// src/ticket-lifetime.ts
var TICKET_TTL_MS = 10 * 60 * 1e3;

// src/board.ts
var STALE_GRACE_MS = 3e4;
var MAX_SCAN_ATTEMPTS = 5;
var BACKGROUND_PREFIX = "bg-";
function errCode(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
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
    if (errCode(err) === "ENOENT") return [];
    throw err;
  }
}
function sameNames(a, b) {
  const names = new Set(a);
  return a.length === b.length && b.every((name) => names.has(name));
}
function list(stateDir2, session) {
  const dir = boardDir(stateDir2, session);
  const seen = /* @__PURE__ */ new Map();
  for (let attempt = 0; attempt < MAX_SCAN_ATTEMPTS; attempt += 1) {
    const names = listNames(dir);
    const pass = [];
    let vanished = false;
    for (const name of names) {
      const path = join5(dir, name);
      let entry;
      try {
        entry = parseEntry(readFileSync2(path, "utf8"));
      } catch (err) {
        if (errCode(err) !== "ENOENT") throw err;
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
function readBoard(stateDir2, session, now) {
  const out = [];
  for (const { taskId, entry } of list(stateDir2, session)) {
    if (entry === void 0) continue;
    const background = taskId !== void 0;
    if (!background && stale(entry, now)) continue;
    out.push({ ...entry, background });
  }
  return out;
}

// src/protocol.ts
var MAX_TICKETS = 5;
var MAX_REASON_LENGTH = 500;
var MIN_QUERY_LENGTH = 2;
var MAX_QUERY_LENGTH = 200;
var MAX_VAULT_LENGTH = 200;
var TICKET_ID_PATTERN = ticketPattern(TICKET_PREFIX);
var ACKS = ["received", "delivered", "not_delivered"];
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
function lineReader(stream, maxBytes = MAX_LINE_BYTES) {
  let max = maxBytes;
  const lines = [];
  let partial = [];
  let partialSize = 0;
  let ended = false;
  let failure;
  let wake;
  const notify = () => {
    const resolve3 = wake;
    wake = void 0;
    resolve3?.();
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
        await new Promise((resolve3) => {
          wake = resolve3;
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
function isSession(v) {
  return isString(v) && isSessionId(v);
}
function isTicketId(v) {
  return isString(v) && TICKET_ID_PATTERN.test(v);
}
function parseRequest(line) {
  const m = parseObject(line);
  if (m === null || m["v"] !== PROTOCOL_VERSION) return null;
  const v = PROTOCOL_VERSION;
  switch (m["op"]) {
    case "status":
      return { v, op: "status" };
    case "fields": {
      const { ref } = m;
      return isString(ref) ? { v, op: "fields", ref } : null;
    }
    case "search": {
      const { query, vault, fields } = m;
      if (!isString(query) || !isOptionalString(vault)) return null;
      if (vault !== void 0 && (vault.length < 1 || vault.length > MAX_VAULT_LENGTH)) return null;
      if (fields !== void 0 && typeof fields !== "boolean") return null;
      const trimmed = query.trim();
      if (trimmed.length < MIN_QUERY_LENGTH || trimmed.length > MAX_QUERY_LENGTH) return null;
      const req = { v, op: "search", query: trimmed };
      if (vault !== void 0) req.vault = vault;
      if (fields !== void 0) req.fields = fields;
      return req;
    }
    case "issue_tickets": {
      const { ref, reason, count, session, agent } = m;
      if (!isString(ref) || !isString(reason)) return null;
      if (reason.length > MAX_REASON_LENGTH) return null;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_TICKETS) return null;
      if (!isObject(session) || !isSession(session["id"]) || !isOptionalString(session["title"])) return null;
      if (!isObject(agent) || !isString(agent["id"]) || agent["id"] === "" || !isOptionalString(agent["type"])) return null;
      const title = session["title"];
      const type = agent["type"];
      return {
        v,
        op: "issue_tickets",
        ref,
        reason,
        count,
        session: title === void 0 ? { id: session["id"] } : { id: session["id"], title },
        agent: type === void 0 ? { id: agent["id"] } : { id: agent["id"], type }
      };
    }
    case "redeem": {
      const { ticket, session } = m;
      return isString(ticket) && isSession(session) ? { v, op: "redeem", ticket, session } : null;
    }
    case "mask": {
      const { session, tickets } = m;
      if (!isSession(session) || !Array.isArray(tickets) || !tickets.every(isString) || !Object.hasOwn(m, "output")) return null;
      return { v, op: "mask", session, tickets: [...tickets], output: m["output"] };
    }
    case "release": {
      const { session, tickets } = m;
      if (!isSession(session) || !Array.isArray(tickets) || !tickets.every(isString)) return null;
      return { v, op: "release", session, tickets: [...tickets] };
    }
    case "end_session": {
      const { session } = m;
      return isSession(session) ? { v, op: "end_session", session } : null;
    }
    default:
      return null;
  }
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
function parseAck(line) {
  if (line === null) return null;
  const m = parseObject(line);
  if (m === null || m["v"] !== PROTOCOL_VERSION) return null;
  const op = m["op"];
  return ACKS.includes(op) ? op : null;
}

// src/coexist/markers.ts
import { lstatSync, readdirSync as readdirSync2, readFileSync as readFileSync3, rmdirSync, rmSync as rmSync2, statSync as statSync3 } from "node:fs";

// src/coexist/files.ts
import { mkdirSync as mkdirSync2, renameSync as renameSync3, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname2 } from "node:path";
function errCode2(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}
function writeAtomic2(path, text) {
  mkdirSync2(dirname2(path), { recursive: true, mode: 448 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync2(tmp, text, { mode: 384 });
  renameSync3(tmp, path);
}

// src/coexist/markers.ts
function readMarker(shared, session, bridge) {
  let text;
  try {
    text = readFileSync3(markerPath(shared, session, bridge), "utf8");
  } catch (err) {
    if (errCode2(err) === "ENOENT") return void 0;
    throw err;
  }
  return text.split("\n").filter((line) => line !== "");
}
function markTicket(shared, session, bridge, ticket) {
  const ids = readMarker(shared, session, bridge) ?? [];
  if (!ids.includes(ticket)) writeAtomic2(markerPath(shared, session, bridge), `${[...ids, ticket].join("\n")}
`);
}
function unmarkTickets(shared, session, bridge, tickets) {
  const ids = readMarker(shared, session, bridge);
  if (ids === void 0) return;
  const left = ids.filter((t) => !tickets.includes(t));
  if (left.length === ids.length) return;
  if (left.length === 0) rmSync2(markerPath(shared, session, bridge), { force: true });
  else writeAtomic2(markerPath(shared, session, bridge), `${left.join("\n")}
`);
}

// src/session-lifetime.ts
var SESSION_FORGET_MS = 7 * 24 * 60 * 60 * 1e3;
var FORGET_SCAN_MS = 10 * 60 * 1e3;
var SWEEP_AGE_MS = SESSION_FORGET_MS + 60 * 60 * 1e3;

// src/broker/attribution.ts
var RECHECK_MS = 500;
var ATTRIBUTION_WAIT_MS = 3e4;
function attribute(entries, owner, ticket) {
  if (entries.some((e) => e.agent_id !== owner && e.command.includes(ticket))) return { kind: "refused", code: "not_owner" };
  if (entries.some((e) => e.agent_id !== owner)) return { kind: "pending", code: "other_agent" };
  if (entries.length === 0) return { kind: "pending", code: "no_command" };
  const commands = entries.map((e) => ({ command: e.command, cwd: e.cwd, literal: e.command.includes(ticket) }));
  commands.sort((a, b) => Number(b.literal) - Number(a.literal));
  return { kind: "attributed", commands };
}
function sleep(clock, ms, signal) {
  return new Promise((resolve3) => {
    const onAbort = () => {
      clock.clearTimeout(handle);
      resolve3();
    };
    const handle = clock.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve3();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
async function attributeWaiting(read, owner, ticket, clock, signal, waitMs = ATTRIBUTION_WAIT_MS, everyMs = RECHECK_MS) {
  const deadline = clock.now() + waitMs;
  for (; ; ) {
    if (signal.aborted) return null;
    const result = attribute(read(), owner, ticket);
    const left = deadline - clock.now();
    if (result.kind !== "pending" || left <= 0) return result;
    await sleep(clock, Math.min(everyMs, left), signal);
  }
}

// src/mask/masker.ts
function buildMasker(entries) {
  const byNeedle = /* @__PURE__ */ new Map();
  for (const e of entries) for (const n of e.needles) if (!byNeedle.has(n)) byNeedle.set(n, e.replacement);
  if (byNeedle.size === 0) return null;
  const alternatives = [...byNeedle.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(alternatives.join("|"), "g");
  return (s) => s.replace(re, (m) => byNeedle.get(m) ?? "<masked>");
}
function isPlainObject(v) {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
function maskDeep(v, mask) {
  if (typeof v === "string") {
    const masked = mask(v);
    return { changed: masked !== v, value: masked };
  }
  if (Array.isArray(v)) {
    let changed = false;
    const items = v.map((item) => {
      const result = maskDeep(item, mask);
      changed ||= result.changed;
      return result.value;
    });
    return changed ? { changed, value: items } : { changed, value: v };
  }
  if (isPlainObject(v)) {
    let changed = false;
    const entries = Object.entries(v).map(([key, item]) => {
      const result = maskDeep(item, mask);
      changed ||= result.changed;
      return [key, result.value];
    });
    return changed ? { changed, value: Object.fromEntries(entries) } : { changed, value: v };
  }
  return { changed: false, value: v };
}

// src/mask/needles.ts
var PEM_ARMOR = /^-----(BEGIN|END) [A-Z0-9 ]+-----$/;
var BASE64_WRAP = 76;
function needlesFor(value) {
  const out = /* @__PURE__ */ new Set();
  const add = (s) => {
    if (s.length >= MIN_MASK_LENGTH) out.add(s);
  };
  if (value.length < MIN_MASK_LENGTH) return [];
  add(value);
  add(JSON.stringify(value).slice(1, -1));
  const url = encodeURIComponent(value);
  add(url);
  add(url.replace(/%20/g, "+"));
  for (const raw2 of [value, `${value}
`]) {
    const b64 = Buffer.from(raw2, "utf8").toString("base64");
    add(b64);
    add(b64.replace(/=+$/, ""));
    add(Buffer.from(raw2, "utf8").toString("base64url"));
    if (b64.length > BASE64_WRAP) add(b64.replace(/(.{76})/g, "$1\n").replace(/\n$/, ""));
  }
  if (value.includes("\n")) {
    for (const line of value.split("\n")) {
      const t = line.replace(/\r$/, "").trim();
      if (!PEM_ARMOR.test(t)) add(t);
    }
  }
  return [...out];
}

// src/broker/masks.ts
function createMaskBook() {
  const sessions = /* @__PURE__ */ new Map();
  const maskers = /* @__PURE__ */ new Map();
  function masker(session, values) {
    let mask = maskers.get(session);
    if (mask === void 0) {
      mask = buildMasker(
        [...values].map(([value, holders]) => ({ replacement: `<masked ticket=${holders[0]?.ticket ?? "unknown"}>`, needles: needlesFor(value) }))
      );
      maskers.set(session, mask);
    }
    return mask;
  }
  return {
    arm(session, ticket, issuedAt, value) {
      let values = sessions.get(session);
      if (values === void 0) {
        values = /* @__PURE__ */ new Map();
        sessions.set(session, values);
      }
      const holders = values.get(value) ?? [];
      if (!holders.some((h) => h.ticket === ticket)) holders.push({ ticket, issuedAt });
      holders.sort((a, b) => a.issuedAt - b.issuedAt);
      values.set(value, holders);
      maskers.delete(session);
    },
    drop(session, tickets) {
      const dropping = new Set(tickets);
      const dropped = new Map([...dropping].map((t) => [t, "none"]));
      const values = sessions.get(session);
      if (values === void 0) return dropped;
      for (const [value, holders] of values) {
        const left = holders.filter((h) => !dropping.has(h.ticket));
        if (left.length === holders.length) continue;
        for (const h of holders) {
          if (!dropping.has(h.ticket)) continue;
          if (left.length === 0) dropped.set(h.ticket, "unmasked");
          else if (dropped.get(h.ticket) === "none") dropped.set(h.ticket, "kept");
        }
        if (left.length === 0) values.delete(value);
        else values.set(value, left);
      }
      if (values.size === 0) sessions.delete(session);
      maskers.delete(session);
      return dropped;
    },
    holds(session, ticket) {
      const values = sessions.get(session);
      if (values === void 0) return false;
      for (const holders of values.values()) if (holders.some((h) => h.ticket === ticket)) return true;
      return false;
    },
    apply(session, output) {
      const values = sessions.get(session);
      if (values === void 0) return { known: false, changed: false, output };
      const mask = masker(session, values);
      if (mask === null) return { known: true, changed: false, output };
      const { changed, value } = maskDeep(output, mask);
      return { known: true, changed, output: value };
    },
    forget(session) {
      sessions.delete(session);
      maskers.delete(session);
    },
    any: () => sessions.size > 0
  };
}

// src/broker/tickets.ts
import { randomBytes } from "node:crypto";
var BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
function newTicketId(random = randomBytes) {
  let id = TICKET_PREFIX;
  for (const byte of random(16)) id += BASE32.charAt(byte & 31);
  return id;
}
var FINAL = /* @__PURE__ */ new Set(["used", "burned", "expired", "voided"]);
function unref(handle) {
  if (typeof handle === "object" && handle !== null && "unref" in handle && typeof handle.unref === "function") handle.unref();
  return handle;
}
function createTicketBook(clock, newId = newTicketId) {
  const tickets = /* @__PURE__ */ new Map();
  const timers = /* @__PURE__ */ new Map();
  const interrupts = /* @__PURE__ */ new Map();
  function settle(t, state) {
    t.state = state;
    if (state !== "waiting") interrupts.delete(t.id);
    if (FINAL.has(state)) {
      clock.clearTimeout(timers.get(t.id));
      timers.delete(t.id);
    }
  }
  function interrupt(t, why) {
    const notify = interrupts.get(t.id);
    settle(t, why);
    notify?.(why);
  }
  function held(t) {
    return tickets.get(t.id) === t;
  }
  function expire(t) {
    if (held(t) && (t.state === "unused" || t.state === "waiting")) interrupt(t, "expired");
  }
  function arm(t, ms) {
    clock.clearTimeout(timers.get(t.id));
    timers.set(t.id, unref(clock.setTimeout(() => expire(t), ms)));
  }
  function move(t, from, to) {
    if (!held(t) || !from.includes(t.state)) return false;
    settle(t, to);
    return true;
  }
  function answered(t, to) {
    if (held(t) && t.state === "waiting" && clock.now() >= t.expiresAt) {
      interrupt(t, "expired");
      return false;
    }
    return move(t, ["waiting"], to);
  }
  return {
    issue(spec, count) {
      const issuedAt = clock.now();
      const out = [];
      for (let i = 0; i < count; i++) {
        let id = newId();
        while (tickets.has(id)) id = newId();
        const t = { ...spec, id, issuedAt, expiresAt: issuedAt + TICKET_TTL_MS, state: "unused", released: false };
        tickets.set(id, t);
        arm(t, TICKET_TTL_MS);
        out.push(t);
      }
      return out;
    },
    find: (id) => tickets.get(id),
    refusal(t) {
      if (!held(t)) return "unknown";
      if (t.state === "unused" && clock.now() >= t.expiresAt) settle(t, "expired");
      switch (t.state) {
        case "unused":
          return void 0;
        case "waiting":
        case "sending":
        case "received":
          return "busy";
        case "used":
        case "burned":
          return "used";
        case "expired":
          return "expired";
        case "voided":
          return "voided";
      }
    },
    wait(t, onInterrupt) {
      if (!move(t, ["unused"], "waiting")) return false;
      interrupts.set(t.id, onInterrupt);
      return true;
    },
    deny: (t) => answered(t, "burned"),
    approve: (t) => answered(t, "sending"),
    receive: (t) => move(t, ["sending"], "received"),
    deliver: (t) => move(t, ["received"], "used"),
    giveBack(t) {
      if (!held(t)) return false;
      if (t.state !== "waiting" && t.state !== "sending" && t.state !== "received") return false;
      if (t.released) {
        settle(t, "voided");
        return true;
      }
      const left = t.expiresAt - clock.now();
      if (left <= 0) {
        settle(t, "expired");
        return true;
      }
      settle(t, "unused");
      arm(t, left);
      return true;
    },
    voidTicket(t) {
      if (!held(t) || FINAL.has(t.state)) return false;
      interrupt(t, "voided");
      return true;
    },
    release(t) {
      if (!held(t)) return "not_voided";
      if (t.state === "sending" || t.state === "received") {
        t.released = true;
        return "in_flight";
      }
      if (t.state !== "unused" && t.state !== "waiting") return "not_voided";
      interrupt(t, "voided");
      return "voided";
    },
    forget(session) {
      for (const t of [...tickets.values()]) {
        if (t.session !== session) continue;
        if (t.state === "waiting") interrupt(t, "voided");
        clock.clearTimeout(timers.get(t.id));
        timers.delete(t.id);
        interrupts.delete(t.id);
        tickets.delete(t.id);
      }
    },
    live: () => [...tickets.values()].some((t) => !FINAL.has(t.state))
  };
}

// src/broker/service.ts
var WATCH_INTERVAL_MS = 2e3;
var PROBE_TIMEOUT_MS = 1e3;
var REQUEST_READ_TIMEOUT_MS = 3e4;
var ACK_TIMEOUT_MS = 3e4;
var LISTEN_ATTEMPTS = 3;
function fail(code, message) {
  return { ok: false, code, message };
}
function errno(err) {
  return err !== null && typeof err === "object" ? err.code : void 0;
}
function probe(path, timeoutMs) {
  return new Promise((resolve3) => {
    let done = false;
    const socket = connect(path);
    const finish = (answered) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve3(answered);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.on("error", () => finish(false));
    socket.once("connect", () => {
      socket.write(encodeLine({ v: PROTOCOL_VERSION, op: "status" }));
      readLine(socket).then(
        (line) => finish(line !== null && parseResponse(line, "status") !== null),
        () => finish(false)
      );
    });
  });
}
function prepareRunDir(dir) {
  mkdirSync3(dir, { recursive: true, mode: 448 });
  const st = lstatSync2(dir);
  const uid = process.getuid?.();
  if (!st.isDirectory() || uid !== void 0 && st.uid !== uid) {
    throw new Error(`The socket directory ${dir} is not a directory owned by this user`);
  }
  chmodSync(dir, 448);
}
function listen(server, path) {
  return new Promise((resolve3, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve3();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(path);
  });
}
var DEFAULT_IDLE_MINUTES = 60;
var MAX_BROKER_LOG_BYTES = 1024 * 1024;
function idleWindowMs(value) {
  const minutes = value === void 0 || value.trim() === "" ? Number.NaN : Number(value);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_IDLE_MINUTES) * 6e4;
}
function brokerLogPath(stateDir2) {
  return join6(stateDir2, "log", "broker.log");
}
function openBrokerLog(stateDir2) {
  const path = brokerLogPath(stateDir2);
  try {
    mkdirSync3(dirname3(path), { recursive: true, mode: 448 });
    if (statSync4(path).size > MAX_BROKER_LOG_BYTES) truncateSync(path, 0);
  } catch {
  }
  return (event, detail) => {
    try {
      appendFileSync(path, `${JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), event, ...detail })}
`, { mode: 384 });
      chmodSync(path, 384);
    } catch {
    }
  };
}
function failureOf(err) {
  if (err instanceof BackendError) return { code: err.code, message: err.message };
  return { code: "internal", message: "The broker could not reach Bitwarden" };
}
var REFUSALS = {
  unknown: "No such ticket (never issued, or the broker restarted); call issue_tickets for a new one",
  not_owner: "Another session or another agent holds this ticket; a subagent issues its own tickets",
  busy: "The ticket is already waiting for an answer, or its value is being sent",
  used: "The ticket was already used or denied; call issue_tickets for a new one",
  voided: "The ticket was released or voided; call issue_tickets for a new one",
  expired: "The ticket expired after 10 minutes; call issue_tickets for a new one",
  other_agent: "Another agent of this session kept running commands for 30 s; retry when it is done",
  no_command: "No command of the ticket's agent is running; redeem inside the command that needs the value"
};
function refused(code) {
  return fail(code, REFUSALS[code] ?? code);
}
async function startBroker(options) {
  const path = options.socketPath;
  const probeMs = options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
  const log2 = (event, detail) => {
    try {
      options.log(event, detail);
    } catch {
    }
  };
  prepareRunDir(dirname3(path));
  const alreadyServed = () => {
    log2("start", { result: "already-served" });
    options.exit(0);
    return null;
  };
  if (await probe(path, probeMs)) return alreadyServed();
  let refusal;
  let active = 0;
  let exiting = false;
  let lastActivity = Date.now();
  let idleTimer;
  let watch;
  let sweep;
  const server = createServer((socket) => void serve(socket));
  for (let attempt = 1; ; attempt++) {
    try {
      await listen(server, path);
      break;
    } catch (err) {
      if (errno(err) !== "EADDRINUSE" || attempt >= LISTEN_ATTEMPTS) throw err;
      if (await probe(path, probeMs)) return alreadyServed();
      try {
        unlinkSync(path);
      } catch (unlinkErr) {
        if (errno(unlinkErr) !== "ENOENT") throw unlinkErr;
      }
    }
  }
  chmodSync(path, 384);
  const bound = statSync4(path);
  const owns = () => {
    try {
      const now = statSync4(path);
      return now.ino === bound.ino && now.dev === bound.dev;
    } catch {
      return false;
    }
  };
  const backend = options.backend;
  const clock = options.clock ?? systemClock;
  const book = createTicketBook(clock);
  const masks = createMaskBook();
  const seen = /* @__PURE__ */ new Map();
  const markedIn = /* @__PURE__ */ new Map();
  function noteSession(id) {
    seen.set(id, clock.now());
  }
  function sessionShared(session) {
    return readSessionInfo(options.stateDir, session).sharedDir ?? options.sharedDir;
  }
  function markerDirs(session) {
    const dirs = markedIn.get(session);
    return dirs === void 0 || dirs.size === 0 ? [sessionShared(session)] : [...dirs];
  }
  function finish(reason, code, closeServer) {
    if (exiting) return;
    exiting = true;
    clearInterval(watch);
    clock.clearInterval(sweep);
    clearTimeout(idleTimer);
    options.dialog.close();
    const exit = () => {
      if (closeServer && owns()) server.close();
      log2("exit", { reason, code });
      options.exit(code);
    };
    if (closeServer && owns()) {
      void backend.forget("shutdown").then(exit, exit);
      return;
    }
    backend.abort("displaced", "Another broker took over the socket");
    exit();
  }
  function displaced() {
    if (refusal !== void 0 || exiting) return;
    refusal = fail("displaced", "Another broker took over the socket");
    log2("displaced");
    options.dialog.close();
    backend.abort("displaced", refusal.message);
    if (active === 0) finish("displaced", 0, false);
  }
  const forgetMs = options.sessionForgetMs ?? SESSION_FORGET_MS;
  function forgetQuiet() {
    const now = clock.now();
    for (const [id, at] of seen) {
      if (now - at <= forgetMs) continue;
      book.forget(id);
      masks.forget(id);
      markedIn.delete(id);
      seen.delete(id);
    }
  }
  function armIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (exiting || refusal !== void 0) return;
      if (backend.busy()) {
        armIdle();
        return;
      }
      if (active > 0 || book.live() || masks.any()) {
        backend.forget("idle").catch(() => log2("forget", { result: "idle-failed" }));
        armIdle();
      } else {
        finish("idle", 0, true);
      }
    }, options.idleMs);
    idleTimer.unref();
  }
  function touch() {
    lastActivity = Date.now();
    armIdle();
  }
  function ensureOwner() {
    if (owns()) return;
    displaced();
    throw new BackendError("displaced", "Another broker took over the socket");
  }
  async function fields(req) {
    ensureOwner();
    const described = await backend.describe(req.ref);
    return { ok: true, op: "fields", ...described };
  }
  async function searchItems(req) {
    ensureOwner();
    const found2 = await backend.search({
      query: req.query,
      vault: req.vault,
      fields: req.fields === true,
      deadline: clock.now() + (options.searchDeadlineMs ?? SEARCH_DEADLINE_MS)
    });
    const response = { ok: true, op: "search", results: found2.results, truncated: found2.truncated };
    while (response.results.length > 0 && Buffer.byteLength(encodeLine(response)) > MAX_LINE_BYTES) {
      response.results.pop();
      response.truncated = true;
    }
    return response;
  }
  async function issueTickets(req) {
    noteSession(req.session.id);
    ensureOwner();
    const { target, value } = await backend.resolve(req.ref);
    const kind = kindOf(target.cls, value);
    const issued = book.issue(
      {
        session: req.session.id,
        agent: req.agent,
        target,
        kind,
        reason: req.reason,
        title: req.session.title
      },
      req.count
    );
    const first = issued[0];
    if (first === void 0) return fail("internal", "No ticket was issued");
    return {
      ok: true,
      op: "issue_tickets",
      tickets: issued.map((t) => t.id),
      expiresAt: new Date(first.expiresAt).toISOString(),
      field: { ref: target.ref, vault: target.vault, item: target.item, itemType: target.itemType, path: target.path, cls: target.cls, masked: kind.masked, short: kind.short }
    };
  }
  function release(req) {
    noteSession(req.session);
    const results = [];
    const found2 = [...new Set(req.tickets)].map((id) => ({ id, t: book.find(id) }));
    const unmark = found2.filter(({ t }) => t === void 0 || t.session === req.session).map(({ id }) => id);
    const dropped = masks.drop(req.session, unmark);
    for (const { id, t } of found2) {
      if (t !== void 0 && t.session !== req.session) {
        results.push({ ticket: id, result: "not_owner" });
        continue;
      }
      const drop = dropped.get(id) ?? "none";
      const maskResult = drop === "none" ? void 0 : drop === "kept" ? "mask_kept" : "unmasked";
      if (t === void 0) {
        results.push({ ticket: id, result: maskResult ?? "unknown" });
        continue;
      }
      const released = book.release(t);
      if (released === "not_voided") results.push({ ticket: id, result: maskResult ?? "final" });
      else results.push({ ticket: id, result: released });
    }
    for (const dir of markerDirs(req.session)) {
      try {
        unmarkTickets(dir, req.session, BRIDGE_NAME, unmark);
      } catch {
        log2("marker", { result: "unmark-failed" });
      }
    }
    return { ok: true, op: "release", results };
  }
  function mask(req) {
    noteSession(req.session);
    const missing = [...new Set(req.tickets)].filter((id) => !masks.holds(req.session, id));
    if (missing.length > 0) return { ok: true, op: "mask", known: false, changed: false, output: null, missing };
    try {
      const { known, changed, output } = masks.apply(req.session, req.output);
      return { ok: true, op: "mask", known, changed, output: changed ? output : null, missing: [] };
    } catch {
      log2("mask", { result: "internal" });
      return fail("internal", "The broker could not apply the masks");
    }
  }
  function endSession(req) {
    book.forget(req.session);
    masks.forget(req.session);
    seen.delete(req.session);
    const dirs = markedIn.get(req.session) ?? /* @__PURE__ */ new Set();
    markedIn.delete(req.session);
    for (const dir of dirs) {
      try {
        rmSync3(markerPath(dir, req.session, BRIDGE_NAME), { force: true });
      } catch {
        log2("marker", { result: "unmark-failed" });
      }
    }
    return { ok: true, op: "end_session" };
  }
  function brokerRefusal() {
    return refusal;
  }
  async function redeem(req, socket, lines) {
    const answer = (res) => {
      socket.end(encodeLine(res));
      return res.ok ? "ok" : res.code;
    };
    noteSession(req.session);
    const ticket = book.find(req.ticket);
    if (ticket === void 0) return answer(refused("unknown"));
    if (ticket.session !== req.session) return answer(refused("not_owner"));
    const early = book.refusal(ticket);
    if (early !== void 0) return answer(refused(early));
    const closed = new AbortController();
    socket.once("close", () => closed.abort());
    if (socket.destroyed) closed.abort();
    const verdict = await attributeWaiting(
      () => readBoard(options.stateDir, ticket.session, Date.now()),
      ticket.agent.id,
      ticket.id,
      clock,
      closed.signal,
      options.attributionWaitMs ?? ATTRIBUTION_WAIT_MS,
      options.recheckMs ?? RECHECK_MS
    );
    if (verdict === null) return "closed";
    const forgotten = () => book.find(ticket.id) !== ticket;
    if (forgotten()) return answer(refused("unknown"));
    const late = book.refusal(ticket);
    if (late !== void 0) return answer(refused(late));
    const stoppedEarly = brokerRefusal();
    if (stoppedEarly !== void 0) return answer({ ...stoppedEarly });
    if (verdict.kind !== "attributed") return answer(refused(verdict.code));
    const moved = () => answer(refused(forgotten() ? "unknown" : book.refusal(ticket) ?? "busy"));
    const releasedInFetch = () => fail("voided", "The ticket was released while its value was fetched; nothing was sent");
    const sessionEnded = () => fail("voided", "The session ended while the value was fetched; nothing was sent");
    const shown = new AbortController();
    let interrupted = void 0;
    const waiting = book.wait(ticket, (why) => {
      interrupted = why;
      shown.abort();
    });
    if (!waiting) return moved();
    try {
      const onClose = () => shown.abort();
      closed.signal.addEventListener("abort", onClose, { once: true });
      touch();
      let choice;
      try {
        choice = await options.dialog.ask(
          ticketApproval(
            {
              session: { id: ticket.session, title: ticket.title, startDir: readSessionInfo(options.stateDir, ticket.session).cwd },
              agent: ticket.agent,
              account: ticket.target.account,
              vault: ticket.target.vault,
              folder: ticket.target.folder,
              collections: ticket.target.collections,
              item: ticket.target.item,
              itemType: ticket.target.itemType,
              reprompt: ticket.target.reprompt,
              field: ticket.target.path,
              kind: ticket.kind,
              ticket: ticket.id,
              reason: ticket.reason,
              commands: verdict.commands
            },
            options.lang
          ),
          shown.signal
        );
      } finally {
        closed.signal.removeEventListener("abort", onClose);
      }
      if (interrupted !== void 0) return answer(refused(interrupted));
      if (closed.signal.aborted) {
        book.giveBack(ticket);
        return "closed";
      }
      const stopped = brokerRefusal();
      if (stopped !== void 0) {
        book.giveBack(ticket);
        return answer({ ...stopped });
      }
      if (choice === "deny") {
        if (!book.deny(ticket)) return moved();
        return answer(fail("denied", "The user denied the request; the ticket is burned"));
      }
      if (choice !== "approve") {
        book.giveBack(ticket);
        return answer(
          fail("no_dialog", "No approval window can be shown on this host (macOS needs osascript, Linux needs zenity)")
        );
      }
      if (!book.approve(ticket)) return moved();
      let value;
      try {
        ensureOwner();
        value = await backend.fetch(ticket.target);
      } catch (err) {
        const failure = failureOf(err);
        if (failure.code === "displaced") displaced();
        if (forgotten()) return answer(sessionEnded());
        if (ticket.released) {
          book.voidTicket(ticket);
          return answer(releasedInFetch());
        }
        if (failure.code === "not_found" || failure.code === "field_gone") {
          book.voidTicket(ticket);
          return answer(fail("field_gone", `${failure.message.replace(/\.$/, "")}; the ticket is voided`));
        }
        if (failure.code === "no_permission") {
          book.voidTicket(ticket);
          return answer(fail("no_permission", `${failure.message.replace(/\.$/, "")}; the ticket is voided`));
        }
        book.giveBack(ticket);
        return answer(fail(failure.code, failure.message));
      } finally {
        touch();
      }
      if (forgotten()) return answer(sessionEnded());
      if (ticket.released) {
        book.voidTicket(ticket);
        return answer(releasedInFetch());
      }
      const kind = kindOf(ticket.target.cls, value);
      if (kind.masked) {
        try {
          const dir = sessionShared(ticket.session);
          const dirs = markedIn.get(ticket.session) ?? /* @__PURE__ */ new Set();
          dirs.add(dir);
          markedIn.set(ticket.session, dirs);
          markTicket(dir, ticket.session, BRIDGE_NAME, ticket.id);
        } catch {
          book.giveBack(ticket);
          log2("marker", { result: "mark-failed" });
          return answer(fail("internal", "The mask marker could not be written; nothing was sent"));
        }
        masks.arm(ticket.session, ticket.id, ticket.issuedAt, value);
      }
      if (closed.signal.aborted) {
        book.giveBack(ticket);
        return "closed";
      }
      const ackMs = options.ackTimeoutMs ?? ACK_TIMEOUT_MS;
      let ackTimedOut = false;
      const readAck = async () => {
        const timer = clock.setTimeout(() => {
          ackTimedOut = true;
          socket.destroy();
        }, ackMs);
        try {
          return parseAck(await lines.next().catch(() => null));
        } finally {
          clock.clearTimeout(timer);
        }
      };
      const ackTimeout = () => {
        socket.destroy();
        if (!forgotten()) {
          book.receive(ticket);
          book.deliver(ticket);
        }
        return "ack_timeout";
      };
      socket.write(encodeLine({ ok: true, op: "redeem", value }));
      const received = await readAck();
      if (received !== "received") {
        if (ackTimedOut) return ackTimeout();
        book.giveBack(ticket);
        socket.destroy();
        return "not_received";
      }
      if (!book.receive(ticket) && !forgotten()) {
        socket.destroy();
        return "not_applied";
      }
      const delivered = await readAck();
      let result;
      if (forgotten()) {
        result = "session_ended";
      } else if (delivered !== "delivered" && ackTimedOut) {
        return ackTimeout();
      } else if (delivered !== "delivered") {
        book.giveBack(ticket);
        socket.destroy();
        return "not_delivered";
      } else {
        result = book.deliver(ticket) ? "ok" : "not_applied";
      }
      socket.end();
      return result;
    } catch (err) {
      book.giveBack(ticket);
      throw err;
    }
  }
  async function handle(req) {
    if (refusal !== void 0) return { ...refusal };
    switch (req.op) {
      case "status":
        return { ok: true, op: "status", account: backend.account() ?? null, exitsAt: new Date(lastActivity + options.idleMs).toISOString() };
      case "release":
        return release(req);
      case "mask":
        return mask(req);
      case "end_session":
        return endSession(req);
      case "redeem":
        return fail("internal", `${req.op} is not served here`);
      default:
        break;
    }
    touch();
    try {
      if (req.op === "fields") return await fields(req);
      if (req.op === "search") return await searchItems(req);
      return await issueTickets(req);
    } catch (err) {
      const failure = failureOf(err);
      if (failure.code === "displaced") displaced();
      return fail(failure.code, failure.message);
    } finally {
      touch();
    }
  }
  async function serve(socket) {
    socket.on("error", () => {
    });
    active += 1;
    try {
      socket.setTimeout(REQUEST_READ_TIMEOUT_MS, () => socket.destroy());
      const lines = lineReader(socket, MAX_OUTPUT_BYTES);
      let line;
      try {
        line = await lines.next();
      } catch {
        line = null;
      }
      socket.setTimeout(0);
      if (line === null) {
        socket.destroy();
        return;
      }
      const req = parseRequest(line);
      if (req?.op !== "mask" && Buffer.byteLength(line) > MAX_LINE_BYTES) {
        log2("request", { op: req?.op ?? "malformed", result: "too_long" });
        socket.destroy();
        return;
      }
      lines.limit(MAX_LINE_BYTES);
      if (req?.op === "redeem" && refusal === void 0) {
        let result;
        try {
          result = await redeem(req, socket, lines);
        } catch {
          if (!socket.destroyed && !socket.writableEnded) {
            socket.end(encodeLine(fail("internal", "The broker could not serve this redeem")));
          }
          result = "internal";
        }
        log2("request", { op: "redeem", result });
        return;
      }
      let response;
      const started = clock.now();
      try {
        response = req === null ? fail("internal", "Malformed request") : await handle(req);
      } catch {
        response = fail("internal", "The broker could not serve this request");
      }
      const detail = { op: req?.op ?? "malformed", result: response.ok ? "ok" : response.code };
      if (req?.op === "search") {
        detail["ms"] = clock.now() - started;
        detail["hits"] = response.ok && response.op === "search" ? response.results.length : 0;
        if (response.ok && response.op === "search") {
          detail["truncated"] = response.truncated;
        }
      }
      log2("request", detail);
      socket.end(encodeLine(response));
    } finally {
      active -= 1;
      if (refusal?.code === "displaced" && active === 0) finish("displaced", 0, false);
    }
  }
  watch = setInterval(() => {
    if (!owns()) displaced();
  }, options.watchMs ?? WATCH_INTERVAL_MS);
  watch.unref();
  sweep = clock.setInterval(forgetQuiet, Math.min(forgetMs, FORGET_SCAN_MS));
  armIdle();
  log2("start", { result: "listening" });
  return { server, owns };
}

// src/broker/main.ts
function errorCode(err) {
  if (err !== null && typeof err === "object") {
    const code = err.code;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]{0,31}$/.test(code)) return code;
    const name = err.name;
    if (typeof name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name)) return name;
  }
  return "unknown";
}
var env = process.env;
var stateDir = resolveStateDir(env);
var log = openBrokerLog(stateDir);
var pluginRoot = fileURLToPath(new URL("..", import.meta.url));
var bwPath = bwPathFromSetting(env["BW_BRIDGE_BW_PATH"]);
startBroker({
  socketPath: socketPath(stateDir, process.getuid?.() ?? 0, tmpdir(), env["XDG_RUNTIME_DIR"]),
  stateDir,
  sharedDir: sharedDir(env),
  backend: createBitwardenBackend({
    env,
    bwPath,
    node: process.execPath,
    clock: systemClock,
    log
  }),
  dialog: platformDialog(runCommand, process.platform, pluginRoot),
  lang: env["BW_BRIDGE_LANGUAGE"],
  idleMs: idleWindowMs(env["BW_BRIDGE_IDLE_MINUTES"]),
  exit: (code) => process.exit(code),
  log
}).catch((err) => {
  log("fatal", { code: errorCode(err) });
  process.exit(1);
});

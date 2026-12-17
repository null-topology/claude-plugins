# Test parity with the copied 1password-bridge tests

The plugin started as a copy of 1password-bridge 0.4.0, tests included. As the copy became the
Bitwarden plugin, the tests below were deleted or replaced. Every other copied test still exists
under its own title and passes.

A title changed only by the plugin's name mapping (op -> bw, `OP_BRIDGE_` -> `BW_BRIDGE_`,
1password-bridge -> bitwarden-bridge, the ticket prefix `tkt_` -> `bwt_`, versions, server name,
protocol version) counts as the same test. These copied titles exist only in their mapped form:

| File | Copied title | Title here |
| --- | --- | --- |
| `broker/service.test.ts` | idle window from OP_BRIDGE_IDLE_MINUTES, 60 minutes by default | idle window from BW_BRIDGE_IDLE_MINUTES, 60 minutes by default |
| `broker/tickets.test.ts` | tkt_ and 16 lower-case base32 characters | bwt_ and 16 lower-case base32 characters |
| `bundle.test.ts` | bin/op-bridge is executable and runs the CLI bundle | bin/bw-bridge is executable and runs the CLI bundle |
| `cli/redeem.test.ts` | no OP_BRIDGE_STATE_DIR is not_set_up, exit 22, without a connection | no BW_BRIDGE_STATE_DIR is not_set_up, exit 22, without a connection |
| `hooks/pre-tool-use.test.ts` | mcp__plugin_1password-bridge_op__${tool} | mcp__plugin_bitwarden-bridge_bw__${tool} |
| `mcp/broker-client.test.ts` | passes the OP_BRIDGE_ settings and pins CLAUDE_PLUGIN_DATA to the state directory | passes the BW_BRIDGE_ settings and pins CLAUDE_PLUGIN_DATA to the state directory |
| `package.test.ts` | the version is 0.4.0 everywhere, the marketplace entry included | the version is 0.1.0 everywhere, the marketplace entry included |
| `plugin-hooks.test.ts` | the plugin has one MCP server, op | the plugin has one MCP server, bw |
| `protocol.test.ts` | the protocol version is 4 | the protocol version is 1 |

## Files deleted with the module they tested

| Deleted test file | Replaced by | Why |
| --- | --- | --- |
| `broker/onepassword.test.ts` (12) | `broker/bitwarden.test.ts`, `broker/bw-commands.test.ts` | the 1Password SDK client is gone; bw runs as an external CLI |
| `broker/pool.test.ts` (28) | `broker/bw-queue.test.ts`, `broker/session-key.test.ts`, `broker/bw-runner.test.ts`; its ownership checks: "a replaced socket path answers displaced, asks the backend nothing and exits without unlinking the new socket" in `broker/service.test.ts` (the service checks ownership before each backend operation) | the client pool became a queue of bw children with the session key |
| `broker/lookup.test.ts` (52) | `broker/bw-lookup.test.ts` | vaults, items, fields and binding of Bitwarden |
| `broker/search.test.ts` (26) | `broker/bw-search.test.ts`; through the broker: "a search answer over the line limit drops its last hits and is marked truncated" and "the search log line has op, result, ms and hits, never the query" in `broker/service.test.ts` | search runs on `bw list items` |
| `ref.test.ts` (12) | `bw-ref.test.ts` | `bw://` references |
| `classify.test.ts` (8) | `fields.test.ts` | the field table and its classes |
| `mcp/accounts.test.ts` (17) | none | the `accounts` tool is gone: one Bitwarden account, the one bw is logged in to; the `status` round trip in `protocol.test.ts` covers the account. Its guard that an unset optional setting left as a `${...}` placeholder counts as unset now applies to `bw_path`: "absent, empty and a whole unsubstituted ${...} placeholder are no setting" in `broker/bw-binary.test.ts` |
| `wasm-guard.mjs` (helper) | none | no SDK and no WebAssembly to guard against |

## Single tests deleted or replaced

| File | Deleted title | Replaced by, or why |
| --- | --- | --- |
| `broker/redeem.test.ts` | a stuck broker kills its open window and starts no queued one | no stuck state: a bw child past its deadline is killed and the queue goes on (`bw-runner.test.ts`, `bw-queue.test.ts`); a broker that stops still kills its window: "a displaced broker kills its open window, starts no queued one and exits" |
| `broker/service.test.ts` | a successful attempt logs result ok and its duration, nothing else | no desktop app connect to log; the unlock and sync log lines are covered in `session-key.test.ts` |
| `broker/service.test.ts` | a failed attempt logs the mapped code, never the account or the SDK text, and rethrows the same error | as above; "a backend error answers its own code and fixed text; any other error answers internal with a fixed text" |
| `broker/service.test.ts` | a log that throws does not change the attempt | as above |
| `broker/service.test.ts` | a replaced socket path answers displaced, calls no SDK and exits without unlinking the new socket | "a replaced socket path answers displaced, asks the backend nothing and exits without unlinking the new socket" |
| `broker/service.test.ts` | onStuck answers auth_timeout, removes its own socket and exits | no stuck state (see above); the owned exit is "idle with no live work: the broker exits after one shutdown forget and never an idle forget" |
| `broker/service.test.ts` | status lists warm accounts and the idle exit time | "status answers the account and the idle exit time; null while the backend holds none" |
| `broker/lifetime.test.ts` | a live ticket keeps the process; the idle window drops the 1Password clients | "a live ticket keeps the process; the idle window forgets the key" |
| `broker/lifetime.test.ts` | an unanswered window does not keep the 1Password clients past the idle window; the approved fetch connects again | "an unanswered window does not defer forgetting the key; the approved fetch unlocks again" |
| `broker/lifetime.test.ts` | a delivery the CLI does not acknowledge does not keep the 1Password clients past the idle window | "a delivery the CLI does not acknowledge does not defer forgetting the key" |
| `broker/lifetime.test.ts` | a keep-alive ping that never returns does not end the broker; the masks stay | no keep-alive pings; "a failed idle forget is logged and the broker keeps serving with its masks" |
| `broker/lifetime.test.ts` | a 1Password operation in flight defers the drop of the clients | "a bw job in flight defers forgetting the key" |
| `broker/dialog.test.ts` | a subagent is shown with its type; missing title, start directory and section are left out | "a subagent is shown with its type; missing title, start directory, folder and collections are left out" |
| `broker/ticket-ops.test.ts` | a one-time password names the attribute in its type and is unmasked | "a plain field is summarised as plain and unmasked"; TOTP codes are plain in `fields.test.ts` and `bw-lookup.test.ts` |
| `protocol.test.ts` | a search answer parses back, field hits with and without a section | "a search answer parses back, item and field hits with and without a place" |
| `protocol.test.ts` | a fields answer carries vaultId only when set | "a fields answer parses back as an item description, the folder only when set" |
| `strings.test.ts` | the SDK integration setting is the 1Password app label, untranslated | "no desktop app setting label of the copied backend is left" |
| `bundle.test.ts` | the wasm guard reports a .wasm read and a WebAssembly compile | no guard (see above) |
| `bundle.test.ts` | imports without reading a .wasm file or using WebAssembly, then answers status | "starts and answers status with no account, without running bw" |
| `bundle.test.ts` | the broker bundles the SDK with the sdk-core stub in place of its WebAssembly core | "no bundle names @1password: the broker runs the external bw and bundles no password manager SDK" |
| `bundle.test.ts` | the hook, the server and the CLI bundle no 1Password SDK code | as above, for all four bundles |
| `bundle.test.ts` | the hook bundles no broker module: it reaches the broker through the client only | "the hook bundles no broker module beyond the lookup of bw: it reaches the broker through the client only" (SessionStart looks for bw as the broker does) |
| `bundle.test.ts` | initializes with the instructions and lists accounts, fields, issue_tickets and release | "initializes with the instructions and lists search, fields, issue_tickets and release" |
| `hooks/session-start.test.ts` | macOS with the app and osascript: nothing | "macOS with bw and osascript and no 1Password app: nothing" |
| `hooks/session-start.test.ts` | macOS with the app under the home directory: nothing | no app to look for; "bw absent from PATH but set through CLAUDE_PLUGIN_OPTION_BW_PATH to an executable: no note" |
| `hooks/session-start.test.ts` | macOS without the app: systemMessage and additionalContext name the library | "macOS without bw: systemMessage and additionalContext name the install command and the setting" |
| `hooks/session-start.test.ts` | macOS without osascript and the app: tickets can be neither issued nor redeemed | "macOS without osascript and bw: tickets can be neither issued nor redeemed" |
| `hooks/session-start.test.ts` | Linux with zenity on PATH and the library in any SDK location: nothing | "Linux with zenity on PATH and bw: nothing" |
| `hooks/session-start.test.ts` | Linux without the app: the library is named; tickets can be neither issued nor redeemed | "Linux without bw: the install command is named; tickets can be neither issued nor redeemed" |
| `hooks/session-start.test.ts` | deletes the grants and env files 0.1.0 left in any session directory | none: SessionStart removes no file this plugin never writes |
| `hooks/session-start.test.ts` | a leftover that cannot be deleted stops neither the sweep nor the other leftover | as above |
| `hooks/session-start.test.ts` | removes the 0.3.0 marker of the session | as above: this plugin keeps its marker only in the shared directory |
| `hooks/session-start.test.ts` | a session directory without last-seen (0.1.0) is swept by its own mtime | "a session directory without last-seen is swept by its own mtime" |
| `mcp/tools.test.ts` | lists op and configured accounts and marks the warm ones from the broker status | the `accounts` tool is gone |
| `mcp/tools.test.ts` | falls back to the configured list when op is missing, and does not start the broker | the `accounts` tool is gone |
| `mcp/tools.test.ts` | with no account known it says how to add one | the `accounts` tool is gone; a bw that is not logged in answers `not_logged_in` with the login command (`session-key.test.ts`) |
| `mcp/tools.test.ts` | `account` picks one of several accounts; without it several accounts are an error | "sends no account: one Bitwarden account, the one bw is logged in to" |
| `mcp/tools.test.ts` | lists accounts, search, fields, issue_tickets and release; the hook-set fields are described as such | "lists search, fields, issue_tickets and release; the hook-set fields are described as such" |
| `mcp/tools.test.ts` | lists titles, sections, types, masking and references, without a session | "lists paths, labels, types, classes and refs, without a session" |
| `mcp/tools.test.ts` | an item found through the alias or in another vault: refs name the real vault by id | "prints the canonical refs the broker gives, not the ref the agent wrote" |
| `mcp/tools.test.ts` | sends a trimmed query without a session and prints id refs, never the query | "sends a trimmed query without a session and prints the refs, never the query" |
| `mcp/tools.test.ts` | no hit in title mode suggests fields: true; truncated and skipped are said | "no hit in name mode suggests fields: true; a partial list is said" (`skipped` is gone) |
| `mcp/tools.test.ts` | no hit with skipped items only does not claim no match at all | `skipped` is gone: a search lists every item `bw list items` returns |
| `mcp/tools.test.ts` | a title with a quote or a newline cannot forge a line: every title is JSON-quoted | "a name with a quote or a newline cannot forge a line: every name is JSON-quoted" |
| `package.test.ts` | the runtime dependencies are the 1Password SDK, the MCP SDK and zod | "the runtime dependencies are the MCP SDK and zod; neither file names the 1Password SDK" |
| `package.test.ts` | the grants store and variable naming are gone | none: the files it checked were never part of this plugin |
| `cli/redeem.test.ts` | exit code 28 stays unused | "exit code 28 is peer_outdated": the code was kept free for the refusal beside an older 1password-bridge |
| `package.test.ts` | the README describes tickets and nothing of 0.1.0 | "the README describes tickets and nothing of the copied backend" |
| `package.test.ts` | the README states the limits settled in the phase 3 review | "the README states its limits generically" |
| `package.test.ts` | the README describes the use beside bitwarden-bridge, the shared directory and protocol 4 | "the README describes the use beside 1password-bridge, the shared directory and peer_outdated" |

# bitwarden-bridge

Hands Bitwarden fields to Claude Code commands through one-use tickets, each use approved in a
window that shows the command, and masks secret values in Bash output.

## Why

A command that needs a token usually gets it pasted into the chat or read from a file, and from
then on the value sits in the transcript, in tool output and in whatever Claude writes next. This
plugin keeps the value out of the conversation. Claude asks for a ticket to a Bitwarden field and
puts `"$(bw-bridge redeem <ticket>)"` into the command that needs the value. When the command
runs, a window on your screen shows which session and agent ask, for which field, why, and the
command itself. Only after you approve does the value go to that command, once, on the stdout of
`bw-bridge`. If a secret value of 8 or more characters shows up in a Bash command's output anyway,
in one of the forms listed under [Masking](#masking), it is replaced with `<masked ticket=bwt_…>`
before Claude sees it. The output of other tools is not masked.

The plugin reaches Bitwarden through the Bitwarden CLI, `bw`, unlocked through Bitwarden Desktop
and its biometric unlock (Touch ID on macOS). It uses your own `bw` login, the one your terminal
uses: when `bw` is logged in already, there is nothing to set up. It never locks `bw`; when it is
done with the vault, it forgets its session key.

The masking is a safety net against accidental exposure, not a barrier against the agent. See
[Limits](#limits).

## What it does

### Tools

The MCP server `bw` provides four tools; Claude Code names them
`mcp__plugin_bitwarden-bridge_bw__<tool>`. None of them opens the approval window or returns a
value. One made while the broker holds no session key (the first use, and the first after the idle
window) may show the Touch ID prompt of Bitwarden Desktop.

| Tool | What it does |
| --- | --- |
| `search` | Finds items by a part of their name (`query`, 2 to 200 characters, case-insensitive), in every vault or in the one `vault` names. With `fields: true` it also matches custom field names. Returns refs, ready for `fields` (an item) or `issue_tickets` (a field). No values. |
| `fields` | Lists an item's fields that have a value: path, label, type, whether a value is masked, and a ref for each, ready for `issue_tickets`. No values. |
| `issue_tickets` | Issues 1 to 5 tickets (`count`, default 1) for one field, with a `reason` of at most 500 characters for the window. Returns the ticket ids, their expiry and a preview of the field (its class, masked or not). |
| `release` | Voids unused tickets and drops the masks of used ones (see [Masking](#masking) for its answers). A ticket whose value is on its way to a running command answers `in_flight`: it ends used or voided and no longer masks that command's output, though another ticket of the session may still mask the same value. |

### References

`bw://` is this plugin's own address form, which Bitwarden itself does not have: no Bitwarden menu
or export produces one. You never type or copy a ref. You name the item in your own words, and
Claude gets every ref from `search` and `fields`.

An item is `bw://<vault>/<item>`, a field `bw://<vault>/<item>/<field path>`. A segment is an id or
a name (case-insensitive); a name that matches several objects is refused as `ambiguous`, listing
their ids. `~` is the personal vault (`My vault`, `personal` and `private` work too, unless an
organization has that name); an organization is named by its name or id. Folders and collections
are not part of a ref; `search`, `fields` and the window show them.

| Field path | Field | Class |
| --- | --- | --- |
| `login/username` | the login's username | plain |
| `login/password` | the login's password | secret |
| `login/totp` | the current one-time code | plain |
| `login/uri/<n>` | the n-th URI, from 1 | plain |
| `card/holder`, `card/brand`, `card/exp-month`, `card/exp-year` | the card | plain |
| `card/number`, `card/code` | the card | secret |
| `identity/<key>` | an identity field such as `identity/email` or `identity/first-name` | secret for `ssn`, `passport-number` and `license-number`; plain otherwise |
| `ssh/private-key` | the SSH key | secret |
| `ssh/public-key`, `ssh/fingerprint` | the SSH key | plain |
| `bank/<key>` | a bank account field | secret for `account-number`, `pin` and `iban`; plain otherwise |
| `license/<key>` | a driver's license field | secret for `number`; plain otherwise |
| `passport/<key>` | a passport field | secret for `number` and `national-id`; plain otherwise |
| `notes` | the item's notes | secret |
| `fields/<name>` | a custom field | hidden: secret; text and boolean: plain; linked: the class of the field it links to |
| `fields/#<n>` | the n-th custom field, from 1 | as above |

A custom field whose name is empty, holds `/`, starts with `#`, looks like an id or is shared by
another custom field of the item is listed as `fields/#<n>` only. A field that has no value is not
listed. A field the account may not view (an organization can hide passwords) is listed as hidden
and cannot be issued. Items with master password re-prompt can be issued; the window shows a
re-prompt row for them. Items in the trash are treated as gone.

#### Search

`search` runs one `bw list items` (for one organization when `vault` names one) and reads the
item list in the broker's memory; it matches and returns names only. No value leaves the broker,
and the list is dropped when the search returns. With `fields: true` it matches the
names of custom fields that have a value or are hidden. The query is not written to any log. A
search has 60 seconds. When they pass before `bw list items` returns, it answers `timeout`. A
search stopped after the list returned, at 100 hits, at the answer size limit or at the 60
seconds, returns what it found, marked as partial; finding no match before it stopped does not
mean nothing matches.

A typical flow: `search` for the item, `fields` on an item ref to see its fields, then
`issue_tickets` on the field ref.

### A use

1. Claude calls `issue_tickets` with the field ref and a concrete reason. The broker looks the
   field up, reads it once to classify it, drops the value and creates the tickets in its memory.
   A ticket belongs to the agent that issued it (the main agent or one subagent), is valid for 10
   minutes and serves one use.
2. Claude runs a command such as `TOKEN="$(bw-bridge redeem bwt_…)" && curl -H "Authorization: Bearer $TOKEN" …`.
   `bw-bridge` connects to the broker and names the ticket.
3. The broker checks that the ticket belongs to the calling session and finds the command through
   the session's list of running Bash commands, which the plugin's hooks keep. While another agent
   of the session runs a command, or the ticket's owner runs none, it waits up to 30 seconds.
4. The window, titled Bitwarden Bridge, shows the session title and id, the agent, the directory
   the session started in, the account (email and server), the vault (`My vault` for the personal
   vault, an organization as `<name> (organization)`), the folder or collections, the item and its
   type, a re-prompt row when the item has it, the field path, its class, the ticket id, the reason,
   and every running command of the owner with its directory. On macOS a long command shows its
   first line and expands on request; zenity shows up to 40 lines of each.
5. Approve: the broker reads the field again, by the item and field fixed at issue. If the broker
   forgot its session key in the meantime, the Touch ID prompt follows. For a secret of 8 or more
   characters it lists the ticket in its marker file in the session's shared `masked` directory
   and arms the mask, then sends the value. `bw-bridge` prints it, with no newline, and confirms
   delivery. The ticket is used. Deny: the ticket is burned and `bw-bridge` fails with `denied`.

A field that changed since the ticket was issued (an edited item for a field reached by position, a
renamed or retyped named field, a field of another class) or whose item is gone is not delivered:
the redeem answers `field_gone` and the ticket is voided.
A redeem that never got its answer (the command was interrupted, the window closed with the
command, the vault stayed locked) leaves the ticket unused while its 10 minutes last. One window
shows at a time; the next waits. There is no window timeout.

### bw-bridge

`bw-bridge redeem <ticket>` writes the value to stdout and nothing else. It never starts the
broker. Before it connects, it refuses with exit 2 when its stdout is closed or `/dev/null`: the
value would be lost while delivery is confirmed, so nothing is sent and the ticket stays unused.
Capture the value with `"$(bw-bridge redeem <ticket>)"` instead. On failure it writes one line to
stderr, `bw-bridge: <code>: <message>`, without the value, and exits with its own code:

| Exit | Code | Meaning |
| --- | --- | --- |
| 1 | other | no window backend, an internal error |
| 1 | `untrusted` | the socket or its directory failed the owner and permission check; nothing was sent |
| 1 | `protocol` | the broker sent an answer bw-bridge does not understand |
| 2 | `usage` | wrong arguments, or stdout is closed or `/dev/null`; nothing was sent |
| 10 | `denied` | you denied; the ticket is burned |
| 11 | `expired` | the ticket's 10 minutes passed |
| 12 | `busy` | the same ticket is already waiting for an answer, or its value is being sent |
| 13 | `not_owner` | another session or another agent holds the ticket, or `CLAUDE_CODE_SESSION_ID` is missing or not a session id (nothing was sent) |
| 14 | `other_agent` | for 30 seconds another agent of the session had a command running |
| 15 | `no_command` | for 30 seconds no command of the ticket's owner was running |
| 16 | `unknown` | no such ticket (never issued, its session ended, or the broker restarted) |
| 17 | `used` | already used or denied |
| 18 | `voided` | released, or the session ended while its window was open or its value was fetched |
| 19 | `field_gone` | the field or its item changed or is gone; the ticket is voided |
| 20 | `broker_down` | the broker's socket is not reachable; if the broker stopped, its tickets are gone |
| 21 | `not_delivered` | writing to stdout failed; the ticket is given back, and stays usable while its 10 minutes last and it was not released. A broker that waited 30 seconds for this redeem's acknowledgement without getting it has already ended the ticket as used |
| 22 | `not_set_up` | the shell has no `BW_BRIDGE_STATE_DIR`: the SessionStart hook that ran for this session was an older version's, or none ran; nothing was sent and the ticket is unchanged (see [Update](#update)) |
| 23 | `locked` | the vault stayed locked: the Touch ID prompt was cancelled or failed, or Bitwarden Desktop does not run with biometric unlock; the ticket is unchanged |
| 24 | `not_logged_in` | `bw` is not logged in; the message names the login command (see [First login](#first-login)); the ticket is unchanged |
| 25 | `bw_missing` | no `bw` found, or it cannot be read; the ticket is unchanged |
| 26 | `bw_too_old` | `bw` is older than 2026.11.2; the ticket is unchanged |
| 27 | `no_permission` | the account may not view this field; the ticket is voided |
| 28 | `peer_outdated` | 1password-bridge older than 0.4.0 is active in this session (see [Using it beside 1password-bridge](#using-it-beside-1password-bridge)); nothing was sent and the ticket is unchanged |
| 29 | `timeout` | Bitwarden did not answer in time; the ticket is unchanged |

### Masking

Secret fields are masked: the classes in [References](#references). Values shorter than 8
characters are delivered but not masked; `issue_tickets` says so in its preview. The preview and
the window go by the field at issue; masking goes by the value fetched at approve.

At approve, before a secret of 8 or more characters leaves the broker, the broker adds the value to
the session's masks and lists the ticket id in its marker file, `masked/bitwarden-bridge` in the
session's shared directory (ids only; see [Files and environment variables](#files-and-environment-variables)).
A mask covers the value itself, its JSON-escaped and URL-encoded forms, its base64 forms
(standard, unpadded, URL-safe and wrapped at 76 columns, of the value and of the value plus a
newline), and each trimmed line of 8 or more characters of a multi-line value, except PEM armor
lines.

Only Bash output is masked. While the marker exists, the PostToolUse hook sends the output of
every Bash call to the broker and Claude sees the masked output. Masking covers every string of
the output (`stdout`, `stderr`); keys, booleans and numbers stay, so the output keeps the Bash
output format. If the broker cannot mask (it is not running, it no longer knows a ticket's mask,
or the marker cannot be read), the output is withheld: every string becomes a note, which names
the tickets to `release` when it can.

A failed command's output cannot be rewritten, so while the marker exists a failed Bash command
normally ends with a line `[exit N]` and exits 0, and its output goes through masking. Claude
reads that line before treating a command as successful. When a failed command's output reaches
the hooks unmasked, Claude is told which ticket's value it may hold.

A mask lasts until the session ends or its ticket is released. One value delivered by several
tickets has one mask; it stays until all of them are released. `release` drops a ticket's mask and
answers `unmasked` when at least one value the ticket held is no longer masked by any ticket
(copies written earlier to files or logs then show it in plain text), or `mask_kept` when every
value it held stays masked under another ticket of the session.

### The broker

One broker process per user and protocol version serves every session. The MCP server starts it
when `search`, `fields`, `issue_tickets` or `release` finds none running; the hooks and
`bw-bridge` never start it. It holds the tickets and the masks in memory, runs `bw`, and draws the
windows.

- **One `bw` at a time.** Every `bw` command runs in one queue, each with its own deadline (120
  seconds; 75 seconds for the unlock). A command past its deadline is stopped and the request
  answers `timeout`; the queue goes on.
- **Unlock.** When a request needs the vault and the broker holds no session key, it reads
  `bw status` and runs `bw unlock`, which asks Bitwarden Desktop; the desktop shows its Touch ID
  prompt. The session key stays in the broker's memory; it is never written to a file or a log.
  The window's account row comes from `bw status`.
- **Sync.** Reads come from `bw`'s last sync. The broker runs `bw sync` after each
  unlock, before `search`, `fields` and `issue_tickets` when the last sync is older than 5 minutes,
  and before the read at approve or a `not_found` answer when it is older than 60 seconds.
- **Idle window.** When `idle_window_minutes` have passed since the last `search`, `fields`,
  `issue_tickets` or redeem, the broker forgets its session key; tickets and masks stay, and the
  next use unlocks again with Touch ID. When no client is connected and no session holds a ticket
  that can still be used or a mask, the broker exits instead, after stopping a running `bw`
  command (for at most 5 seconds), and forgets the key with it. The broker never runs `bw lock`:
  it would also end a session you unlocked in a terminal.
- It forgets a session's tickets and masks after 7 days without a request for that session. A
  restart forgets every ticket: `redeem` answers `unknown` and Claude issues new ones.

The socket is `<state>/run/broker-v1.sock` when that path is at most 100 bytes. When it is longer,
the socket moves to `$XDG_RUNTIME_DIR/bitwarden-bridge/broker-v1.sock` (when `XDG_RUNTIME_DIR` is
set and absolute and that path is at most 100 bytes), else to
`<tmpdir>/bitwarden-bridge-<uid>/broker-v1.sock`. Before every connect, the MCP server, the hooks
and `bw-bridge` check that the socket's directory is a real directory owned by you with no group or
other permission bits, and that the socket is a socket owned by you.

## Using it beside 1password-bridge

bitwarden-bridge and 1password-bridge can be installed alone or together. Beside bitwarden-bridge,
1password-bridge must be 0.4.0 or later. Each masks the Bash output with every bridge that
delivered a value in the session, so a command that prints values from both is masked whichever
hook finishes last. The two share one directory, `~/.local/state/claude-secret-bridges` (or
`$XDG_STATE_HOME/claude-secret-bridges`), where each registers per session and keeps its marker,
and one exit trap, `bin/exit-trap.sh`, which is the same file in both plugins.

1password-bridge before 0.4.0 does not register and keeps its own exit trap. Beside it,
`bw-bridge redeem` refuses with `peer_outdated` (exit 28) before it sends anything: update
1password-bridge, then run `/reload-plugins` and `/clear`. Its own values stay masked by its own
hooks meanwhile.

## Install

```sh
claude plugin marketplace add null-topology/claude-plugins
claude plugin install bitwarden-bridge@null-topology
```

If `bw` is not logged in yet, log in once (see [First login](#first-login)). Then restart Claude
Code, so that the MCP server and the hooks start.

### Requirements

- Bitwarden Desktop, running, with biometric unlock enabled for the account (Touch ID on macOS).
- The Bitwarden CLI, `@bitwarden/cli` 2026.11.2 or later, as `bw` on `PATH` or at the path the
  `bw_path` setting names: `npm install -g @bitwarden/cli`.
- Node.js 22.18 or later, as `node` on `PATH`: the hooks, the MCP server, `bw-bridge` and the
  broker run it, and the broker runs a `bw` installed through npm with this `node`.
- The approval window: on macOS `/usr/bin/osascript`, which ships with the system; on Linux
  `zenity` on `PATH` and a display. Other platforms are not supported.

At session start the plugin checks for `bw` and the window backend, without running anything. It
reports anything missing both to you and to Claude. Without the window backend, tickets can still
be issued (issuing opens no window) but not redeemed; without `bw`, or on another platform, they
can be neither issued nor redeemed. The version of `bw` and its login state are reported on first
use.

### First login

The broker runs `bw` with your own login: `bw` keeps its data where it does in your terminal
(where `BITWARDENCLI_APPDATA_DIR` points, when you set it; on Linux under `XDG_CONFIG_HOME`, when
set). When `bw` is logged in already, skip
this step. Otherwise log in once, in a terminal of your own:

```sh
bw login
```

For a self-hosted server, set the server first:

```sh
bw config server <url>
bw login
```

Until then every use answers `not_logged_in`, and that answer prints the exact command, with the
path of the `bw` the broker found. Claude passes it on to you; it never runs it.

You type your email, master password and two-step code into `bw`; the plugin never sees the
master password or the code. After an unlock, the broker reads the account's email and server from
`bw status` to show them in the approval window.

### Settings

Set them with `/plugin configure bitwarden-bridge@null-topology` and restart Claude Code.

| Setting | Default | Meaning |
| --- | --- | --- |
| `idle_window_minutes` | `60` | Minutes (5-720) after the last `search`, `fields`, `issue_tickets` or redeem until the broker forgets its key. The next use unlocks again through Bitwarden Desktop. Tickets and masks are kept regardless. |
| `bw_path` | empty | Absolute path to `bw`; empty means the first `bw` on `PATH`. |
| `language` | `en` | Language of the approval window: `en` or `uk`. |

### Update

```sh
claude plugin marketplace update null-topology
claude plugin update bitwarden-bridge@null-topology
```

Then restart every running Claude Code session. A `/clear` alone in a session that was running
before the update may still run the old version's SessionStart hook, and its redeems fail with
`not_set_up`; `/reload-plugins` followed by `/clear` sets the session up as well.

## What it injects

- **MCP server `bw`** with the four tools above and instructions for Claude: find refs with
  `search` and `fields`; use a value only through `"$(bw-bridge redeem <ticket>)"` inside the
  command that needs it; never echo, print, encode or write it; values are masked in Bash output
  only, so keep a value inside Bash commands; do not hand ticket ids to other agents (a subagent
  issues its own); read the `[exit N]` line before treating a command as successful; pass a
  `not_logged_in` login command on to you; tell you when a warning says a value appeared unmasked.
- **A skill**, `using-secrets`: how to write redeem commands, read failures and release tickets,
  and which answers are yours to act on.
- **Four lines in the session's `CLAUDE_ENV_FILE`**, which Claude Code sources before every Bash
  command: `BW_BRIDGE_STATE_DIR` (where the plugin keeps its state), `CLAUDE_SECRET_BRIDGES_DIR`
  (the shared directory the exit trap checks), `<plugin>/bin` prepended to `PATH` (for
  `bw-bridge`), and the sourcing of `<plugin>/bin/exit-trap.sh`. No value is ever written there.
- **Hooks**, each a short `node` process. PreToolUse, PostToolUse and PostToolUseFailure run on
  every Bash call (PreToolUse also on the plugin's own tools), Stop and SubagentStop at every turn
  end; other tool calls run no hook.
  - SessionStart: prepares the session's state directory, records the directory the session
    started in and the shared directory, registers the bridge there, appends the lines above,
    removes state of sessions not seen for 7 days and 1 hour, and reports missing dependencies.
  - PreToolUse on `^Bash$`: adds the command to the session's list of running commands (command
    text, directory, agent; no values). The command itself is never rewritten. PreToolUse on
    `fields`, `issue_tickets` and `release`: puts the live session id, transcript path, agent id
    and type and working directory into the call.
  - PostToolUse on `^Bash$`: removes a finished command from the list and masks the output while a
    bridge holds a mask in the session.
  - PostToolUseFailure on `^Bash$`: removes a failed command from the list and, while the session
    holds a mask, warns when the failed output may hold an unmasked value.
  - Stop and SubagentStop: remove what the agent left on the list.
  - SessionEnd: tells the broker to forget the session's tickets and masks and removes its state.

No hook ever prints a value, and every hook exits 0. When a hook cannot act, it logs a code to
`log/hook.log`, never a value.

## Files and environment variables

| Path | What it holds |
| --- | --- |
| `<state>/sessions/<id>/` | per session: the list of running commands, `last-seen`, `session.json` |
| `<state>/log/hook.log`, `<state>/log/broker.log` | codes and counts, never a value |
| `<state>/run/broker-v1.sock` | the broker's socket (or the fallback under [The broker](#the-broker)) |
| `<shared>/sessions/<id>/bridges/bitwarden-bridge.json` | the registry entry: the broker's socket, protocol version and ticket prefix |
| `<shared>/sessions/<id>/masked/bitwarden-bridge` | the marker: ticket ids only |

`<state>` is the plugin's state directory: `CLAUDE_PLUGIN_DATA` when Claude Code sets it, else
`$XDG_STATE_HOME/bitwarden-bridge`, else `~/.local/state/bitwarden-bridge`. `<shared>` is
`$XDG_STATE_HOME/claude-secret-bridges`, else `~/.local/state/claude-secret-bridges`. None of these
files hold a value. The plugin keeps nothing in `bw`'s own directory.

| Variable | Set by | Meaning |
| --- | --- | --- |
| `BW_BRIDGE_STATE_DIR` | SessionStart, in `CLAUDE_ENV_FILE` | the state directory, for `bw-bridge` |
| `CLAUDE_SECRET_BRIDGES_DIR` | SessionStart, in `CLAUDE_ENV_FILE` | the shared directory, for the exit trap and `bw-bridge` |
| `BW_BRIDGE_IDLE_MINUTES`, `BW_BRIDGE_BW_PATH`, `BW_BRIDGE_LANGUAGE` | `.mcp.json`, from the settings | passed on by the MCP server to the broker |
| `CLAUDE_PLUGIN_OPTION_BW_PATH` | Claude Code, from `bw_path` | read by the SessionStart check |
| `BITWARDENCLI_APPDATA_DIR`, `XDG_CONFIG_HOME` | you, when you set them | passed on to each `bw` the broker runs when set, so `bw` finds its data as in your terminal (`XDG_CONFIG_HOME` matters on Linux only); a running broker keeps the values of the session that started it; `BW_SESSION` and every other `BW_*` and `BITWARDENCLI_*` variable is dropped |

## Auto mode

The auto mode classifier does not know about the approval window, and its default Credential
Exploration rule may block `search`, `fields`, `issue_tickets` or a redeem command. To allow them,
add the four MCP tools (`mcp__plugin_bitwarden-bridge_bw__search`, `…__fields`,
`…__issue_tickets`, `…__release`) to `permissions.allow`, and add to `autoMode.allow` an entry that
names this plugin's use as a Credential Exploration false positive, keeping `"$defaults"` first in
that list. Keep the entry to credentials the user asked for and to redeems visible on the command
line: a lookup on the agent's own initiative stays Credential Exploration. `claude auto-mode
critique` reviews such a rule. Claude Code also cannot match a command that contains
`"$(bw-bridge redeem …)"` against prefix allow rules, so such a command may need your permission
approval in default mode, besides the redeem window.

## Limits

- **A safety net.** The plugin guards against accidental exposure; it is not a barrier against the agent.
- **Masking covers Bash output only.** The output of every other tool (Read, Grep, MCP tools,
  Monitor and the rest) is not masked, and neither is a value written to a file or a log, nor the
  output of a background command, which Claude reads later through another tool.
- **Short values are not masked.** A secret shorter than 8 characters is delivered in plain text.
- **TOTP codes are plain.** `login/totp` delivers the current one-time code unmasked.
- **Unlocks displace each other.** `bw` keeps one unlocked session per account, so an unlock by
  the bridge ends a session you unlocked separately in a terminal, and an unlock in a terminal
  makes the bridge's next call ask for Touch ID again.

## Layout

```text
.claude-plugin/plugin.json   manifest and settings
.mcp.json                    the MCP server `bw`
hooks/hooks.json             hook registrations
skills/using-secrets/        agent skill: writing redeem commands, reading failures, release
bin/bw-bridge                shell shim running dist/cli.js
bin/exit-trap.sh             EXIT trap sourced by every Bash command, shared with 1password-bridge
dialog/macos-window.js       the macOS approval window (JXA)
dist/                        committed bundles: server.js, hook.js, cli.js, broker.js
src/mcp/                     MCP server and tools, broker client
src/broker/                  broker: tickets, attribution, masks, window, the bw runner, queue, session, lookup, search
src/hooks/                   hook handlers and the SessionStart dependency check
src/cli/                     bw-bridge
src/mask/                    needle generation and masking
src/store/title.ts           session titles from the transcript
src/board.ts                 the list of running commands
src/session-files.ts         last-seen and session.json
src/coexist/                 shared with 1password-bridge: registry, markers, masking with every bridge
src/*.ts                     protocol, bw:// refs, the field table, paths, lifetimes, window strings, version
scripts/build.mjs            esbuild bundling
test/                        node:test suites; test/PARITY.md maps the tests copied from 1password-bridge
```

## Development

Development needs Node.js 22.18 or later, because the tests run the TypeScript sources directly.
The tests never run a real `bw`: they use a fake one.

```sh
npm ci
npm run typecheck
npm test
npm run build        # rebuilds the bundles in dist/
npm run check:dist   # rebuilds dist/ and fails on unstaged differences in dist/
```

The bundles in `dist/` are committed. Rebuild them and commit them with every source change.

## License

MIT

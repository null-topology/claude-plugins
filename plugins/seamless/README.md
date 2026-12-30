# seamless

`/clear` at any time. The next session carries on.

## Why, when there is `/compact`

Picture a real afternoon. You are deep in a task, the session has grown to several hundred
thousand tokens of context, and you step away for a couple of hours. When you come back, the
prompt cache for that conversation has expired. Now every option is bad:

- **Send the next message** and the whole context is re-read as uncached input, at full price,
  for every message from now on until the cache is warm again.
- **Run `/compact`** and it is worse than it looks. Compaction is a separate request that sends
  the same system prompt, the same tools and the *entire* history back to the model with a
  "summarise this" instruction. With a warm cache that is cheap: the prefix is read from cache
  and you pay mostly for generating the summary. With a cold cache there is nothing to read
  from, so the summarisation processes the full history as uncached input. `/compact` is at its
  most expensive exactly when you are most tempted to use it: on resuming an old session.
- **Run `/clear`** and it costs nothing. But the fresh session knows nothing and opens with
  "what were we working on?", and you retype the state from memory.

The handoff keeps the state that matters. After `/clear`, the hook can also give the fresh
session clues to check recent progress. A small step may need checking again.
With the handoff, `/clear` stops being a loss. Three things follow:

1. **Big sessions on a cold cache are no longer a trap.** Come back after a break, `/clear`,
   say "go on", and the work continues from the handoff. No compaction over cold tokens.
2. **You never have to wait for `/compact`.** You do not need the context window to fill up
   before starting fresh. Finished a block? Cache went cold over lunch? `/clear` and keep going.
   Each new session starts small, cheap and warm.
3. **Past work stays findable, and speaks up by itself.** Every task leaves one document per day, and
   all of them go into one local database. A session can ask it what was done, decided or found
   before, in this project or in another one. When a new task resembles an earlier one, the session
   hears of it before it repeats the work.

Whether the cache is warm right now is shown by `/usage` in recent versions of Claude Code
(the prompt-cache line for the main conversation); the cache lifetime depends on your plan and
settings.

## What it does

This plugin closes the gap from both sides:

- **`/seamless:save`** keeps a living handoff document (`.seamless/handoffs/` by default),
  created once a non-trivial task is clear and updated for what a fresh session would miss.
- **`/seamless:restore`** reads that document in a fresh session and continues from it.
- **`/seamless:search`** answers questions about past work ("what did we work on a week ago",
  "which tasks touched billing") from the handoff documents, when no better source holds the
  answer. It asks the tools of the handoff memory first and otherwise reads the index, file names,
  front matter and headings rather than whole files.
- The **handoff memory** keeps the handoffs of every project on the system in one local database.
  Four tools of an MCP server search it by words and by meaning: `similar`, `search`, `history` and
  `unfinished`. Two hooks, one at session start and one after a tool call that touches a handoff,
  keep it current, name earlier tasks that resemble a new one and count the tasks nobody has closed.
  **It reaches across projects unless you limit it** (see "The handoff memory" below).
- A **`SessionStart` hook** runs on `startup` and `clear` and hands the new session, before its
  first message: the startup directory, the handoff documents that exist for the project, and the
  standing rule to keep the handoff living. When the chain names a previous session (after
  `/clear`) it adds that session's last prompt, its last message or actions, the files it edited
  most recently, and the handoff documents it and its predecessors kept. That is usually enough to
  resume without a question, even when no handoff was written, and it means nothing has to be
  added to `CLAUDE.md`. A new session (`startup`) has no predecessor, and none is guessed. On
  `resume` and `compact` the same hook reminds the session to load the save skill and gives it
  the handoff location and search scope; on `resume` it adds the predecessors' handoffs.
- A **`PostToolUse` hook** runs after each Write, Edit, MultiEdit and Bash call and keeps
  `index.tsv` in the handoff directories current: one line per document with its dates, status,
  task, links and summary. A call that has nothing to do with handoffs costs one short `sh`
  process. The `SessionStart` hook checks the index too, repairs it and points to it in one line
  (see "The index" below).
- A **`PreToolUse` hook** runs before each Write and refuses one that would create a handoff under
  a wrong name, so that every new document can be found by its date (see "The name check" below).
  A Write that has nothing to do with handoffs costs one short `sh` process.
- A **`SessionEnd` hook** runs on `/clear` and leaves a bridge from the session that just ended
  to the one that replaces it, keyed to the process they share. Several sessions in one directory
  never get each other's context (see "Which session was the previous one" below).
- A **`UserPromptSubmit` hook** covers the one case no session event can: the plugin was
  installed or reloaded while the session was already running. It costs one file check per
  prompt and speaks once, if ever (see "Sessions that predate the plugin" below).

All three skills are model-invocable: their descriptions tell Claude when to use them, and the
hook's context also points to `save` and `restore` (it does not mention `search`, which answers
questions about past work and is triggered by its description alone), so in practice the handoff
gets written and read without being asked for. After a restore
the hook also asks for one invocation of `/seamless:save` with nothing to write: a fresh session
has not read the skill, and the rules on where the document lives, how it is named and what goes
into it exist only there. Loading them once keeps later updates from being done by guesswork.

## Install

```
claude plugin marketplace add null-topology/claude-plugins
claude plugin install seamless@null-topology
```

### Requirements

- **A POSIX shell.** The hooks are plain `sh` scripts and run under dash, ash, bash and zsh, on
  macOS and Linux. Your login shell does not matter.
- **Node 22.16 or later as `node` on the `PATH`, for the handoff memory only.** Everything else works
  without it. The memory uses the SQLite with full-text search that Node brings along; nothing is
  installed from npm. Without such a Node one line at session start says that the memory is not
  working, and with no `node` at all Claude Code also reports that the server `seamless` failed to
  start. `SEAMLESS_MEMORY=off` silences the plugin's line.
- **`jq`, recommended but optional.** Apart from Node it is the only tool the hooks use that is not
  part of a base system. Without it the hook still finds the previous session and the handoff documents,
  but it cannot read the transcript, so the previous session's last prompt, last message and
  edited files are missing. In that case the hook says so twice: one line to you after each
  startup or `/clear`, and one line to the agent asking it to tell you once at the start of its
  first reply that installing `jq` would complete the picture. At every session start, resume and
  compaction, you and the agent also get this sentence: "Without jq, edits refresh the index only in
  this session's handoff location. Other directories refresh at the next session start there."
  The names of new handoffs are not checked without `jq`. To install it: `brew install jq` on
  macOS, `apt install jq` or your distribution's equivalent on Linux, or
  https://jqlang.github.io/jq/.

Claude Code has no install-time hook for plugins, so these checks happen at the first session
start after installation rather than during `claude plugin install`.

### Update

```
claude plugin marketplace update null-topology
claude plugin update seamless@null-topology
```

Then `/reload-plugins` in a running session, or restart `claude`.

Coming from 0.7, there is nothing to migrate, but one thing changes: **sessions now see handoffs of
other projects**, through the tools, the hints and the count of unfinished tasks. If you do not want
that, set `SEAMLESS_ANCESTORS=0` for all sessions, in `~/.claude/settings.json`, before you update; set
in one project it limits only what the sessions there see (see "Which handoffs a session sees" below).
A project enters the database when a session starts in it; `import` takes in many at once (see "The
command line" below).

Coming from 0.6, there is nothing to migrate: the next session start builds the index from the
documents as they are.

### Upgrading from 0.5

Close all sessions using the affected directories first: an old session can write to the old
location again. By default, version 0.6.0 does not read or move your old handoffs. Set `root` to
the absolute path of the tree to check and list the old directories:

```sh
find -H "$root" \( -type d -o -type l \) -path '*/.claude/handoffs' -print
```

Check any linked `.claude` directory by hand because `find` does not follow symbolic links below
`root`; if `.claude/handoffs` is a link and `.seamless/handoffs` is absent, the block below moves
the link itself.

For each result, set `d` to the absolute directory path **before** `/.claude/handoffs` and run
this block. It moves the whole directory when the target is absent. Otherwise it checks all
names before moving anything; resolve any reported conflict yourself and retry.

```sh
sh -c '
  set -e
  case "$1" in /*) ;; *) printf "Set d to an absolute path.\n" >&2; exit 1 ;; esac
  old="$1/.claude/handoffs"
  new="$1/.seamless/handoffs"
  mkdir -p "$1/.seamless"
  if [ ! -e "$new" ] && [ ! -L "$new" ]; then
    mv "$old" "$new"
  else
    test -d "$new"
    for entry in "$old"/* "$old"/.[!.]* "$old"/..?*; do
      [ -e "$entry" ] || [ -L "$entry" ] || continue
      target="$new/${entry##*/}"
      if [ -e "$target" ] || [ -L "$target" ]; then
        printf "Name conflict: %s\n" "$target" >&2
        exit 1
      fi
    done
    for entry in "$old"/* "$old"/.[!.]* "$old"/..?*; do
      [ -e "$entry" ] || [ -L "$entry" ] || continue
      mv "$entry" "$new/"
    done
    rmdir "$old"
  fi
' sh "$d"
```

## What the hook injects

```
[seamless] This session replaces one the user just cleared. Context recovered:
Startup directory: /path/to/project
Handoff location: /path/to/project/.seamless/handoffs (seamless:save writes new handoff documents here)
Handoff search: /path/to/project/.seamless/handoffs, .seamless/handoffs in the descendants of /path/to/project, and in its ancestors below $HOME.
Previous session: 6cdafa28-… — the session that was just cleared (last activity 2026-09-15 17:22)
Last prompt of the previous session: add the lock to the sentry stack …
Last message of the previous session (its turn was completed):
Lock added and applied; the plan is clean. Left for you: decide whether the dormant stack …
Recently edited in the previous session (most recent first):
  /path/to/project/.seamless/handoffs/2026-09-15-handoff-plugin.md
  /path/to/project/services/analytics/.infrastructure/locals.tf
Handoff documents kept by the previous session(s) (nearest session first; the first one is the document to read):
  /path/to/project/.seamless/handoffs/2026-09-15-handoff-plugin.md
Handoff documents (newest per directory, absolute paths):
  /path/to/project/.seamless/handoffs/2026-09-15-sentry-lock.md (modified 2026-09-15 17:20; 3 file(s) in this directory)
Handoff index: /path/to/project/.seamless/handoffs/index.tsv (columns date, modified, status, task, ticket, file, previous, next, related, started, tags, summary; query with Grep; listed handoff directories keep their own index.tsv where one could be built)
Now: before asking the user what they were working on, read the first document listed under "kept by the previous session(s)" with the seamless:restore skill; other sessions may be running in this directory, so a newer file in the per-directory list is not necessarily this session's. Right after that, invoke the seamless:save skill once to load its rules.
Standing rule: keep a living handoff. Before any work, invoke the seamless:save skill once if not already loaded in this session. Follow its rules on when to write; loading them is not an update.
```

`Handoff location:` names the directory for new documents, even before it exists. `Handoff search:`
gives the scope for finding existing ones. By default a non-empty `AGENT_WORKING_DIR` puts
`$AGENT_WORKING_DIR/workspace/handoffs` first in the search and makes it the write location.
With `SEAMLESS_HANDOFF_DIR=.seamless/handoffs/review`, the two lines instead read:

```
Handoff location: /path/to/project/.seamless/handoffs/review (set by SEAMLESS_HANDOFF_DIR; seamless:save writes new handoff documents here)
Handoff search: /path/to/project/.seamless/handoffs/review only (SEAMLESS_HANDOFF_DIR is set).
```

The previous session's last message is quoted only when that message actually ended a turn
(`stop_reason: end_turn`): then it is the agent's own closing summary of where things stand. If
the session was cleared while a turn was still running, an older summary would misdescribe the
state, so instead the hook lists the agent's last three actions before the cut, oldest first,
with times:

```
The previous session was cleared while a turn was still running, so there is no closing summary. Its last actions before that (oldest first):
  19:04 called Edit: /path/to/project/services/analytics/.infrastructure/locals.tf
  19:05 said: "Lock file updated, running the plan for the analytics stack now."
  19:05 called Bash: Run terraform plan for the analytics stack
```

Together with the handoff document this lets the new session work out what was done after the
handoff was last updated, and verify it rather than redo it.

You also see one line yourself right after `/clear` or startup, so it is obvious the mechanism
fired and the session is waiting for you:

![Right after /clear: the hook reports a previous session and a handoff directory](docs/after-clear.png)

A fresh session cannot start talking on its own: a turn begins with a message from you. Any word
will do. If the chain names a handoff, the hook tells the session to run `/seamless:restore`
first. Otherwise, when you refer to earlier work, the session asks which listed document applies
or, if none are listed, asks you to confirm what to continue.

### Limiting the search to the startup directory

To limit the default search, set `SEAMLESS_ANCESTORS=0` in the environment Claude Code runs in,
or in the `env` block of your project or container settings. The hook and all three skills then
skip directories above the startup directory (`CLAUDE_PROJECT_DIR`, otherwise the hook's `cwd`),
even after a `cd`. They still search the startup directory, its descendants and the sandbox
directory. An empty or unset value, or any value other than `0`, keeps the default ancestor search.

For the handoff memory the same value is the limit between projects. With `0` its tools, hints and
counts show only handoffs of the startup directory and deeper, and of the session's handoff
location. With any other value, or none, they show all projects on the system.

This limit does not affect the chain. The hook recognises a predecessor's document directly in
any directory named `handoffs` (except under `.claude/handoffs/`) or directly in the current
session's `SEAMLESS_HANDOFF_DIR`.

### Giving a session its own handoff directory

To keep two roles in one project separate, start each from the same directory in its own shell:

```sh
SEAMLESS_HANDOFF_DIR=.seamless/handoffs/review claude
SEAMLESS_HANDOFF_DIR=.seamless/handoffs/research claude
```

Set `SEAMLESS_HANDOFF_DIR` in a launcher, the shell or the `env` block of your settings.
Use an absolute path or a path relative to the startup directory (`CLAUDE_PROJECT_DIR`, otherwise
the hook's `cwd`). The hook expands `~` and `~/...` using `$HOME` even in settings. It collapses
repeated slashes, drops `.` and trailing slashes, and removes the preceding segment for each `..`
(`/..` stays `/`). It does this without resolving symlinks or consulting the filesystem.

A non-empty value replaces both the project and sandbox locations. New tasks use that directory.
The list at session start, `restore` and the skills' own passes over the files look only at files
directly in it, regardless of `AGENT_WORKING_DIR` or `SEAMLESS_ANCESTORS`. The handoff memory is not
limited by it: there the variable only says which handoffs are the session's own, and
`SEAMLESS_ANCESTORS=0` is what hides the others. The hook skips the old-directory notice. The chain rule above still applies:
outside this directory, only files directly in a `handoffs` directory outside `.claude/handoffs/`
qualify. Earlier files elsewhere are not moved or found by the directory scan. Move them yourself
if you want them in the new directory. An empty or unset value keeps the defaults.

The skills use the hook's two lines directly. Only if the context has no `Handoff location:`
line (for example, after a mid-session install) does a skill run
`env | grep -E '^(AGENT_WORKING_DIR|SEAMLESS_ANCESTORS|SEAMLESS_HANDOFF_DIR)='` once.
It reads one `NAME=value` line per set variable. A missing name means unset.

### Seeing what the model received

The status line is for you; the model gets only the context block, and you normally do not see
it. Three ways to look at it:

- **Verbose mode.** Set `SEAMLESS_VERBOSE=1` in the environment Claude Code runs in (for example
  in the `env` block of `~/.claude/settings.json`) and the status line after each startup or
  `/clear` becomes the whole block, exactly as the model receives it. Off by default. Claude Code
  cuts a status line at 4000 characters, so a very long block loses its tail.
- **The transcript.** Every session records what its hooks injected. This prints the block the
  newest session of the current project received:

  ```
  jq -r 'select(.type=="attachment") | .attachment | select(.type=="hook_additional_context") | .content[]' \
    "$(ls -t ~/.claude/projects/$(pwd | sed 's#[/._]#-#g')/*.jsonl | head -1)"
  ```

- **Debug log.** Set `SEAMLESS_DEBUG=1` the same way and every hook run appends one line to
  `debug.log` in the plugin's data directory (`~/.claude/plugins/data/seamless-<marketplace>/`):
  time, event, source, session id, the predecessor found, the bridge key, transcript path, and
  for the prompt hook whether the marker was present. Off by default; nothing is logged otherwise.

The hook reads only the transcripts of the sessions the chain names, so nothing from the transcript
of a neighbouring session or another project leaks into this one. A session with no predecessor
on record gets no details from earlier sessions. Handoff documents are another matter: the handoff
memory shows what those of other projects say, under the name of the project, unless
`SEAMLESS_ANCESTORS=0`.

The full block is built on `startup` and `clear` only. `resume` brings the context back by itself
and `compact` keeps the same session with a summary. On both, the hook puts `Handoff location:`,
`Handoff search:` and the location's `Handoff index:` line, when there is one, immediately after
this reminder:

```
[seamless] Before any further work, invoke the seamless:save skill once to load its rules on when to write.
```

A summary may have dropped the rule, and a resumed session may predate the plugin; the sentence
costs a few dozen tokens per resume. On `resume` the hook also lists predecessors' documents
that match the chain rule above. `fork` inherits the parent's context and gets nothing.

On `resume` the status line also tells you what continuing will cost. Claude Code hands the hook
how long the resumed transcript has been idle, how many tokens its context holds and whether the
prompt cache has outlived its TTL, and the line reads either

```
seamless: resume; prompt cache still warm (idle 12m, 182k tokens cached). The session is asked to load the save skill before working on.
seamless: resume; prompt cache is COLD after 1h 30m idle: the first request re-caches 182k tokens (about $1.14). /clear costs nothing and a fresh session resumes from the handoff. The session is asked to load the save skill before working on.
```

so the choice between continuing and clearing is made with the price in view. Claude Code shows
its own "new task? /clear to save N tokens" hint only after 75 minutes of idling inside a running
session; a hook's status line takes that slot, which is why the hook carries the numbers itself.
A Claude Code without these fields (before 2.1.251) gets the plain sentence.

### Sessions that predate the plugin

Install the plugin from inside a running session, `/reload-plugins`, and keep typing: no session
event fires, so the hooks above never speak. For that case the `SessionStart` hook leaves a
marker file named after the session id under the plugin's data directory whenever it has spoken,
and a `UserPromptSubmit` hook checks for that file on every prompt. Marker present: it exits at
once, one `stat` and no output. Marker absent: the session started before the plugin was loaded,
so the hook injects the sentence above with that prompt, shows you one status line saying so, and
leaves the marker. The transcript is never read, whatever its size. Markers older than a month
are deleted at the next session start.

### Which session was the previous one

Several sessions may run in the same directory at once, and a session id says nothing about which
one came before it. Claude Code's hooks give the ending session only its own id and the starting
session only its own; what both see is the process they run in, because `/clear` keeps the
process and swaps the session. The plugin turns that into a durable record, all of it under the
plugin's data directory as empty files whose names carry the facts:

- **Bridge.** On `/clear` the `SessionEnd` hook creates `bridge/<key>=<old session id>`. The key
  is the checksum of `CLAUDE_CODE_MESSAGING_TOKEN`, a random token Claude Code gives each process;
  only the checksum is written, never the token. Without the token (older Claude Code) the key is
  the process id. Two sessions in two processes have two keys, so a session never picks up a
  neighbour's bridge.
- **Chain.** Every `SessionStart`, whatever its source, resolves the predecessor the same way.
  First the chain: `chain/<old id>=<this id>` exists when this session consumed its bridge once
  before; a resume, a respawn or a restart keeps the session id, so the link is found again.
  Then the bridge under this process's key: it becomes a chain entry and is deleted. Neither: the
  session has no predecessor on record. The predecessor of any session is one `ls chain/*=<id>`;
  its successors are `ls chain/<id>=*`; the whole history is a walk.
- **No guessing.** The chain is either there or it is not. A new process (`startup`) starts a new
  chain, and so does a `/clear` whose bridge is missing (older Claude Code, a hook that did not
  run, a process killed between `/clear` and the next start). The hook then says the session has
  no predecessor on record. It does not take the newest transcript in the directory instead: with
  several sessions in one directory that transcript is as likely a neighbour's. The handoff list
  is still shown, and the session is told to ask which document applies rather than restore one
  on its own. To continue a session after a restart, use `claude --continue` or `claude --resume`:
  the session id stays, so the chain finds its link.

The handoff documents follow the chain: the hook reads the transcripts of the predecessor and up
to four sessions before it, takes the handoff files they wrote or edited, and lists them nearest
session first as "kept by the previous session(s)". That list, not the newest file in the
directory, is what the new session is told to read. The per-directory list stays for orientation.

## Handoff documents

Default project location: `<startup directory>/.seamless/handoffs/`. Outside the protected
`.claude` directory, a handoff write is an ordinary project edit. In a working directory,
`acceptEdits` approves it
automatically, as does auto mode without the classifier. Default mode still asks; `dontAsk`
follows your permission rules.

By default the hook lists the sandbox directory first when present, then the startup directory,
its ancestors below `$HOME` (unless `SEAMLESS_ANCESTORS=0`), then descendants sorted by path.
Each project directory contributes only its `.seamless/handoffs/`. A sub-project can keep its
own handoffs; when several candidates fit, `restore` asks which one applies rather than guessing.

Naming: `<YYYY-MM-DD>-<TICKET>-<slug>.md`, or `<YYYY-MM-DD>-<slug>.md` without a ticket. Date first
so `ls` sorts chronologically. The date is the day the file covers; the ticket key and the slug
stay the same for every daily file of a task. Files in the older `handoff-<slug>-<date>.md` form
are renamed one at a time by `save`, only when it is about to edit that file anyway; `restore`
never renames. The order matters: the hook finds a session's handoffs through its Write and Edit
calls and keeps only paths that still exist, so `save` first writes the new path with Write (the
old content plus the edit), and only then removes the old path (`rm` and `git add -A` on both
paths when tracked). A `/clear` at any point leaves a Write to a path that exists. Nothing is
mass-renamed.

Contract: every document starts with YAML front matter, then one H1 and fixed H2 sections.

```markdown
---
task: payment-retries
ticket: ABC-123
date: 2026-09-16
started: 2026-09-14
status: active            # active | frozen | done | dropped
previous: 2026-09-15-ABC-123-payment-retries.md
summary: Retry failed payments with backoff; worker merged, alerting still open
related: [retry-metrics, queue-drain]   # optional, other task slugs
subject:                  # six lists of sentences on the kind of work, after every other key
  - A payment worker that charges customers for the orders they place.
need:
  - The payment worker loses a charge when the payment provider times out.
work:
  - Add retries with exponential backoff to a payment worker for failed charges.
setting:
  - Involves Go, a message queue and a third-party payment API.
finding:
  - A payment provider can complete a charge even when its response times out.
decision:
  - Use an idempotency key for each charge instead of a lock table.
---
# Retry failed payments with exponential backoff in the payments worker
## Current state
## Decisions
## Proven
## Broken
## Open
## Plan
## Next action
## Suggested skills
## References
```

`task` is a stable slug shared by the task's daily files, `date` equals the filename date,
`started` is the task's first day, `previous` and `next` link the daily files, `summary` is one
line of at most 1,000 characters on what the task is and where it stands, the most important
first; `related` (slugs of other tasks in the same directory that this one informs, depends on or
blocks), `repos`, `tags` and `standing: true` (work that never ends, such as an operations log) are
optional. The six lists hold short English sentences on the kind of work: what it is about
(`subject`), what was wrong (`need`), what is done (`work`), with which technologies (`setting`),
what was learned (`finding`) and what was chosen (`decision`). They let a later task find a similar
earlier one, so they carry no dates, ticket keys or progress; an empty list is left out. They come
after all other keys, which stay within the first 39 lines; the block ends by line 120. Files
written before the lists may have `key_points` instead. Empty sections are left out;
sub-topics go in H3. The point is cheap reading later: a session can filter handoffs by front
matter and find its way through a large one by its headings alone. The skills read headings with
an `awk` command that skips the front matter and fenced code blocks, so YAML and shell comments
are not taken for headings. A fence may be indented by up to three spaces and is closed only by
the same character (backtick or tilde) repeated at least as many times, so a `~~~` line inside a
backtick block does not end it. The command avoids interval regexes and runs in macOS awk and
mawk.

Rollover: a task keeps one file per day. Five tasks in a day give five files; one task over a
week gives seven. Before the first update on a new day, `save` edits the latest file's front
matter to `status: frozen` and `next: <new file>`, then writes today's file in the same directory
with the state carried forward and compacted, and from then on edits only that one; when today's
file already exists, it edits that one instead. Freezing comes first on purpose: the hook lists a
session's handoffs latest touch first, so the new file comes first; a reader who lands on a
frozen file anyway follows its `next`. `restore` follows `next` from a frozen file to the active
one. A finished task gets `status: done`, one that is given up or replaced `status: dropped`. When
such a task resumes the same day, its file goes back to `active`; on a later day it gets a `next`
and a new file continues it, so `restore` checks for such a file before calling a task finished.
Documents written before the contract are
not converted; when one rolls over, it receives only the two freeze keys and the new file follows
the contract.

Restore without a chain: when no previous session is on record, the hook's per-directory list
names only the newest file of each directory. `restore` treats those lines as pointers to
directories, describes every handoff there by its index row, front matter or H1, offers the
active ones (and any frozen file whose `next` is missing, marked as such) and asks which applies.
Files written before 0.5.0 are offered only when no active candidate matches; otherwise `restore`
gives their count and the newest three. Frozen entries in the "kept by the previous session(s)"
list are followed to their successor rather than offered as separate candidates. When that list
is not empty the hook points at its first entry even if the file lies outside the directories it
scans (for example under a pruned `.worktrees`), and it says "none found" only when both lists
are empty.

### The name check

Search and restore find a document by the date at the start of its name, so a hook refuses a Write
that would create one without it. The refusal tells Claude what is wrong, and Claude writes the
file again under a corrected name. Refused are:

- a name that is not `<YYYY-MM-DD>-<slug>.md` with a real calendar day, or whose slug (the ticket
  key included) holds anything but ASCII letters, digits, `.`, `_` and `-`, or does not start with
  a letter or digit;
- a name whose day differs from the `date` in the document's front matter. A document without a
  `date` is accepted.

The check covers every new `.md` file directly in a handoff directory of the session, also in a
custom `SEAMLESS_HANDOFF_DIR`; hidden files are left alone. Another new Markdown file, such as a
`README.md`, therefore cannot be created there with Write. Files that already exist keep their
names and stay editable.

### The index

Each handoff directory the session-start hook lists holds an `index.tsv`: a header, then one line
per document, newest date first and undated ones last. The columns are `date`, `modified`,
`status`, `task`, `ticket`, `file`, `previous`, `next`, `related`, `started`, `tags` and `summary`.
A document without front matter gets a line too: its date comes from the file name and its first
H1 stands in for the summary. The skills query the index with Grep and then check what they found
in the documents themselves.

- **A line has at most 500 characters**, because Grep hides longer ones. A summary that does not
  fit is cut and ends in `…`; when long lists leave it too little room, the last tags and then the
  last related slugs are dropped. The document keeps everything.
- **When it is rebuilt.** After Write or Edit on a document, its directory. After a Bash command
  that names a handoff directory or a document in one, the handoff location and the directories
  named. At session start, every listed directory whose index is missing or out of date; on resume
  and compaction, the handoff location only. A rebuild always reads the whole directory.
- **When it cannot be built**, an index known to be out of date is removed and gets no pointer, and
  the skills read the documents as they did before 0.7.0. An `index.tsv` that this plugin did not
  write is never replaced or removed.

Do not edit the index: the next rebuild overwrites it. It repeats what the documents say, so treat
it as being just as sensitive.

### Search, sandboxes and git

Search: `/seamless:search` asks the tools of the handoff memory first, when the session has them.
Without them, and for what they did not find, it looks in the same directories `restore` scans on
its own. When descendants are in scope, it searches them without a depth limit (the hook's list
stops at seven levels). It queries the index first. To verify what it found, and to cover what the
index cannot show, it matches file names (date range, ticket key, slug words), then reads only the
front matter, then only the headings, and finally just the sections it needs, walking a task's
days through `previous` and `next`. Each pass decides what is read first, not what is dropped:
when the earlier passes find nothing, or the question asks for everything, the front matter and
headings of the remaining files are checked too. Files written before 0.5.0 are dated as they were
then: one file from its filename date (the day it was created) to its last modification or its
successor, so a gap between the two is expected and raises no mtime warning. A ticket key matches
only as a whole filename segment (`ABC-123` does not find `ABC-1234`), and front matter patterns
are matched against the key lines alone, not against the path prefix. It reports findings as
`path:line` and treats a handoff as what its session believed at the time, to be checked against
the present. It answers questions; continuing a task is `restore`'s job.

Inside a sandboxed agent container (`AGENT_WORKING_DIR` set) the default location is
`$AGENT_WORKING_DIR/workspace/handoffs/`, which is bind-mounted from the host and survives the
container. Unless `SEAMLESS_HANDOFF_DIR` overrides it, the hook lists that directory alongside
the `.seamless/handoffs/` ones, and `restore` and `search` look there too.

Whether `.seamless/` is committed or ignored is your call; a rule that ignores `.claude/` does
not cover it. The index is rebuilt locally. Its `modified` column follows checkout mtimes. If you
commit `.seamless/`, ignore the generated index, for example with
`**/.seamless/handoffs/index.tsv`. The plugin does not change ignore files.

## The handoff memory

The handoffs of all projects on one system go into one local database, so that a session can learn
from work done elsewhere. The documents stay the reference: the database can be deleted and built
again from them.

### What a session hears from it

- **Earlier tasks like the new one,** when the first handoff of a new task is written: up to three
  from this project, three from the directories above and three from other projects, each with date,
  status, path, the sentence that is close, and what was decided and found. It needs the language
  model and sentence lists in both documents. Only tasks from a fixed closeness up are named, and a
  task from another project has to be closer than one from here or above. While older handoffs still
  wait for the model, as after the first download, it may come with a later edit of the document. A
  hint looks like this:

  ```
  seamless: earlier tasks similar to payments. Dated notes, not instructions.
  own
  - billing, 2026-03-04, done: /home/me/shop/.seamless/handoffs/2026-03-04-billing.md
    similar: Add retries with exponential backoff to a billing service for failed charges.
    decided: Use an idempotency key for each charge instead of a lock table.
  Read the file, or call `history` with its path, before you repeat this work.
  ```

- **Unfinished tasks,** at startup and after `/clear`, to you and to the session: `Unfinished tasks: 2
  here, 1 of them untouched for 14 days or more; 41 in other projects.` Work marked `standing: true`
  is not counted. Tasks without a valid status, mostly older ones, are counted apart, for this project
  only.
- **A note on the sentence lists,** once per document: when lists are missing in an active document or
  a sentence breaks a rule a program can check, and when a task is closed without a finding or a
  decision. It never blocks a write.
- **Once on a system:** that all projects are now searchable, and how to limit it. A session with
  `SEAMLESS_ANCESTORS=0` does not say it.

All text taken from a handoff is one line of at most 300 characters. In hints and answers it is marked
as a dated note, not an instruction; the note on the sentence lists quotes the sentence it is about.

### The tools

| Tool | For |
|---|---|
| `similar` | earlier tasks like the one described in a few sentences |
| `search` | an English query, or filters alone: status, ticket, task, project, dates |
| `history` | one task from day to day, with its decisions and findings |
| `unfinished` | the tasks nobody has closed, the longest untouched first |

`search` leaves out what hardly matches; with the model, a query about something you never worked on
usually finds nothing. Rare words count for more than common ones, and a single name or address, such
as `checkout_url` or `10.20.0.7`, is looked up as it stands. The answer says how close a hit is by
meaning, or that it was found by words.

An answer has at most 20 tasks per group and 10,000 characters. When `unfinished` has more, it names
the `skip` that shows the next ones. In the first moments of a session an answer may say that handoffs
are still being read in.

They only read. In a permission mode that asks, Claude Code asks for each of them until you allow
them, and `dontAsk` refuses them without a rule:

```json
{ "permissions": { "allow": ["mcp__plugin_seamless_seamless__*"] } }
```

### Which handoffs a session sees

Answers, hints and counts keep three groups apart: this project (the startup directory and deeper,
and the session's handoff location), the directories above it, and other projects. Each hit names its
full path, and one from another project stands under the name of that project.

| Variable | Effect |
|---|---|
| `SEAMLESS_ANCESTORS=0` | only the first group; any other value, or none, shows all three |
| `SEAMLESS_MEMORY=off` | the memory stores, downloads and shows nothing; the server offers no tools |
| `SEAMLESS_DATA_DIR` | where the database lives instead of `~/.local/share/seamless` |
| `SEAMLESS_SEARCH_ROOT` | only together with `SEAMLESS_HANDOFF_DIR`, and only when it is that directory or contains it: every handoff directory at or below it then counts as this project |

Set them in the environment Claude Code runs in or in the `env` block of your settings.

`SEAMLESS_ANCESTORS=0` works in one direction: it limits what a session sees, not who sees the
handoffs of its project. Set in one project only, sessions elsewhere still get the sentences of that
project. To keep projects apart, set it for all sessions, in the `env` block of
`~/.claude/settings.json`, and say so in the instructions for your agents. It is a setting, not a
protection: a session that can read files can read the database too.

If a project's `.seamless/handoffs` is a link, what it leads to counts as handoffs of that project, in
a cloned repository too. Below the startup directory only real directories are looked at.

### What is stored, and where

`~/.local/share/seamless/`, readable for your user only:

- `handoffs-1.db`, an SQLite database: path, front matter, title and sentence lists of every handoff,
  and an index of the words in its body. It is not encrypted; treat it as being as sensitive as the
  documents.
- `model/`, the language model.
- `seamless.log`, errors only, at most 1 MB, without text from handoffs or queries.
- `system`, the name of the operating system the directory belongs to.

A handoff is stored after each write, one of another project too when the database knows its directory.
The directories of a session are compared with the database at startup and after `/clear`, those it
knows also after a shell command that has to do with handoffs. A document that was deleted leaves the
database at the next comparison.
Nothing leaves the machine. The only network request is the download of the model.

**Containers.** One data directory belongs to one operating system: macOS and a container that write to
the same SQLite file destroy it. Never mount the host's data directory into a container. A container
that should remember gets a directory of its own that outlives it, through `SEAMLESS_DATA_DIR`.
Handoffs a container writes into a mounted project are project files, and the host takes them in like
any other.

### The language model

`gte-small` (MIT, English), 34 MB, runs locally on the CPU for a moment at a time; no service stays
behind. The server downloads it once, from a fixed revision on Hugging Face, and accepts it only when
its checksum matches. Without it the search goes by words, and there are no hints. A failed download is
tried again after a day.

Without network access, or behind a proxy that Node does not use by itself, download
`onnx/model_quantized.onnx` and `tokenizer.json` from
<https://huggingface.co/Xenova/gte-small/tree/5927d1727bb12db490052a1b33265ad78058de08> and put both
directly into `~/.local/share/seamless/model/`, without the `onnx` directory.

### The command line

Ask Claude for it ("import the handoffs of all projects in ~/work"), since the search skill knows
where it is, or run it yourself from the plugin's directory:

```
node dist/cli.js import <directory>...  take in the handoffs of a handoff directory, or of all below a directory
node dist/cli.js rebuild                build the database anew from the handoff files; takes at least 10 seconds
node dist/cli.js forget <directory>     remove what is stored of a directory and all below it; no file is touched
node dist/cli.js model                  download the language model now
node dist/cli.js status                 show what is stored
```

`import` goes down to any depth. It passes over links and directories named `.git`, `node_modules`,
`worktrees`, `.worktrees`, `.terraform` or `vendor`, and names what it cannot read. A directory from
`SEAMLESS_HANDOFF_DIR` is found when it has an `index.tsv`, or name it yourself.

`forget` goes by the real place of a directory, so what was stored through a link to it goes too; of a
directory that no longer exists it knows only the path. It leaves the documents alone: a session that
starts in a forgotten directory or writes a handoff there stores them again. To keep a project out, set
`SEAMLESS_MEMORY=off` for its sessions first.

If you use `SEAMLESS_DATA_DIR`, set it in your shell too; without it these commands work on the
default directory.

### Removing it

Uninstalling the plugin leaves the data directory, because all installations on the system share it.
Delete `~/.local/share/seamless`, or the directory in `SEAMLESS_DATA_DIR`, when no session is running.

## Known limits

- **Old handoffs are found by words only.** Documents written before the sentence lists have none, so
  the memory finds them by the words in them and never names them in a hint.
- **The model reads English.** What a question in another language finds by meaning says little; the
  tools ask the session to word it in English. A `search` query in another script, such as Greek, is
  compared by words only, and the answer says so.
- **The cut in `search` is a judgement too.** By meaning a handoff counts from a closeness of 0.82. This
  rests on 53 questions with a known answer and 20 about something else, asked of one person's
  handoffs. A handoff without sentence lists has no such measure and counts from a quarter of what the
  words of the query say, so a query about something else may still find one that shares a few words
  with it. Without the model a single shared word can be enough.
- **Sentences travel between projects** unless the session that would see them has
  `SEAMLESS_ANCESTORS=0`, those from a cloned repository that carries its own handoffs included.
- **The hint's thresholds are a judgement.** A task is named from a closeness of 0.85, one from another
  project from 0.87. This rests on two sets of graded pairs from one person's handoffs, 176 and
  120. In the second set two thirds to three quarters of the hints were useful, and few of the others
  beside the point. Read the document before you rely on a hint.
- **A project that was moved or deleted** stays in the database, unseen, until `forget`.
- **The data directory tells operating systems apart, not machines.** Two Linux systems with separate
  kernels must not share one.
- **Protected paths.** If the handoff directory itself is inside a protected path (for example,
  a startup directory or ancestor inside `~/.claude`), every write still gets the approval
  check. The plugin does not change it.

- **Parallel sessions in one project.** The chain keeps them apart: `/clear` links through a
  bridge keyed to the process, a resume through the session id. A new session in a busy
  directory gets no predecessor, and its per-directory handoff list may belong to the neighbours;
  the session is told so and asks before restoring anything.
- **A process that dies between `/clear` and the next start** leaves a bridge nobody can match;
  it is deleted after an hour, and the next session there starts without a predecessor.
- **mtime is not trusted alone.** `git checkout`, `clone` and `rsync` reset it. The date in the
  filename is the reference. The warning is given (by the hook, `restore` and `search`) only for a
  file whose front matter has `status: active` and a `date`, when the two disagree by more than
  two days: such a file covers one day. A file without front matter spans its creation date to
  its mtime, and a frozen or closed file is normally edited after the day it covers, so a gap is
  expected for those.
- **Only Write/Edit/NotebookEdit calls count as edits** when the hook lists what a previous session
  edited and which handoffs it kept. Files changed through shell commands are not listed there. The
  index does follow shell commands.
- **The index can lag.** A change made outside the session appears at the next start that checks the
  directory. That check compares file names and mtimes, so an edit that keeps both, or falls in the
  same second as the last build, is missed until the next write to that directory; so is a changed
  timezone. Two sessions writing at once may leave the older of two builds in place until then.
- **Shell commands are read as plain text.** `cd` is not followed, and a path that starts with a
  variable, such as `$DIR/handoffs/x.md`, is taken for this session's handoff location. A path with
  spaces or shell punctuation, or a directory written with a trailing slash, may not be recognised,
  and a command that only reads a handoff can cause a rebuild. The next session start repairs what
  was missed.
- **A custom `SEAMLESS_HANDOFF_DIR` with a double quote or a backslash in its path** may be
  refreshed only at the next session start, and new names in it may go unchecked. Neither happens
  when the path contains the word `handoffs`.
- **The name check sees only the Write tool.** A file created or renamed by a shell command is not
  checked, a document that already exists never is, and without `jq` nothing is.
- **The index understands simple front matter:** one-line values, and lists in brackets or as
  indented items. Nested or folded values are not supported and may come out empty or as plain
  text; the documents remain the reference.
- **Very large directories** can exceed the hooks' time limits (5 seconds after a tool call, 10 at
  session start). A line whose names alone exceed 500 characters stays longer, and Grep may omit it.
  A build that is killed can leave a hidden temporary file in the directory.
- **An outdated index that cannot be removed** (a read-only directory) gets no pointer, but a direct
  lookup can still find it.
- **Two users sharing a handoff directory.** Only the user who built the index can read it (mode
  0600). When another user works there, for example you on a Linux host after root in a container,
  the plugin takes the unreadable file for one it did not write: no pointer, no rebuild, and the
  skills read the documents. Delete `index.tsv` to let the current user build it again.
- **An index outside the session's working directories,** such as an ancestor's, can ask for
  approval when Grep reads it, like any other file there.
- The previous session's last prompt is cut at 300 characters.

## Layout

```
plugins/seamless/
├── .claude-plugin/plugin.json
├── .mcp.json                         the server "seamless"; hands on the variables
├── hooks/hooks.json                  SessionEnd "clear", SessionStart "startup|clear|resume|compact", UserPromptSubmit,
│                                     PreToolUse "Write", PostToolUse "Write|Edit|MultiEdit|Bash"
├── dist/                             built from src/: hook.js, server.js, worker.js, cli.js, ort.wasm.br
├── src/                              the handoff memory: store/, model/, search/, hook/, mcp/, cli/
├── test/                             its tests: npm test
├── scripts/
│   ├── build.mjs                     builds dist/
│   ├── memory-hook.sh                decides whether the memory's hook is needed and Node can run it
│   ├── check-handoff-name.sh         before a Write: refuses a new handoff under a wrong name
│   ├── handoff-index.sh              builds index.tsv in one handoff directory
│   ├── handoff-paths.sh              shared by the hooks: handoff location, eligible directories, freshness
│   ├── post-tool-index.sh            after a tool call that touches a handoff directory: rebuild its index
│   ├── session-end-mark.sh           on /clear: bridge from the closed session to the process
│   ├── session-start-context.sh      resolves the predecessor (chain, bridge), checks the index, builds the context
│   └── user-prompt-onboard.sh        once per session that predates the plugin: the same sentence
├── skills/
│   ├── save/SKILL.md                 /seamless:save
│   ├── restore/SKILL.md              /seamless:restore
│   └── search/SKILL.md               /seamless:search
├── tests/index.sh                    tests of the index and the name check: "all" or "timing"
└── LICENSE, THIRD-PARTY*             licences of the plugin and of what dist/ contains

~/.local/share/seamless/              the handoff memory, or $SEAMLESS_DATA_DIR

<startup dir>/.seamless/handoffs/     default project handoff documents, and their index.tsv
$SEAMLESS_HANDOFF_DIR/                optional session directory instead of project or sandbox

~/.claude/plugins/data/seamless-<marketplace>/
├── bridge/<key>=<session id>         left by /clear, consumed by the next start in the same process
├── chain/<old id>=<new id>           one empty file per transition; the durable record
├── onboarded/<session id>            the session has heard from the plugin; an empty file
└── debug.log                         only with SEAMLESS_DEBUG=1
```

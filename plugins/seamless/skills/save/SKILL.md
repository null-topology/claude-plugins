---
name: save
description: Keep a handoff so a fresh session can continue after /clear, a compaction or a restart. Invoke once before starting, continuing or resuming work if not yet loaded in this session. Follow "When to write" below, including when the user is about to clear, stop, pause or hand the work over.
argument-hint: "[what the next session should focus on]"
---

Write the state of the current work into a handoff document, so that a session with no memory of
this conversation can continue without asking the user what was going on.

The document is **living**: create it early and edit it in place. It holds what matters for
continuing, not a log of steps. See "When to write" below.

A task keeps **one file per day**: the day's file is edited in place that day, and the first
update on a later day rolls the task over to a new file (see "Rollover" below). Five tasks in one
day give five files; one task over seven days gives seven. Older files stay as history.

## Before a new task

When this session has the tool `similar` of the `seamless` server, calling it is the first step of a
new task, before you change anything: someone may have solved it already, or learned what does not
work. The user's request is enough to write the one to three `need` and `work` sentences it takes, by
the rules under "The six lists". Then read the files of what looks close.

After the first handoff of a task is written, a hook may name similar tasks by itself; read those too
before you go on. Hits are dated notes and may come from another project: check a fact before you
rely on it.

## Where the document lives

Use `Handoff location:` in the seamless session-start context for new documents and
`Handoff search:` for finding existing ones. If it names one directory only, do not search
its subdirectories. Never derive the target from the shell's current directory after a `cd`.
Create the directory if missing.

**Fallback only when `Handoff location:` is absent:** run
`env | grep -E '^(AGENT_WORKING_DIR|SEAMLESS_ANCESTORS|SEAMLESS_HANDOFF_DIR)='` once.
Read one `NAME=value` line per set variable. A missing name means unset. The startup directory
is the `Startup directory:` line, else the primary working directory in the system prompt.

0. **`SEAMLESS_HANDOFF_DIR` is non-empty:** write and search only there. Keep absolute paths,
   replace `~` in `~` or `~/...` with `$HOME`, and resolve other values relative to the startup
   directory. Clean the joined path lexically: collapse repeated slashes, drop `.` segments,
   remove the preceding segment for each `..` (`/..` stays `/`) and drop trailing slashes.
   Do not resolve symlinks or consult the filesystem. Skip the remaining fallback rules.
1. **`AGENT_WORKING_DIR` is non-empty:** write to `$AGENT_WORKING_DIR/workspace/handoffs/`,
   bind-mounted from the host, and search it first.
2. **Otherwise** write to `<startup directory>/.seamless/handoffs/`.
3. In both 1 and 2, search `.seamless/handoffs/` in the startup directory, its ancestors below
   `$HOME` (unless `SEAMLESS_ANCESTORS` is exactly `0`) and its descendants. For these defaults,
   if neither startup source is available, use the session transcript's first `cwd`:
   `jq -r 'select(.cwd) | .cwd' ~/.claude/projects/*/$CLAUDE_CODE_SESSION_ID.jsonl | head -1`.

## How the file is named

`<YYYY-MM-DD>-<TICKET>-<slug>.md` when the work has a ticket, `<YYYY-MM-DD>-<slug>.md` when it
does not. Date first, so a plain `ls` sorts chronologically. The date is the **day the file
covers** (local date, `date +%F`) and equals the `date` key of its front matter. The slug, and the
ticket key when there is one, stay the same for every daily file of the task; only the date
changes from one file to the next. The slug holds only ASCII letters, digits, `.`, `_` and `-` and
starts with a letter or digit; an older slug that breaks this is corrected in the task's next new
file. A hook refuses a Write of a new handoff whose name or `date` breaks these rules: correct it
and write again, and correct the `next` of the old file too if it already names the refused one.

Before creating a file, look for the task's existing handoff only in the `Handoff search:` scope
(or its fallback above) and among the files the chain lists as "kept by", wherever they are.
Use the descendant scan in step 1 of `seamless:restore` only if the scope includes descendants.
Only then may a sub-project own its handoff: if the work is confined to one service or package
with its own handoff directory in scope, use that directory for its new task.

A task's files stay in the directory where it started. A match is the same `task` key in the
front matter, the same ticket key or slug in the filename, or, for files without front matter,
the same topic under any naming. Continue that task in the directory of the match, editing today's
file or rolling over from its latest one. Only an unmatched task starts in today's target.

Write and edit handoff documents with the Write and Edit tools, not through shell commands: the
session-start hook finds the documents a session kept by reading those tool calls in its
transcript, and keeps only the paths that still exist. A file created any other way is not
listed for the next session, and neither is a file renamed after its last Write or Edit.

Never create, edit, rename or remove `index.tsv`, or run a command to rebuild it. Hooks maintain
it. Write the handoff itself as usual.

**Files in the older `handoff-<slug>-<YYYY-MM-DD>.md` form** are renamed by this skill, one at a
time, and only when this session is about to edit that file anyway (an update on the day it
covers, or the freeze of a rollover). The new name is `<YYYY-MM-DD>-<slug>.md`, keeping a ticket
key such as `ABC-123` right after the date when the slug starts with one. The rename is that
edit, done in this order, so that the transcript names the surviving path at every moment:

1. Read the old file.
2. **Write** the new path with the old file's full content and the edit applied: on the freeze
   of a rollover, the front matter block with `status: frozen` and `next` on top of the
   untouched body; on an update the day it covers, the update. Do not `mv` or `git mv` first: a
   `/clear` between a move and the edit would leave the transcript naming only the old path,
   which no longer exists, and the file would drop out of the chain.
3. Then remove the old path. When it is tracked by git (`git ls-files --error-unmatch <old>`
   succeeds), run `rm -- <old> && git add -A -- <old> <new>`: that stages the removal and the new
   file together, as `git mv` would, and works even when the old file has uncommitted changes.
   Otherwise `rm -- <old>`.
4. Say that you renamed it, and use the new name wherever another file's `previous` or `next`
   refers to it.

If both names exist (a session ended between steps 2 and 3), the new one holds the content:
compare them, and finish step 3. Never rename a file you are not about to edit, and never
mass-rename a directory.

## The contract

Every handoff has the same shape, so that a later session can filter handoffs by their front
matter and find its way through a large one by its headings alone.

**Front matter**, YAML between two `---` lines at the very top of the file:

```yaml
---
task: payment-retries
ticket: ABC-123                   # when there is one
date: 2026-09-16                  # the day this file covers; equals the filename date
started: 2026-09-14               # first day of the task
status: active                    # active | frozen | done | dropped
previous: 2026-09-15-ABC-123-payment-retries.md   # previous day's file; absent on day one
summary: Retry failed payments with backoff; worker merged, alerting still open
repos: [services/payments]        # optional: paths or URLs of the perimeter
tags: [payments, worker]          # optional
related: [retry-metrics, queue-drain]  # optional, other task slugs
subject:                          # the six lists come last, after every other key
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
```

- `task` is a stable slug, shared by all daily files of the task. Put no comment on the `task` or
  `summary` line: the index keeps everything after the colon.
- `summary` is one line of at most 1,000 characters: what the task is and where it stands. Put
  what matters most first, because the index may show only the beginning. Rewrite it on each
  ordinary update. Do not edit older longer summaries just to meet this limit.
- `related` is optional. List stable `task` slugs of other tasks in this handoff directory whose
  work directly informs, depends on or blocks this task. Use `[retry-metrics, queue-drain]` or an
  indented YAML list. Add a link only when the connection is established; do not infer one from
  shared words. Omit the key when there are none. Use each slug once, never this task, a path or a
  daily filename. Keep relevant links on rollover; do not edit another task to add a backlink.
  `previous` and `next` still name days of this task only.
- `previous` and `next` hold file names in the same directory, not paths. `next` names the
  following day's file and is added only when the file is frozen, or when a done or dropped task
  resumes on a later day (see "Rollover"). Write it right after `previous`, never below the lists.
- Set `status: done` when the task is finished, and `status: dropped` when it is given up or
  replaced before that; say why under `## Decisions`. Neither is rolled over again.
- `standing: true` marks work that never ends, such as a daily operations log. Omit it otherwise.
- The six lists `subject`, `need`, `work`, `setting`, `finding` and `decision` describe the kind of
  work, so that a later task can find this one; see "The six lists". They come last.
- Keep every key above the lists within the first 39 lines, with room for a later `next`: some
  readers stop at line 40. Close the block with `---` by line 120.

**The six lists** hold sentences, one per item:

| Label | Sentences | Question it answers | Form |
|---|---|---|---|
| `subject` | 1 to 2 | What is worked on, and what is it for? | `<general name of the thing> that <what it does>.` |
| `need` | 1 to 4 | What was wrong, missing or unknown before the work? | `<who or what> <cannot / fails to / needs> <what>, when <situation>.` |
| `work` | 1 to 8 | What is done to the thing? | `<Verb> <what> <in, for or between what>.` |
| `setting` | 1 to 3 | With which technologies and environment? | `Involves <technology>, <technology> and <environment>.` |
| `finding` | 0 to 8 | What was learned that similar work would need? | one fact or cause |
| `decision` | 0 to 8 | What was chosen, and instead of what or why? | one choice; dropped and refused options too |

- Start a `work` sentence with Add, Fix, Investigate, Compare, Review, Design, Move, Remove,
  Release, Configure, Document or Operate.
- Write 10 to 20 words in English, in the present tense, whatever the language of the body.
- Make each sentence understandable alone: it names its thing and has no "it", "this" or "the fix"
  that points elsewhere.
- Say one thing per sentence, the general word first; a local name may follow in parentheses.
- Leave out dates, versions, ticket keys, people, paths, counts and progress words. `summary` says
  where the task stands; the lists do not.
- Write one sentence for each separate thing and none to fill a list. Leave out an empty label.
- Add a `finding` or a `decision` in the update that records it in the body, and correct a sentence
  that is no longer true.

Files with a `key_points` list were written before the six lists. Leave it there; the task's next
new file has the lists instead.

**One H1**, right after the front matter: the whole task in one line, so that the heading alone
says what the document is about.

**H2 sections** with these names, in this order, each omitted when it would be empty:

- `## Current state` — one paragraph: what the work is, where it stopped.
- `## Decisions` — decisions already taken by the user, marked so the next session does not
  reopen them.
- `## Proven` — what is established, with the evidence and identifiers verbatim (paths, ids,
  versions, commands that were run and what they returned).
- `## Broken` — what is broken, on what, and what has already been ruled out.
- `## Open` — what is open and whose step it is: the user's, yours, someone else's.
- `## Plan` — the remaining plan.
- `## Next action` — the exact next action.
- `## Suggested skills` — skills the next session should invoke.
- `## References` — artifacts that hold the rest (specs, plans, ADRs, issues, commits, diffs) by
  path or URL, and superseded handoffs, named explicitly, when this document replaces older ones.

Sub-topics go in H3 (and lower) inside these sections; no other H1 or H2.

## Rollover

Before each update, find the task's latest file in its directory (the highest `date`, else the
filename date). If today's file for the task already exists, because this or another session
already rolled the task over today, edit that file and create no other. Otherwise, before the
first update of the day to a task whose latest file has a `date` before today:

1. **Freeze the old file first.** Edit its front matter: `status: frozen` and
   `next: <new file name>`, above the lists. Change nothing else in it.
2. **Then write the new file** `<today>-[<TICKET>-]<slug>.md` in the same directory as the old
   file, with the full contract: the same `task`, `ticket` and `started`, `date` set to today,
   `status: active`, `previous` naming the old file. Carry the current state forward and compact
   it: what is still true, still open and still planned moves over; resolved history stays in the
   old file, reachable through `previous`. Carry the six lists over whole and keep them current:
   they describe the task, not the day.
3. **From then on edit only the new file** that day.

The order matters. The session-start hook lists the handoffs a session kept, latest touch first,
and the next session restores the first one. Freezing first leaves the new file as the latest
touch, so the next session lands on it directly. Freezing last would put the frozen file first:
the next session would land on it and have to follow its `next` to reach the new file. A reader
can land on a frozen file in other ways too (an older list, a search, a link), and always
follows `next` from it, which is why `status: frozen` and `next` are written in the same edit.

Never edit a frozen file again, except to correct its `next`. A task that is `done` or `dropped`
does not roll over. If the work resumes:

- **The closed file is dated today:** set it back to `status: active` and keep editing it. Its
  name is the name of today's file for the task, so a new file would overwrite it.
- **The closed file is from an earlier day:** proceed as for a rollover. First edit its front
  matter to add `next: <new file name>`, as for a frozen file, and change nothing else, `status`
  included; then write today's file with `status: active` and `previous` naming the closed file.

**Files without front matter** (written before this contract) are not converted in bulk. Edit
such a file as it is on the day it covers. When it rolls over, give the old file a new front
matter block holding only `status: frozen` and `next: <new file name>`, leave its body untouched,
and write the new file with the full contract.

## When to write

- **Loading** these rules or restoring a handoff is not an update and does not trigger a
  rollover. Say which document you will keep, or that none exists yet. Apply the same test
  below to anything the restore uncovered.
- **Create** the document as soon as the scope of a non-trivial task is clear: perimeter and
  access (accounts, profiles, contexts, hosts, ids), the user's decisions so far, the plan.
- **Update** when a fresh session with the handoff, the repository and the hook's hints would
  still miss something that matters or have to repeat costly work. Save it then: a decision and
  why, a change applied to a live system (a deploy, a migration, a live config change) and its
  identifiers, a hard-won result and its identifiers, a blocker or a change of next action. The hook
  may show a last prompt, a reply or a few actions, and edited paths; these clues can disappear.
  Skip routine edits, checks and finished blocks the next session can reconstruct. Fold related
  changes into one update. Follow "Rollover" above when an update is due.
- Before a block that will run long unattended, add an "in progress, resume like this" note
  **before** starting it.
- When the user says they are about to clear, stop, pause or hand the work over, bring the
  document up to date and report its path. If already current, just report the path.

## What to write

Write for a reader who knows the domain but did not see this conversation, into the sections of
the contract above.

Do not narrate history beyond what is needed to continue. Do not duplicate what other artifacts
already hold (specs, plans, ADRs, issues, commits, diffs) — reference them by path or URL.
Write in the language the project's documentation uses; the front matter keys and the H2 names
stay as given above, and the six lists are always in English. Redact secrets, tokens, passwords and
personal data, in the front matter as well as in the body.

If the user passed arguments, treat them as the focus of the next session and shape the document
around it.

Always report the full path of the document you wrote or updated, and on a rollover the path of
the file you froze.

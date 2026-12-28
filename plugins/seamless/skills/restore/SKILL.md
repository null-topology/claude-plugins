---
name: restore
description: Recover the state of previous work at the start of a session, after /clear, a compaction or a cold start, by reading the handoff document the previous session kept. Invoke it before asking the user what they were working on, whenever the session-start context lists handoff documents, or when the user refers to earlier work you have no context on and wants to continue it.
---

Read the handoff document left by the previous session and continue from it, instead of asking
the user to explain what was going on.

Handoffs follow the contract of the `seamless:save` skill: YAML front matter (`task`, `ticket`,
`date`, `started`, `status`, `previous`, `next`, `summary`, optionally `related` and others, and
last the lists `subject`, `need`, `work`, `setting`, `finding` and `decision`, or `key_points` in
older files), one H1 stating the task, fixed H2 sections. A task keeps one file per day; an older
day's file is `status: frozen` and names the next one in `next`. A task that has ended is `done`,
or `dropped` when it was given up or replaced. Files written before the contract have no front
matter.

Two read-only commands describe a file without reading its body. The front matter (CRLF line
endings tolerated; stops at the closing `---`, at the first line when there is no front matter,
and after 120 lines when the closing `---` is missing):

```sh
awk '{sub(/\r$/,"")} NR==1&&$0!="---"{exit} NR>1&&$0=="---"{exit} NR>120{exit} NR>1' <file>
```

The headings with their line numbers, skipping the front matter (whose YAML comments also start
with `#`) and fenced code blocks (whose shell comments do too). A fence opens on a line of three
or more backticks or tildes indented by at most three spaces, and closes only on a line of the
same character, at least as long, with nothing after it but blanks; a `~~~` line inside a
backtick fence, or a shorter run, leaves the block open. It uses only `substr()`, `index()` and
plain regexes, so it runs the same in macOS awk and mawk:

```sh
awk '
{ sub(/\r$/, "") }
NR == 1 && $0 == "---" { fm = 1; next }
fm { if ($0 == "---" || NR > 120) fm = 0; next }
{
  s = $0; i = 0
  while (i < 3 && substr(s, 1, 1) == " ") { s = substr(s, 2); i++ }
  ch = substr(s, 1, 1); n = 0
  if (ch == "`" || ch == "~") { while (substr(s, n + 1, 1) == ch) n++ }
  rest = substr(s, n + 1)
}
fc != "" {
  if (ch == fc && n >= fl && rest ~ /^[ \t]*$/) fc = ""
  next
}
n >= 3 && !(ch == "`" && index(rest, "`")) { fc = ch; fl = n; next }
/^#+ / { print NR ": " $0 }
' <file>
```

The H1 is the first `# ` line it prints. Do not use `grep '^#'` or the file's first line for
either: in a file with front matter the first line is `---`, and a `#` at column 0 may be a YAML
or shell comment.

## Index first

Use Grep with `output_mode` `content` on each in-scope `Handoff index:` path or the directory's
`index.tsv`. Use these patterns with regex-escaped values; list every day of the requested range
explicitly.

- Date range:
  `^(2026-12-14|2026-12-15|2026-12-16|2026-12-17|2026-12-18|2026-12-19|2026-12-20)\t`
- Status: `^[^\t]*\t[^\t]*\tactive\t`
- Task: `^([^\t]*\t){3}queue-drain\t`
- File: `^([^\t]*\t){5}2026-12-15-queue-drain[.]md\t`
- Legacy rows (empty `started`) modified in given months:
  `^[^\t]*\t(2026-12|2027-01)-[0-9]{2}\t([^\t]*\t){7}\t`

For neighbours, Grep the filename unanchored (`2026-12-15-queue-drain[.]md`) to find its row and
previous/next references; verify the columns. Look up `related` slugs by task in this directory
for context only. For a date range also run the legacy pattern with every month from the range
start until today; a row counts when its span, from `date` to `modified` or to a superseding
file's date, overlaps the range.

A trailing `…` means the summary continues in the source: Read that file with limit 40. Words past
the cut and omitted tags or related links require the source passes; an omitted long matching line
is not a miss. If the index is missing, malformed, suspect or stale, names a missing file or gives
no match, use the existing passes below. Verify against source handoffs; never edit or rebuild the
index or query it through a shell.

Look up chain entries in order before directory candidates. Verify status and follow `next` in the
source; never choose by row order.

## 1. Find the candidates

**The chain names documents.** If the session-start context injected by this plugin's hook lists
`Handoff documents kept by the previous session(s)`, the hook followed the chain of sessions this
one continues (the one just cleared, the one before it, up to five steps) and took the handoffs
they wrote or edited, nearest session first. Read the front matter of each entry in order. Skip an
entry that is `status: frozen`: follow its `next` (step 3) and treat the file you land on as that
entry, so a frozen day and its successor count as one candidate, not two. The first entry left
after that is the document. Other sessions may be running in the same directory, so a newer file
in the per-directory list below it is not necessarily yours.

**No chain, but a per-directory list.** If the context lists only `Handoff documents (newest per
directory)`, each line is a pointer to a handoff directory, not a candidate: it names only the
newest file there, which may be a neighbour's or a frozen day. The hook lists directories in
`Handoff search:` that contain documents. When that scope includes descendants, the hook scans
up to seven levels deep, pruning the directories in the `find` command below.
Take each directory's files from its index, one row per file, with `status`, `task`, `next` and the
`summary` (the H1 for a file without one). To list every row, use Read on the `index.tsv`. Where the
index cannot be used, list the `*.md` files directly in the directory (`ls -dp <dir>/*.md`), skip
any entry that ends in `/`, a directory, and describe each file by its front matter or, without it,
by its H1. Those are the candidates for step 2.
Without the chain, nothing ties any of them to this session: other sessions may be running in
the same directory and keeping them.

**No list.** `Handoff location:` names the directory for new documents. Look for `*.md` only
in the scope named by `Handoff search:`. If it says one directory only, do not search its
subdirectories. If it includes descendants, use the `find` command below.

**Fallback only when `Handoff location:` is absent:** run
`env | grep -E '^(AGENT_WORKING_DIR|SEAMLESS_ANCESTORS|SEAMLESS_HANDOFF_DIR)='` once.
Read one `NAME=value` line per set variable. A missing name means unset. The startup directory
is the `Startup directory:` line, else the primary working directory in the system prompt.

If `SEAMLESS_HANDOFF_DIR` is non-empty, search only that directory. Keep absolute paths, replace
`~` in `~` or `~/...` with `$HOME`, and resolve other values relative to the startup directory.
Clean the joined path lexically: collapse repeated slashes, drop `.` segments, remove the preceding
segment for each `..` (`/..` stays `/`) and drop trailing slashes. Do not resolve symlinks or
consult the filesystem.

With no override, if neither startup source is available, use the first `cwd` in this session's
transcript:
`jq -r 'select(.cwd) | .cwd' ~/.claude/projects/*/$CLAUDE_CODE_SESSION_ID.jsonl | head -1`.
With no override, look for handoff files in:

- `$AGENT_WORKING_DIR/workspace/handoffs/`, when `AGENT_WORKING_DIR` is non-empty;
- `<startup dir>/.seamless/handoffs/`;
- `.seamless/handoffs/` in its ancestors below `$HOME`, unless `SEAMLESS_ANCESTORS` is exactly `0`;
- `.seamless/handoffs/` in its descendants:

  ```sh
  find <startup dir> \( -name .git -o -name node_modules -o -name worktrees -o -name .worktrees \
    -o -name .terraform -o -name vendor \) -prune -o -type d -path '*/.seamless/handoffs' -print
  ```

Describe every file found as above.

Within a directory, order by the date in the filename first and by mtime second. When the two
disagree by more than two days on a file whose front matter has `status: active` and a `date`,
say so: such a file covers one day, and `git checkout`, `clone` and `rsync` reset mtimes, so an
old document can look fresh. Do not raise it for any other file. A file without front matter was
written before 0.5.0 and spans its creation date (the filename date) to its last modification, so
a later mtime is expected; a `status: frozen`, `done` or `dropped` file is normally edited (the
freeze, a correction of `next`) days after the date it covers.

## 2. Choose one

- **The chain names a document** — read it; the questions below do not arise.
- **The user named the work** — match what they named against all the candidates, not only the
  newest per directory: their `task`, `ticket`, `summary`, lists or `key_points`, or the filename
  and H1 of a file without front matter. Read the one that matches.
- **Otherwise** — do not pick by mtime or by depth, not even when only one directory has
  handoffs: the newest file there may belong to a session still running next to this one, and
  any heuristic eventually picks wrong silently. Offer, with path, filename date, mtime, `status`
  and `summary` (else the H1), and ask the user which one applies. One question costs a line; a
  wrong guess costs the session.
  - the `status: active` candidates;
  - every `status: frozen` file whose `next` is missing or names a file that does not exist in
    its directory, marked "frozen, successor missing": the session that froze it probably ended
    before it wrote the new file, so the task is still open there;
  - the files without front matter (written before 0.5.0) only when no active candidate matches,
    that is, when there is none or the user rejected all of them. Otherwise do not list them one
    by one: give their count and the newest three by filename date, and offer the rest on
    request.

  Leave out the other frozen files and the done and dropped files.
- A document that another handoff explicitly supersedes is not a candidate.

## 3. Follow `next` to the active file

If the chosen file is `status: frozen`, it is history: open the file its `next` names, in the
same directory, and repeat until the file is not frozen. Say which file you started from and
which one you landed on. If `next` is missing or names a file that does not exist, look in the
directory for a later file of the same `task` (or the same ticket key and slug); if there is none,
say so and continue from the frozen file — the next update rolls the task over to a new file.

A file with `status: done` or `dropped` is not always the end of the task: the work may have
resumed on a later day in a new file. Before reporting it as finished or dropped, read the front
matter of the other files in its directory and look for a later file with the same `task`, or one
whose `previous` names this file (follow its `next` first when it has one). If there is one, land
on it, as for a frozen file, and say so. Only when there is none, report the task as finished or
dropped, and confirm with the user before continuing work on it.

## 4. Read and continue

Read the front matter first. Then read the body: in full when the file is short; when it is long
(more than about 300 lines, `wc -l`), and always for a large file without front matter, list its
headings first with the `awk` command above and read the sections the next action needs by line
range, starting with the current state, the open points and the next action. Follow its
references (plans, specs, tickets) and its `previous` file only when the next action needs them.

Do not rename the file, even when it has the older `handoff-<slug>-<YYYY-MM-DD>.md` name: the
rename belongs to `seamless:save`, which writes the new path with Write before it removes the old
one, so that the transcript records the surviving path for the next session.

Check any later progress the hook suggests against the work itself before repeating a step.
Report briefly what the work is, where it stopped, what is proven, what is open and whose step
it is. Continue from the next action still pending. Treat facts the document marks as verified as
verified, and decisions it marks as taken as taken — do not re-derive or reopen them. When the
document and the code disagree, the code wins; say what differs.

Follow `seamless:save` on when to update. If the document's `date` is before today, the first
update rolls it over to today's file.

## 5. When there is no handoff

Use what the session-start context offers — the previous session's last prompt and the files it
edited most recently — to form a hypothesis, and confirm it with the user in one precise question
rather than an open "what were we working on". Follow `seamless:save` on when to create a handoff.

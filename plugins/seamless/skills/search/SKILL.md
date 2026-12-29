---
name: search
description: Answer a question about past work from handoff documents when no better source holds the answer, asking the plugin's search tools first and otherwise reading an index, file names, front matter and headings instead of whole files. Use it when the user asks what was worked on at some time, which tasks touched something, or where a past task stopped, for example "what did we work on a week ago", "which tasks touched the billing service", "where did that ticket stop", asked in any language. Use it also when the user wants to import, rebuild or forget what the handoff memory has stored, or to see its status. It answers questions; it does not resume work. To continue a past task, use seamless:restore instead.
argument-hint: "[question about past work]"
---

Find past work in the handoff documents kept by the `seamless:save` skill, at the lowest reading
cost: the search tools first when there are any, else the index, then file names, front matter and
headings, and only then the few sections that answer the question. Never read a handoff in full to
search it.

This skill answers a question. When the user wants to pick a past task up and continue it, use
`seamless:restore` instead.

## 1. Prefer a better source

Handoffs are the fallback. When a better source for the question exists and is reachable, use it
first: the issue tracker for tickets and their state, `git log` for what changed and when, the
team's knowledge base, your memory or the project's notes. Turn to handoffs when those do not hold
the answer, or to add what they lack (decisions, dead ends, whose step was open).

## Tools first

When this session has the tools of the `seamless` server, ask them before anything below. They
search one local database of handoffs by words and by meaning, and they already keep to what this
session may see: a hit outside `Handoff search:` is meant to be there.

- **What was done, decided or found about something:** `search` with a `query` in English, whatever
  language the user writes in. Add `project`, `task`, `ticket`, `status`, `since` or `until` when the
  question names one.
- **A time range, a ticket or a status alone:** `search` with only those filters.
- **Work like the one at hand:** `similar`, with `need` and `work` sentences.
- **How one task went, or where it stopped:** `history` with a path from another answer.
- **What is still open:** `unfinished`. When it says how many are not shown, repeat the call with the
  `skip` it names until nothing is left.

An answer names files and, for a query, a line. Read the section around it (section 7) before you
answer, and report as section 10 says: cite the file, not the tool, and name the project when it is
another one.

Use the passes below when the tools are missing or say that the memory does not work, when they
found nothing that fits, and when the question asks for everything: an answer of `search` or `similar`
shows at most 20 tasks per group, and a project enters the database only when a session starts in it.

For requests about the database itself there is a command line. `status` only reads; run the other
commands only when the user asks for what they do:

```sh
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" status
```

`import <directory>...` takes in the handoffs below a directory, `model` downloads the language model
now, `rebuild` builds the database anew from the handoff files, and `forget <directory>` removes what
is stored of a directory and all below it. None of them changes a handoff. After `forget`, tell the
user that a session which starts in that directory, or writes a handoff there, stores them again,
unless `SEAMLESS_MEMORY=off` is set for the sessions of that project.

## 2. Locate the handoff directories

`Handoff location:` names the directory for new documents. Search only the scope named by
`Handoff search:` in the seamless session-start context. If it says one directory only, scan
just its `*.md` files, not its subdirectories. If it includes descendants, use the `find`
command below without a depth limit.

**Fallback only when `Handoff location:` is absent:** run
`env | grep -E '^(AGENT_WORKING_DIR|SEAMLESS_ANCESTORS|SEAMLESS_HANDOFF_DIR)='` once.
Read one `NAME=value` line per set variable. A missing name means unset. The startup directory
is the `Startup directory:` line, else the primary working directory in the system prompt.

If `SEAMLESS_HANDOFF_DIR` is non-empty, search only that directory. Keep absolute paths, replace
`~` in `~` or `~/...` with `$HOME`, and resolve other values relative to the startup directory.
Clean the joined path lexically: collapse repeated slashes, drop `.` segments, remove the preceding
segment for each `..` (`/..` stays `/`) and drop trailing slashes. Do not resolve symlinks or
consult the filesystem. Do not apply the defaults below.

With no override, if neither startup source is available, use the first `cwd` in this session's
transcript. Include `$AGENT_WORKING_DIR/workspace/handoffs/` when
`AGENT_WORKING_DIR` is non-empty, then collect every `.seamless/handoffs/` in:

- the startup directory itself;
- its ancestors, stopping before `$HOME`, unless `SEAMLESS_ANCESTORS` is exactly `0`;
- its descendants:

  ```sh
  find <startup dir> \( -name .git -o -name node_modules -o -name worktrees -o -name .worktrees \
    -o -name .terraform -o -name vendor \) -prune -o -type d -path '*/.seamless/handoffs' -print
  ```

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

For full coverage check unmatched files with the remaining passes, including legacy successors.
Cite source documents, not index rows; do not resume work.

## 3. Three passes, in order of cost

These passes read the source documents: to verify what the index returned, to cover what it cannot
show, and to replace it where there is none. Skip a pass only for files whose index row and source
already answer the question.

The passes below rank files; they do not throw any away. A file that the filename pass did not
pick may still be the answer, because the term may appear only in its front matter or a heading.

1. Run the filename pass (section 4) over all files. Its matches are read first.
2. Run the front matter pass (section 5) on those matches. Then, **when the passes so far found
   nothing, or the question asks for everything** ("which tasks touched X", "everything on
   billing"), run it on the files not matched yet.
3. Run the heading pass (section 6) on the files that matter so far. Under the same condition,
   run it on the files still not matched by name or front matter.
4. Read only the chosen sections (section 7).

Report "no match" only after all three passes have covered every file in range. Never read a
body whole, at any stage.

## 4. Filename pass

Names are `<YYYY-MM-DD>-[<TICKET>-]<slug>.md`; older files may be `handoff-<slug>-<YYYY-MM-DD>.md`.

- **A time range** ("a week ago", "in March"): compute the dates with `date`, then keep the files
  whose dates overlap the range. What a file's date means depends on its age:
  - a file with a `date` key (the contract of `seamless:save`, since seamless 0.5.0) covers one
    day: its filename date, which equals its `date` key;
  - a file without front matter, or whose front matter holds only `status: frozen` and `next`
    (added when it rolled over), was written before 0.5.0. Then the filename date was the day
    the file was created, and one file covered the task up to its last modification. It covers
    the span from its filename date to its mtime (`ls -l <file>`), or, when a later file
    supersedes it (its `next`, or a newer file of the same task naming it), up to that file's
    date. A gap between that filename date and the mtime is the span itself, not a sign of a
    reset: do not warn about it.
  - The date/mtime warning (`git checkout`, `clone` and `rsync` reset mtimes) applies only to a
    file whose front matter has `status: active` and a `date`: it covers one day, so an mtime
    more than two days after it may come from a reset. Mention it when you report such a file's
    mtime; its date is the `date` key either way.
- **A ticket key**: match it as a whole segment of the file name, never as a substring, so that
  `ABC-123` does not find `2026-09-16-ABC-1234-retries.md`. In both name forms the key sits
  between two dashes, or before `.md`:

  ```sh
  ls <dir> | grep -iE -- '-ABC-123(-|\.md$)'
  ```
- **A topic**: match slug words, trying synonyms and both singular and plural.

When the names leave too many files, narrow by time first.

## 5. Front matter pass

Print the front matter lines of each file that match a pattern, prefixed with the file's path
and line number like `grep -Hn`, so that every match stays tied to its file. The block ends at
the closing `---`, at the first line when the file has no front matter, and after 120 lines when
the closing `---` is missing; CRLF line endings are stripped. The pattern is matched inside awk
against the front matter line alone, lowercased, never against the prefixed output: a word in a
directory name would otherwise match every line of every file below it.

```sh
re='<pattern>'
for f in <dir>/*.md; do
  [ -f "$f" ] || continue
  awk -v re="$re" '{sub(/\r$/,"")} NR==1&&$0!="---"{exit} NR>1&&$0=="---"{exit} NR>120{exit} NR>1&&tolower($0)~re{print FILENAME":"NR":"$0}' "$f"
done
```

Replace `<dir>/*.md` with the files of the current stage and set `re` to a lowercase extended
regex (write `[.]` rather than `\.`: `awk -v` processes backslash escapes); match keys this way, never on whole files (a `ticket:` or `summary:` line in a body is
not a key):

- the whole front matter: `re=''`
- a ticket, exactly (`ABC-123` must not match `ABC-1234`): `re='^ticket: *"?abc-123"? *(#.*)?$'`
- every summary: `re='^summary:'`
- a word in any key (`task`, `summary`, `tags`, `repos`, the lists, ...): `re='billing'`

Filter on `task`, `ticket`, `date`, `started`, `status`, `summary`, `repos` and `tags`, and on the
lists that close the block: `subject`, `need`, `work`, `setting`, `finding` and `decision`, or
`key_points` in older files. The lists are in English whatever the language of the body, and name
the general thing before the local name. The `summary` line often answers a "what were we doing"
question on its own; `finding` and `decision` say what was learned and chosen.

## 6. Heading pass

List the headings with line numbers, skipping the front matter (whose YAML comments also start
with `#`) and fenced code blocks (whose shell comments do too). This is the command of
`seamless:restore`: a fence opens on three or more backticks or tildes indented by at most three
spaces and closes only on the same character, at least as long, followed by blanks only. It uses
only `substr()`, `index()` and plain regexes, so it runs the same in macOS awk and mawk:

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

The H1, the first `# ` line printed, states the task; the H2 sections are `Current state`,
`Decisions`, `Proven`, `Broken`, `Open`, `Plan`, `Next action`, `Suggested skills`, `References`,
with sub-topics in H3. Do not use `grep '^#'`: it also returns YAML and code comments.

## 7. Read only the chosen sections

Read the sections that answer the question by line range, from a heading's line to the line
before the next heading of the same or a higher level (`sed -n '<from>,<to>p' <file>` or a ranged
read). Nothing else.

## 8. Walk a task's days

A task keeps one file per day. To follow it, read the front matter of each file and go back
through `previous` or forward through `next`; the files sit in the same directory. Files with
the same `task` key form the task even when a link is missing. The active file is the one whose
`status` is `active`. `done` marks a task finished on that day and `dropped` one given up or
replaced, but the work may have resumed later: such a file may have a `next`, or a later file of
the same `task` may name it in `previous`.

## 9. Files without front matter

Older handoffs have no front matter, or only the `status: frozen` and `next` keys added when they
rolled over. Use the filename for the topic, the dating rule of section 4
for the time span, and the heading command above for the structure, then read the sections you
need by line range.

## 10. Report

A handoff records what its session believed at the time, not what is true now. Before acting on
anything it says, verify the current state (code, tracker, deployed resources); say when a
handoff and the present disagree.

Answer the question directly, and cite each finding as `path:line`: the file and the line of the
front matter key or section it comes from. When the handoffs do not answer the question, say what
you searched (directories, date range, words, and which passes covered which files) and that
nothing matched.

#!/bin/sh
# Tests for the handoff index (the builder, the PostToolUse hook and the SessionStart hook) and for
# the name check of new handoffs (the PreToolUse hook). POSIX sh with base utilities. jq is optional:
# without it the routes that need it are skipped, and the output says so.
#
#   TEST_SHELL=sh   sh tests/index.sh all            all checks; exits nonzero on any mismatch
#   TEST_SHELL=zsh  zsh --emulate sh tests/index.sh all
#   TEST_SHELL=sh   sh tests/index.sh timing         durations on a synthetic tree, with the limits
#
# TEST_SHELL (sh, dash, bash or zsh) is the shell every hook and script under test runs in.
# BASELINE_HOOK=<an older session-start-context.sh> additionally compares the session-start output
# with that version: only the index pointer and the notice about jq may differ.
#
# Everything happens in a new temporary directory with its own HOME, project and plugin data.

set -u
mode=${1:-}
case "$mode" in
  all|timing) ;;
  *) echo "usage: [TEST_SHELL=sh|dash|bash|zsh] $0 all|timing" >&2; exit 2 ;;
esac
case "$0" in */*) plugin=${0%/*}/.. ;; *) plugin=.. ;; esac
plugin=$(cd "$plugin" && pwd) || exit 2
test_shell=${TEST_SHELL:-sh}
interpreter=$(command -v "$test_shell") || { echo "no such shell: $test_shell" >&2; exit 2; }

tab=$(printf '\t')
nl='
'
header="date${tab}modified${tab}status${tab}task${tab}ticket${tab}file${tab}previous${tab}next${tab}related${tab}started${tab}tags${tab}summary"
columns="columns date, modified, status, task, ticket, file, previous, next, related, started, tags, summary; query with Grep"
no_jq_notice="Without jq, edits refresh the index only in this session's handoff location. Other directories refresh at the next session start there."

work=$(mktemp -d) || exit 2
work=$(cd "$work" && pwd -P) || exit 2
trap 'rm -rf "$work"' EXIT
trap 'exit 130' HUP INT TERM

# --- results -------------------------------------------------------------------------------------

checks=0
failures=0
skipped=0

pass() { checks=$(( checks + 1 )); }
fail() {
  checks=$(( checks + 1 ))
  failures=$(( failures + 1 ))
  printf 'FAIL %s\n' "$1"
}
skip() { skipped=$(( skipped + 1 )); printf 'SKIP %s\n' "$1"; }

expect() {
  # NAME EXPECTED ACTUAL
  if [ "$2" = "$3" ]; then pass; else
    fail "$1"
    printf '  expected: %s\n  actual:   %s\n' "$2" "$3"
  fi
}

same_file() {
  # NAME EXPECTED ACTUAL, byte for byte
  if cmp -s "$2" "$3"; then pass; else
    fail "$1"
    diff "$2" "$3" 2>&1 | cut -c1-300 | head -12 | sed 's/^/  /'
  fi
}

that() {
  # NAME COMMAND...
  t_name=$1
  shift
  if "$@"; then pass; else fail "$t_name"; fi
}

that_not() {
  t_name=$1
  shift
  if "$@"; then fail "$t_name"; else pass; fi
}

# --- isolated environment ------------------------------------------------------------------------

home=$work/home
data=$work/data
builds=$work/builds.log
finds=$work/finds.log
mkdir -p "$home" "$data" "$work/cwd" "$work/bin" "$work/doubles" "$work/nojq" "$work/counted/scripts"

# "sh" inside the hooks is the shell under test too.
if [ "$test_shell" = zsh ]; then set -- "$interpreter" --emulate sh; else set -- "$interpreter"; fi
printf '#!/bin/sh\nexec %s "$@"\n' "$*" > "$work/bin/sh"
chmod +x "$work/bin/sh"
sh=$work/bin/sh

have_jq=0
if command -v jq >/dev/null 2>&1; then have_jq=1; fi

double() {
  # DIRECTORY TOOL: a stand-in for a tool, with its body on stdin. $PATH in it is the real one.
  mkdir -p "$work/$1"
  { printf '#!/bin/sh\nPATH='\''%s'\''\n' "$PATH"; cat; } > "$work/$1/$2"
  chmod +x "$work/$1/$2"
}

# A PATH without jq: links to the base utilities only.
for tool in awk basename cat cut date dirname env find grep head ls mkdir mktemp mv ps sed sort stat tail tr wc; do
  real=$(command -v "$tool") || continue
  case "$real" in /*) ln -s "$real" "$work/nojq/$tool" ;; esac
done
double nojq rm <<'EOF'
exec rm "$@"
EOF

# Discovery walks are recorded and fail, so that nothing can depend on one unnoticed.
double doubles find <<EOF
case " \$* " in
  *" -maxdepth "*) echo walk >> '$finds'; [ ! -e '$work/no-walk' ] || exit 1 ;;
esac
exec find "\$@"
EOF

# The scripts under test, with a builder that logs each call and fails on demand.
cp "$plugin"/scripts/*.sh "$work/counted/scripts/"
cat > "$work/counted/scripts/handoff-index.sh" <<EOF
#!/bin/sh
printf '%s\n' "\$1" >> '$builds'
[ ! -e '$work/fail-build' ] || exit 9
exec sh '$plugin/scripts/handoff-index.sh' "\$@"
EOF

path_jq=$work/bin:$work/doubles:$PATH
path_nojq=$work/bin:$work/doubles:$work/nojq
# The find stand-in restores the real PATH for itself, so it works in both.

settings() {
  # Back to the defaults: startup directory $project, nothing else set.
  e_path=$path_jq
  e_override=""
  e_sandbox=""
  e_ancestors=""
}

isolated() {
  ( cd "$work/cwd" && env -i HOME="$home" PATH="$e_path" ${TZ:+"TZ=$TZ"} \
      ${project:+"CLAUDE_PROJECT_DIR=$project"} \
      ${e_override:+"SEAMLESS_HANDOFF_DIR=$e_override"} \
      ${e_sandbox:+"AGENT_WORKING_DIR=$e_sandbox"} \
      ${e_ancestors:+"SEAMLESS_ANCESTORS=$e_ancestors"} "$@" )
}

new_project() {
  # NAME: an empty project with an empty handoff location $D.
  project=$home/area/$1
  D=$project/.seamless/handoffs
  mkdir -p "$D"
  settings
}

# --- fixtures ------------------------------------------------------------------------------------

written=202612161200   # every document, unless said otherwise; "modified" is 2026-12-16
later=202612180000

doc() {
  # DIRECTORY NAME [MTIME]: a document with its text on stdin.
  mkdir -p "$1"
  cat > "$1/$2"
  touch -t "${3:-$written}" "$1/$2"
}

simple() {
  # DIRECTORY NAME [SUMMARY] [MTIME]
  printf -- '---\ntask: queue-drain\nstatus: active\nsummary: %s\n---\n' "${3:-text}" | doc "$1" "$2" "${4:-$written}"
}

simple_row() {
  # NAME [SUMMARY]
  row "$(printf '%s' "$1" | cut -c1-10)" 2026-12-16 active queue-drain '' "$1" '' '' '' '' '' "${2:-text}"
}

row() {
  # Twelve cells, joined with tabs.
  r_line=$1
  shift
  for r_cell in "$@"; do r_line=$r_line$tab$r_cell; done
  printf '%s\n' "$r_line"
}

rep() {
  # TEXT COUNT. ARGV, because awk would read escapes in a "-v" value.
  awk 'BEGIN { for (n = ARGV[2]; n > 0; n--) printf "%s", ARGV[1] }' "$1" "$2"
}

documents() { cksum "$1"/*.md 2>/dev/null; }
temporaries() { ls -A "$1" | grep -c '^[.]index[.]'; }

build() {
  # NAME DIRECTORY [EXIT CODE]: run the real builder; documents must not change, no temporary
  # file may stay, and a success must be silent.
  b_before=$(documents "$2")
  isolated "$sh" "$plugin/scripts/handoff-index.sh" "$2" > "$work/out" 2> "$work/err"
  expect "$1: exit code" "${3:-0}" "$?"
  expect "$1: stdout" '' "$(cat "$work/out")"
  [ "${3:-0}" -ne 0 ] || expect "$1: stderr" '' "$(cat "$work/err")"
  expect "$1: documents unchanged" "$b_before" "$(documents "$2")"
  [ ! -d "$2" ] || expect "$1: no temporary files" 0 "$(temporaries "$2")"
}

golden() {
  # NAME DIRECTORY: build and compare with the rows in $work/rows.
  build "$1" "$2"
  { printf '%s\n' "$header"; cat "$work/rows"; } > "$work/golden"
  same_file "$1: bytes" "$work/golden" "$2/index.tsv"
}

one_row() {
  # NAME ROW: the document is $B/2026-12-15-b.md, alone in its directory.
  printf '%s\n' "$2" > "$work/rows"
  golden "$1" "$B"
}

# --- 1. builder: grammar -------------------------------------------------------------------------

test_grammar() {
  new_project grammar
  : > "$work/rows"
  golden "empty directory" "$D"
  build "missing directory" "$project/sub/.seamless/handoffs" 3
  that_not "missing directory is not created" [ -e "$project/sub" ]

  awk '{ printf "%s\r\n", $0 }' <<'EOF' | doc "$D" 2026-12-15-queue-drain.md
---
task: 'queue-drain'
ticket: "AB-7"
date: 2026-12-15
started: 2026-12-14
status: active # daily
previous: 2026-12-14-queue-drain.md
related: [retry-metrics, 'alerts']
tags:
  - "a,b"
  - 'worker''s'
summary: "Keep #1\tline\npath\\end"
---
# Ignore me
status: done
EOF
  doc "$D" 2026-12-14-queue-drain.md <<'EOF'
---
status: frozen
next: 2026-12-15-queue-drain.md
---
# First day
EOF
  {
    row 2026-12-15 2026-12-16 active queue-drain AB-7 2026-12-15-queue-drain.md 2026-12-14-queue-drain.md '' \
      retry-metrics,alerts 2026-12-14 'a\,b,worker'\''s' 'Keep #1\tline\npath\\end'
    row 2026-12-14 2026-12-16 frozen '' '' 2026-12-14-queue-drain.md '' 2026-12-15-queue-drain.md '' '' '' 'First day'
  } > "$work/rows"
  golden "metadata contract" "$D"

  new_project grammar-more
  doc "$D" 2026-12-11-swapped.md <<'EOF'
---
related:
  - retry-metrics # why
  - "alerts"
tags: ["a,b", 'worker''s', "c#d", plain ]  # note
next: 2026-12-31-gone.md
summary: Merged PR #42; tests passed
task: fix #7 now
unknown:
  - status: done
---
EOF
  doc "$D" 2026-12-10-malformed.md <<'EOF'
---
date: 12/10/2026
started: yesterday
status: paused
ticket: "AB-7
tags: ["a, b]
related: []
summary: 'It''s "fine" \n'
---
EOF
  # Literal tabs and backslashes, and an escape the contract does not know.
  printf -- '---\nsummary: a%sb \\n c:\\temp\ntask: "x \\d"\n---\n' "$tab" | doc "$D" 2026-12-09-a.md
  printf '# Plain heading\n' | doc "$D" 2026-12-09-b.md
  printf 'text only\n' | doc "$D" 2026-12-08-AB-9-plain.md
  doc "$D" handoff-old-2026-12-01.md <<'EOF'
```sh
# fake
```
~~~
# fake too
~~~
# Real
EOF
  : | doc "$D" unknown.md
  : | doc "$D" "$(printf 'a b\\c\td é.md')"
  # An unclosed block: the key on line 40 counts, line 41 belongs to nothing, the body follows.
  { echo ---; awk 'BEGIN { for (i = 2; i < 40; i++) print "x" i ": y" }'
    printf 'task: forty\nticket: forty-one\n# Body heading\nstatus: done\n'; } | doc "$D" 2026-12-07-unclosed.md
  printf -- '---\nstatus: active\n---\n# Early\nnext: 2026-12-31-gone.md\n---\n' | doc "$D" 2026-12-06-early.md
  { echo ---; awk 'BEGIN { for (i = 2; i < 38; i++) print "x" i ": y" }'
    printf 'status: active\n---\n# Long block\n'; } | doc "$D" 2026-12-05-long.md
  # Not documents of this directory.
  simple "$D/nested" 2026-12-04-nested.md
  mkdir "$D/directory.md"
  ln -s 2026-12-09-a.md "$D/2026-12-03-link.md"
  simple "$D" .2026-12-02-hidden.md
  simple "$D" 2026-12-02-note.txt
  {
    row 2026-12-11 2026-12-16 '' 'fix #7 now' '' 2026-12-11-swapped.md '' 2026-12-31-gone.md \
      retry-metrics,alerts '' 'a\,b,worker'\''s,c#d,plain' 'Merged PR #42; tests passed'
    row 2026-12-10 2026-12-16 '' '' '' 2026-12-10-malformed.md '' '' '' '' '' 'It'\''s "fine" \\n'
    row 2026-12-09 2026-12-16 '' 'x \\d' '' 2026-12-09-a.md '' '' '' '' '' 'a\tb \\n c:\\temp'
    row 2026-12-09 2026-12-16 '' '' '' 2026-12-09-b.md '' '' '' '' '' 'Plain heading'
    row 2026-12-08 2026-12-16 '' '' '' 2026-12-08-AB-9-plain.md '' '' '' '' '' ''
    row 2026-12-07 2026-12-16 '' forty '' 2026-12-07-unclosed.md '' '' '' '' '' 'Body heading'
    row 2026-12-06 2026-12-16 active '' '' 2026-12-06-early.md '' '' '' '' '' Early
    row 2026-12-05 2026-12-16 active '' '' 2026-12-05-long.md '' '' '' '' '' 'Long block'
    row 2026-12-01 2026-12-16 '' '' '' handoff-old-2026-12-01.md '' '' '' '' '' Real
    row '' 2026-12-16 '' '' '' 'a b\\c\td é.md' '' '' '' '' '' ''
    row '' 2026-12-16 '' '' '' unknown.md '' '' '' '' '' ''
  } > "$work/rows"
  golden "grammar" "$D"

  # Freezing the 39-line block moves its closing fence to line 40; "next" is still read.
  awk 'NR == 39 { print "next: 2026-12-06-early.md" } { print }' "$D/2026-12-05-long.md" > "$work/long"
  doc "$D" 2026-12-05-long.md < "$work/long"
  awk -F "$tab" -v OFS="$tab" '$6 == "2026-12-05-long.md" { $8 = "2026-12-06-early.md" } { print }' \
    "$work/rows" > "$work/rows.next"
  mv "$work/rows.next" "$work/rows"
  golden "closing fence on line 40" "$D"

  # The sentence lists come last and may carry the block past line 40; every key above them counts.
  new_project grammar-lists
  lists=$(awk 'BEGIN {
    n = split("subject need work setting finding decision", label, " ")
    for (i = 1; i <= n; i++) {
      print label[i] ":"
      for (j = 1; j <= 8; j++) print "  - Sentence " j " of " label[i] ": a # b, status: active."
    }
  }')
  printf -- '---\ntask: refund-retries\ndate: 2026-12-15\nstatus: dropped\nstanding: true\nprevious: 2026-12-14-refund-retries.md\nnext: 2026-12-16-refund-retries.md\nsummary: Dropped: the provider retries\ntags: [refunds]\n%s\n---\n# Heading\n' \
    "$lists" | doc "$D" 2026-12-15-refund-retries.md
  printf -- '---\ndate: 2026-12-14\nstatus: done\n%s\n---\n# Heading after the lists\n' \
    "$lists" | doc "$D" 2026-12-14-no-summary.md
  that "lists reach past line 40" [ "$(awk 'NR > 1 && $0 == "---" { print NR; exit }' "$D/2026-12-14-no-summary.md")" -gt 40 ]
  {
    row 2026-12-15 2026-12-16 dropped refund-retries '' 2026-12-15-refund-retries.md 2026-12-14-refund-retries.md \
      2026-12-16-refund-retries.md '' '' refunds 'Dropped: the provider retries'
    row 2026-12-14 2026-12-16 'done' '' '' 2026-12-14-no-summary.md '' '' '' '' '' 'Heading after the lists'
  } > "$work/rows"
  golden "sentence lists" "$D"
}

test_values() {
  # Values real documents hold although the contract does not ask for them.
  new_project values
  doc "$D" 2026-11-30-timestamp.md <<'EOF'
---
date: 2026-11-16T21:20:00Z
started: "2026-11-15 08:05"
---
EOF
  doc "$D" 2026-11-30-zones.md <<'EOF'
---
date: '2026-11-14 21:20:00.5 +02:00' # local time
started: 2026-11-13t09:00-0330
---
EOF
  doc "$D" 2026-11-12-not-a-date.md <<'EOF'
---
date: 2026-11-11 evening
started: 2026-11-11T
---
EOF
  doc "$D" 2026-11-10-nulls.md <<'EOF'
---
task: null
ticket: null
status: ~
started: ~
previous: ~ # the first day
next: null
related: [null, retry-metrics, ~, "null"]
tags:
  - null
  - ~ # nothing
  - '~'
  - nullable
summary: ~
---
# Heading instead
EOF
  # Every unindented line but a blank one and a comment ends a list.
  doc "$D" 2026-11-09-lists.md <<'EOF'
---
tags:
  - one
# a comment

  - two
follow up:
  - not a tag
related:
  - alerts
"key_points":
  - not-a-task
summary: text
---
EOF
  {
    row 2026-11-16 2026-12-16 '' '' '' 2026-11-30-timestamp.md '' '' '' 2026-11-15 '' ''
    row 2026-11-14 2026-12-16 '' '' '' 2026-11-30-zones.md '' '' '' 2026-11-13 '' ''
    row 2026-11-12 2026-12-16 '' '' '' 2026-11-12-not-a-date.md '' '' '' '' '' ''
    row 2026-11-10 2026-12-16 '' '' '' 2026-11-10-nulls.md '' '' 'retry-metrics,null' '' '~,nullable' 'Heading instead'
    row 2026-11-09 2026-12-16 '' '' '' 2026-11-09-lists.md '' '' alerts '' one,two text
  } > "$work/rows"
  golden "timestamps, nulls and the end of a list" "$D"
}

# --- 2. builder: batches, row budget -------------------------------------------------------------

test_batches() {
  new_project batches
  : > "$work/rows.up"
  i=0
  while [ "$i" -lt 130 ]; do
    i=$(( i + 1 ))
    month=$(( (i - 1) / 28 + 1 ))
    day=$(( (i - 1) % 28 + 1 ))
    [ "$day" -gt 9 ] || day=0$day
    day=2026-0$month-$day
    name=$day-task-$i.md
    case $i in
      65|129)
        : > "$D/$name"
        row "$day" 2026-12-16 '' '' '' "$name" '' '' '' '' '' '' ;;
      64|128)
        printf -- '---\ntask: task-%s\ntags:\n  - block\n  - "%s"\nrelated: [other]\nsummary: S %s\n---\n' $i $i $i > "$D/$name"
        row "$day" 2026-12-16 '' task-$i '' "$name" '' '' other '' "block,$i" "S $i" ;;
      *)
        printf -- '---\ntask: task-%s\nstatus: done\ntags: [flow, "%s"]\n---\n# H %s\n' $i $i $i > "$D/$name"
        row "$day" 2026-12-16 'done' task-$i '' "$name" '' '' '' '' "flow,$i" "H $i" ;;
    esac >> "$work/rows.up"
  done
  touch -t "$written" "$D"/*.md
  awk '{ line[NR] = $0 } END { for (i = NR; i > 0; i--) print line[i] }' "$work/rows.up" > "$work/rows"
  golden "130 documents in three batches" "$D"
}

b_doc() {
  # SUMMARY [MORE METADATA LINES]
  { printf -- '---\n'; [ -z "${2:-}" ] || printf '%s\n' "$2"; printf 'summary: %s\n---\n' "$1"; } | doc "$B" 2026-12-15-b.md
}

b_row() {
  # SUMMARY [RELATED] [TAGS] [TICKET]
  row 2026-12-15 2026-12-16 '' '' "${4:-}" 2026-12-15-b.md '' '' "${2:-}" '' "${3:-}" "$1"
}

test_budget() {
  new_project budget
  B=$D
  # With no other metadata the cells and tabs before the summary take 46 characters: 454 are left.
  s="aaaa $(rep x 449)"
  b_doc "$s"; one_row "row of 500 characters is kept" "$(b_row "$s")"
  expect "row of 500 characters: length" 500 "$(awk 'NR == 2 { print length($0) }' "$B/index.tsv")"
  b_doc "${s}x"; one_row "row of 501 characters is cut" "$(b_row 'aaaa…')"
  b_doc "$(rep x 453) $(rep y 10)"; one_row "cut that fills the row exactly" "$(b_row "$(rep x 453)…")"
  b_doc "$(rep x 454) $(rep y 10)"; one_row "no space early enough" "$(b_row …)"
  b_doc "$(rep я 453) $(rep ю 10)"; one_row "characters are counted, not bytes" "$(b_row "$(rep я 453)…")"
  s=$(rep 'п’ять ' 74)
  b_doc "${s}п’ять ніч"; one_row "Cyrillic row that fits" "$(b_row "${s}п’ять ніч")"
  b_doc "${s}п’ять кінець"; one_row "Cyrillic row that is cut" "$(b_row "${s}п’ять…")"
  b_doc "$(rep x 20000)"; one_row "20,000 characters without a space" "$(b_row …)"
  b_doc "$(rep 'abcdefghi ' 1999)needle"; one_row "20,000 characters" "$(b_row "$(rep 'abcdefghi ' 44)abcdefghi…")"
  that_not "a word past the cut is not in the index" grep -q needle "$B/index.tsv"
  that "a word past the cut is in the document" grep -q needle "$B/2026-12-15-b.md"
  # Every backslash becomes two characters before the budget is applied.
  b_doc "$(rep '\' 226)x tail"; one_row "escapes count as written" "$(b_row "$(rep '\\' 226)x…")"
  b_doc "$(rep '\' 227) tail"; one_row "an escape is never split" "$(b_row …)"

  # Lists: 454 characters less the tags cell must leave 120 for the summary.
  x100=$(rep x 100); y100=$(rep y 100); z132=$(rep z 132)
  b_doc short "tags: [$x100, $y100, $z132]"
  one_row "120 characters left: all tags stay" "$(b_row short '' "$x100,$y100,$z132")"
  b_doc short "tags: [$x100, $y100, ${z132}z]"
  one_row "119 characters left: the last tag goes" "$(b_row short '' "$x100,$y100")"
  x208=$(rep x 208); y208=$(rep y 208); z208=$(rep z 208)
  b_doc short "tags: [$x208, $y208, $z208]"
  one_row "626 characters of tags" "$(b_row short '' "$x208")"
  r300=$(rep r 300)
  b_doc short "related: [$r300, $x100]${nl}tags: [a, b]"
  one_row "related entries go after all tags" "$(b_row short "$r300")"
  b_doc short "related: [$x100, $y100]${nl}tags: ['a,b', $x100, $y100]"
  one_row "related stays while tags are enough" "$(b_row short "$x100,$y100" 'a\,b,'"$x100")"
  t600=$(rep t 600)
  b_doc "two words" "ticket: $t600${nl}related: [r]${nl}tags: [a]"
  one_row "other cells over the budget: one row, not shortened" "$(b_row … '' '' "$t600")"
}

# --- 3. builder: targets and failures ------------------------------------------------------------

keeps() {
  # NAME EXIT CODE: the builder fails and index.tsv keeps its bytes.
  cp "$D/index.tsv" "$work/kept"
  build "$1" "$D" "$2"
  same_file "$1: index kept" "$work/kept" "$D/index.tsv"
}

test_targets() {
  new_project targets
  simple "$D" 2026-12-15-one.md
  printf 'my own notes\n' > "$D/index.tsv"
  keeps "file with another header" 3
  printf '%s \n' "$header" > "$D/index.tsv"
  keeps "file with nearly the header" 3
  : > "$D/index.tsv"
  keeps "empty file" 3
  rm -f "$D/index.tsv"
  printf '%s\n' "$header" > "$project/elsewhere.tsv"
  ln -s ../../elsewhere.tsv "$D/index.tsv"
  keeps "symlink" 3
  that "symlink stays" [ -L "$D/index.tsv" ]
  rm -f "$D/index.tsv"
  ln -s nowhere "$D/index.tsv"
  build "dangling symlink" "$D" 3
  that "dangling symlink stays" [ -L "$D/index.tsv" ]
  that_not "target of a dangling symlink is not created" [ -e "$D/nowhere" ]
  rm -f "$D/index.tsv"
  mkdir "$D/index.tsv"
  build "directory" "$D" 3
  that "directory stays" [ -d "$D/index.tsv" ]
  rmdir "$D/index.tsv"

  build "relative argument" .seamless/handoffs 2
  build "argument with a trailing slash" "$D/" 2
  mkdir -p "$project/handoffs"
  build "directory out of scope" "$project/handoffs" 3
  that_not "directory out of scope gets no index" [ -e "$project/handoffs/index.tsv" ]

  build "before the failures" "$D"
  simple "$D" 2026-12-16-two.md
  double fail-sort sort <<'EOF'
exit 2
EOF
  double fail-mv mv <<'EOF'
exit 1
EOF
  # The builder first probes the platform with one file of its own; that call must work.
  double short-stat stat <<'EOF'
case "$*" in *.md) stat "$@" | sed '$d' ;; *) exec stat "$@" ;; esac
EOF
  # The signal arrives while the builder waits for this command, which then succeeds.
  double term-sort sort <<'EOF'
kill -TERM "$PPID"
exec sort "$@"
EOF
  e_path=$work/bin:$work/fail-sort:$PATH; keeps "failed sort" 6
  e_path=$work/bin:$work/fail-mv:$PATH; keeps "failed rename" 7
  e_path=$work/bin:$work/short-stat:$PATH; keeps "stat without a line for every document" 5
  # Work files stay out of the handoff directory: on a directory shared with a container, a file
  # that several processes rewrite in turn can come back damaged. None may be left behind.
  double term-sort mktemp <<EOF
made=\$(mktemp "\$@") || exit
printf '%s\n' "\$made" | tee -a '$work/made'
EOF
  : > "$work/made"
  e_path=$work/bin:$work/term-sort:$PATH; keeps "TERM during a build" 143
  expect "TERM during a build: work files" 3 "$(wc -l < "$work/made" | tr -d ' ')"
  expect "TERM during a build: made in the handoff directory" 1 "$(grep -cF "$D/" "$work/made")"
  expect "TERM during a build: left anywhere" '' \
    "$(while IFS= read -r made; do [ ! -e "$made" ] || printf '%s\n' "$made"; done < "$work/made")"
  settings
  chmod 000 "$D/2026-12-15-one.md"
  if [ -r "$D/2026-12-15-one.md" ]; then
    skip "unreadable document: this user can read any file"
    chmod 600 "$D/2026-12-15-one.md"
  else
    cp "$D/index.tsv" "$work/kept"
    isolated "$sh" "$plugin/scripts/handoff-index.sh" "$D" >/dev/null 2>&1
    expect "unreadable document: exit code" 5 "$?"
    same_file "unreadable document: index kept" "$work/kept" "$D/index.tsv"
    expect "unreadable document: no temporary files" 0 "$(temporaries "$D")"
    chmod 600 "$D/2026-12-15-one.md"
  fi
}

test_publication() {
  new_project publication
  simple "$D" 2026-12-15-one.md
  simple "$D" 2026-12-14-two.md
  build "first build" "$D"
  expect "the index is readable by its owner only" '-rw-------' "$(ls -l "$D/index.tsv" | cut -c1-10)"
  cp "$D/index.tsv" "$work/first"
  : > "$work/reference"
  touch -t 202612170000 "$work/reference"
  for i in 1 2; do
    touch -t 202612160000 "$D/index.tsv"
    build "rebuild $i" "$D"
    same_file "rebuild $i: same bytes" "$work/first" "$D/index.tsv"
    that "rebuild $i: published although no byte changed" [ "$D/index.tsv" -nt "$work/reference" ]
  done

  # Two builders at once: every state a reader can see is a complete index.
  for i in 1 2; do
    ( n=0
      while [ $n -lt 12 ]; do
        n=$(( n + 1 ))
        isolated "$sh" "$plugin/scripts/handoff-index.sh" "$D" >/dev/null 2>&1 || echo failed >> "$work/race"
      done
      echo finished >> "$work/finished" ) &
  done
  torn=0
  reads=0
  while [ "$(wc -l < "$work/finished" 2>/dev/null || echo 0)" -lt 2 ]; do
    reads=$(( reads + 1 ))
    cmp -s "$work/first" "$D/index.tsv" || torn=$(( torn + 1 ))
  done 2>/dev/null
  wait
  that "two builders: the index was read meanwhile" [ "$reads" -gt 0 ]
  expect "two builders: incomplete reads" 0 "$torn"
  that_not "two builders: none failed" [ -e "$work/race" ]
  expect "two builders: no temporary files" 0 "$(temporaries "$D")"
}

# --- hooks ---------------------------------------------------------------------------------------

json_text() {
  # The body of a JSON string.
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e "s/$tab/\\\\t/g" \
    | awk 'NR > 1 { printf "\\n" } { printf "%s", $0 }'
}

field() {
  # Field $1 (additionalContext or systemMessage) of the hook output in $work/out.
  if [ "$have_jq" -eq 1 ]; then
    jq -r "if .$1? then .$1 else .hookSpecificOutput.$1 end" "$work/out"
  else
    case "$1" in
      systemMessage) sed 's/^{"systemMessage":"//; s/","hookSpecificOutput":{.*//' "$work/out" ;;
      *) sed 's/.*,"additionalContext":"//; s/"}}$//' "$work/out" ;;
    esac | awk '{
      while (i = index($0, "\\")) {
        c = substr($0, i + 1, 1)
        printf "%s%s", substr($0, 1, i - 1), c == "n" ? "\n" : c == "t" ? "\t" : c
        $0 = substr($0, i + 2)
      }
      print
    }'
  fi
}

start_with() {
  # HOOK SOURCE [SESSION ID]: run a SessionStart hook; its texts go to $work/context and /message.
  : > "$builds"
  : > "$finds"
  s_id=${3:-session-1}
  printf '{"session_id":"%s","transcript_path":"%s","cwd":"%s","hook_event_name":"SessionStart","source":"%s"}\n' \
    "$s_id" "$home/.claude/projects/p/$s_id.jsonl" "$(json_text "$project")" "$2" > "$work/input"
  isolated "$sh" "$1" "$data" < "$work/input" > "$work/out" 2> "$work/err"
  expect "$2: exit code" 0 "$?"
  expect "$2: stderr" '' "$(cat "$work/err")"
  field additionalContext > "$work/context"
  field systemMessage > "$work/message"
}

start() { start_with "$work/counted/scripts/session-start-context.sh" "$@"; }

built() {
  # NAME [DIRECTORY...]: exactly these directories were built, each once.
  b_name=$1
  shift
  for b_dir in "$@"; do printf '%s\n' "$b_dir"; done | env LC_ALL=C sort > "$work/want"
  env LC_ALL=C sort "$builds" > "$work/got"
  same_file "$b_name: builds" "$work/want" "$work/got"
}

lists() {
  # NAME DIRECTORY [FILE...]: the index in the directory names these files, in this order.
  l_name=$1
  l_dir=$2
  shift 2
  { echo file; for l_file in "$@"; do printf '%s\n' "$l_file"; done; } > "$work/want"
  cut -f6 "$l_dir/index.tsv" > "$work/got" 2>/dev/null
  same_file "$l_name: listed files" "$work/want" "$work/got"
}

location_pointer() {
  printf '%s\n' "Handoff index: $1/index.tsv ($columns; listed handoff directories keep their own index.tsv where one could be built)"
}

pointer() {
  # NAME EXPECTED LINE (empty: none)
  expect "$1: pointer" "$2" "$(grep 'Handoff index: ' "$work/context")"
}

test_freshness() {
  for source in startup clear resume compact; do
    new_project "fresh-$source"
    simple "$D" 2026-12-15-one.md
    here=$(location_pointer "$D")
    start $source; built "$source, no index" "$D"; pointer "$source, no index" "$here"
    lists "$source, no index" "$D" 2026-12-15-one.md
    start $source; built "$source, current"; pointer "$source, current" "$here"

    touch -t 202612170000 "$D/index.tsv"
    simple "$D" 2026-12-15-one.md newer "$later"
    start $source; built "$source, newer document" "$D"; pointer "$source, newer document" "$here"
    start $source; built "$source, after the repair"

    simple "$D" 2026-12-14-two.md text 202601010000
    start $source; built "$source, old file added" "$D"
    lists "$source, old file added" "$D" 2026-12-15-one.md 2026-12-14-two.md
    rm -f "$D/2026-12-15-one.md"
    start $source; built "$source, file removed" "$D"
    lists "$source, file removed" "$D" 2026-12-14-two.md
    ( cd "$D" && mv 2026-12-14-two.md 2026-12-13-three.md )
    start $source; built "$source, file renamed" "$D"
    lists "$source, file renamed" "$D" 2026-12-13-three.md

    # The one change a start cannot see: another text under the same name and mtime.
    cp "$D/index.tsv" "$work/kept"
    simple "$D" 2026-12-13-three.md changed 202601010000
    start $source; built "$source, same name and mtime"
    same_file "$source, same name and mtime: index kept" "$work/kept" "$D/index.tsv"

    printf 'my own notes\n' > "$D/index.tsv"
    cp "$D/index.tsv" "$work/kept"
    start $source; built "$source, foreign file"; pointer "$source, foreign file" ''
    same_file "$source, foreign file: kept" "$work/kept" "$D/index.tsv"
    rm -f "$D/index.tsv"

    # A document from the future costs a rebuild at each start, never the index.
    simple "$D" 2026-12-13-three.md text 203001010000
    start $source; start $source
    built "$source, future mtime" "$D"; pointer "$source, future mtime" "$here"

    # A failed build removes a stale index and says nothing about it.
    simple "$D" 2026-12-12-four.md
    : > "$work/fail-build"
    start $source; built "$source, failed build" "$D"; pointer "$source, failed build" ''
    that_not "$source, failed build: stale index removed" [ -e "$D/index.tsv" ]
    rm -f "$work/fail-build"
  done

  new_project unremovable
  simple "$D" 2026-12-15-one.md
  start startup
  simple "$D" 2026-12-14-two.md
  : > "$work/fail-build"
  double fail-rm rm <<'EOF'
exit 1
EOF
  e_path=$work/bin:$work/fail-rm:$path_jq
  start startup; pointer "stale index that cannot be removed" ''
  that "stale index that cannot be removed: still there" [ -e "$D/index.tsv" ]
  rm -f "$work/fail-build"
}

test_scope() {
  # Which directories a start checks, and which line points to them.
  new_project scope
  nested=$project/sub/.seamless/handoffs
  above=$home/area/.seamless/handoffs
  for dir in "$D" "$nested" "$above" "$project/node_modules/x/.seamless/handoffs" \
    "$project/.worktrees/x/.seamless/handoffs" "$project/handoffs"; do
    simple "$dir" 2026-12-15-one.md
  done
  reset() { find "$home/area" "$work/sandbox" -name index.tsv -type f -exec rm -f {} + 2>/dev/null; }
  here=$(location_pointer "$D")
  generic="Handoff index: index.tsv in listed handoff directories where one could be built ($columns)"
  for source in startup clear; do
    reset
    start $source; built "$source, all listed directories" "$D" "$nested" "$above"
    pointer "$source, all listed directories" "$here"
    start $source; built "$source, all current"; pointer "$source, all current" "$here"
    e_ancestors=0
    reset
    start $source; built "$source, no ancestors" "$D" "$nested"
    settings
    printf 'my own notes\n' > "$D/index.tsv"
    start $source; built "$source, foreign file in the location" "$above"
    pointer "$source, foreign file in the location" "$generic"
    rm -f "$nested/index.tsv" "$above/index.tsv"
    printf 'x\n' > "$nested/index.tsv"
    printf 'x\n' > "$above/index.tsv"
    start $source; built "$source, foreign files only"; pointer "$source, foreign files only" ''
  done

  # Without a usable index in the location, only a directory with documents earns the pointer.
  new_project empty-directories
  rmdir "$D"
  empty=$project/empty/.seamless/handoffs
  full=$project/full/.seamless/handoffs
  mkdir -p "$empty"
  e_ancestors=0
  for source in startup clear; do
    rm -f "$empty/index.tsv"
    start $source; built "$source, an empty directory only" "$empty"
    pointer "$source, an empty directory only" ''
    simple "$full" 2026-12-15-one.md
    start $source; built "$source, documents elsewhere" "$full"
    pointer "$source, documents elsewhere" "$generic"
    printf 'my own notes\n' > "$full/index.tsv"
    start $source; built "$source, foreign file beside an empty directory"
    pointer "$source, foreign file beside an empty directory" ''
    rm -rf "$full"
  done
  rm -rf "$empty"
  project=$home/area/scope
  D=$project/.seamless/handoffs
  here=$(location_pointer "$D")
  settings
  : > "$work/no-walk"
  for source in resume compact; do
    reset
    start $source; built "$source, location only" "$D"; pointer "$source, location only" "$here"
    expect "$source: no discovery walk" '' "$(cat "$finds")"
  done
  rm -f "$work/no-walk"

  mkdir -p "$home/notes/ho"
  simple "$home/notes/ho" 2026-12-15-one.md
  here=$(location_pointer "$home/notes/ho")
  for e_override in '~/notes/ho' "$home/notes/ho" '../../notes/a/..//ho/./'; do
    for source in startup resume; do
      reset; rm -f "$home/notes/ho/index.tsv"
      start $source; built "$source, override $e_override" "$home/notes/ho"
      pointer "$source, override $e_override" "$here"
    done
  done
  settings

  e_sandbox=$work/sandbox
  mkdir -p "$e_sandbox/workspace/handoffs"
  reset
  start startup
  built "sandbox" "$e_sandbox/workspace/handoffs" "$D" "$nested" "$above"
  pointer "sandbox" "$(location_pointer "$e_sandbox/workspace/handoffs")"
  lists "sandbox: header only" "$e_sandbox/workspace/handoffs"
  settings
  rm -rf "$above"
}

context() {
  # HEAD POINTER REST: the whole expected context of a startup without a predecessor.
  cat <<EOF
[seamless] New session. What is on record for this project at start:
Startup directory: $project
Handoff location: $D (seamless:save writes new handoff documents here)
Handoff search: $D, .seamless/handoffs in the descendants of $project, and in its ancestors below \$HOME.
Previous session: none. A new session has no predecessor on record; the chain links sessions only through /clear and resume. Other sessions may be running in this directory, and none of them is this session's past.
$1
Standing rule: keep a living handoff. Before any work, invoke the seamless:save skill once if not already loaded in this session. Follow its rules on when to write; loading them is not an update.
EOF
}

start_golden() {
  # SOURCE: a start whose texts are compared as a whole. Where jq is missing, the sentences about
  # that are taken out first; they have checks of their own.
  start "$1"
  [ "$have_jq" -eq 0 ] || return 0
  grep -vF "$no_jq_notice" "$work/context" > "$work/context.new"
  mv -f "$work/context.new" "$work/context"
  sed 's/ jq is not installed: .*//' "$work/message" > "$work/message.new"
  mv -f "$work/message.new" "$work/message"
}

test_context() {
  new_project context
  none="Handoff documents: none found under the startup directory or its ancestors.
Now: if the user continues earlier work, use the lines above to form a hypothesis and confirm it with one precise question."
  rmdir "$D"
  context "$none" > "$work/golden"
  start_golden startup
  same_file "context without a handoff directory" "$work/golden" "$work/context"
  expect "message without a handoff directory" \
    "seamless: new session, no predecessor, no handoff documents. Send any message to continue." "$(cat "$work/message")"
  that_not "a start creates no handoff directory" [ -e "$D" ]

  mkdir "$D"
  context "$(location_pointer "$D")$nl$none" > "$work/golden"
  start_golden startup
  same_file "context with an empty handoff directory" "$work/golden" "$work/context"

  simple "$D" 2026-12-15-one.md
  simple "$project/sub/.seamless/handoffs" 2026-12-14-two.md
  context "Handoff documents (newest per directory, absolute paths):
  $D/2026-12-15-one.md (modified 2026-12-16 12:00; 1 file(s) in this directory)
  $project/sub/.seamless/handoffs/2026-12-14-two.md (modified 2026-12-16 12:00; 1 file(s) in this directory)
$(location_pointer "$D")
Now: this session has no predecessor on record, so none of the documents listed is known to be this session's, and other sessions may be working on them. Do not restore one on your own: if the user refers to earlier work, ask which document applies and restore only that one with the seamless:restore skill." > "$work/golden"
  start_golden startup
  same_file "context with two directories" "$work/golden" "$work/context"
  expect "message with two directories" \
    "seamless: new session, no predecessor, 2 handoff directories listed. Send any message to continue." "$(cat "$work/message")"

  { cat <<EOF
[seamless] Before any further work, invoke the seamless:save skill once to load its rules on when to write.
Handoff location: $D (seamless:save writes new handoff documents here)
Handoff search: $D, .seamless/handoffs in the descendants of $project, and in its ancestors below \$HOME.
EOF
    location_pointer "$D"; } > "$work/golden"
  start_golden compact
  same_file "context of a compaction" "$work/golden" "$work/context"

  # Without jq the limited refresh is disclosed, with and without a predecessor.
  mkdir -p "$home/.claude/projects/p" "$data/chain"
  printf '{"type":"user","message":{"role":"user","content":"hi"}}\n' > "$home/.claude/projects/p/session-0.jsonl"
  : > "$data/chain/session-0=session-1"
  for id in session-1 session-9; do
    for source in startup clear resume compact; do
      e_path=$path_nojq
      start $source $id
      expect "$source $id without jq: notice in the context" 1 "$(grep -cF "$no_jq_notice" "$work/context")"
      expect "$source $id without jq: notice in the message" 1 "$(grep -cF "$no_jq_notice" "$work/message")"
      that_not "$source $id without jq: no blanket assurance" grep -q 'Everything else about this plugin works' "$work/context"
      pointer "$source $id without jq" "$(location_pointer "$D")"
      settings
      [ "$have_jq" -eq 1 ] || continue
      start $source $id
      expect "$source $id with jq: no notice" 0 "$(cat "$work/context" "$work/message" | grep -cF 'Without jq')"
    done
  done
  rm -f "$data/chain/session-0=session-1"
}

test_baseline() {
  if [ -z "${BASELINE_HOOK:-}" ]; then
    skip "comparison with an older SessionStart hook: BASELINE_HOOK is not set"
    return 0
  fi
  chain=$data/chain/session-0=session-1
  for tree in none empty documents override; do
    new_project "baseline-$tree"
    case $tree in
      none) rmdir "$D" ;;
      documents)
        simple "$D" 2026-12-15-one.md
        simple "$D" 2026-12-01-reset.md
        simple "$project/a/.seamless/handoffs" 2026-12-14-two.md
        simple "$project/.claude/handoffs" 2026-12-13-old.md ;;
      override) e_override='~/notes/ho' ;;
    esac
    for source in startup clear resume compact; do
      for id in session-1 session-9; do
        for e_path in "$path_jq" "$path_nojq"; do
          name="baseline $tree $source $id"
          [ "$e_path" = "$path_jq" ] || name="$name without jq"
          mkdir -p "$data/chain"; : > "$chain"
          start_with "$BASELINE_HOOK" $source $id
          sed 's/ Everything else about this plugin works[.]//' "$work/context" > "$work/context.old"
          cp "$work/message" "$work/message.old"
          mkdir -p "$data/chain"; : > "$chain"
          start $source $id
          grep -v -e '^Handoff index: ' "$work/context" | grep -vF "$no_jq_notice" > "$work/context.new"
          sed "s/ $no_jq_notice//" "$work/message" > "$work/message.new"
          same_file "$name: context" "$work/context.old" "$work/context.new"
          same_file "$name: message" "$work/message.old" "$work/message.new"
        done
      done
    done
  done
  rm -f "$chain"
}

# --- PostToolUse ---------------------------------------------------------------------------------

event_name=PostToolUse

payload() {
  # TOOL VALUE [TEXT]: an event as Claude Code sends it. VALUE is the file path or the command,
  # TEXT the content that is written. Only a PostToolUse event has a response.
  p_value=$(json_text "$2")
  p_text=$(json_text "${3:-first line${nl}second line}")
  case "$1" in
    Bash)
      p_input="{\"command\":\"$p_value\",\"description\":\"Run a command\"}"
      p_response='{"stdout":"","stderr":"","interrupted":false,"isImage":false}' ;;
    Write)
      p_input="{\"file_path\":\"$p_value\",\"content\":\"$p_text\"}"
      p_response="{\"type\":\"create\",\"filePath\":\"$p_value\",\"content\":\"$p_text\",\"structuredPatch\":[]}" ;;
    Edit)
      p_input="{\"file_path\":\"$p_value\",\"old_string\":\"old\",\"new_string\":\"$p_text\",\"replace_all\":false}"
      p_response="{\"filePath\":\"$p_value\",\"oldString\":\"old\",\"newString\":\"$p_text\",\"originalFile\":\"old\",\"structuredPatch\":[]}" ;;
    MultiEdit)
      p_input="{\"file_path\":\"$p_value\",\"edits\":[{\"old_string\":\"old\",\"new_string\":\"$p_text\"}]}"
      p_response="{\"filePath\":\"$p_value\",\"edits\":[]}" ;;
  esac
  [ "$event_name" = PostToolUse ] && p_response=",\"tool_response\":$p_response" || p_response=""
  printf '{"session_id":"session-1","transcript_path":"%s","cwd":"%s","permission_mode":"default","hook_event_name":"%s","tool_name":"%s","tool_input":%s%s,"tool_use_id":"toolu_01"}\n' \
    "$home/.claude/projects/p/session-1.jsonl" "$(json_text "$event_cwd")" "$event_name" "$1" "$p_input" "$p_response"
}

post() {
  # TOOL VALUE [TEXT]
  : > "$builds"
  : > "$finds"
  payload "$@" > "$work/input"
  isolated "$sh" "$work/counted/scripts/post-tool-index.sh" < "$work/input" > "$work/out" 2>&1
  expect "$1 $2: exit code" 0 "$?"
  expect "$1 $2: silent" '' "$(cat "$work/out")"
  expect "$1 $2: no discovery walk" '' "$(cat "$finds")"
}

test_events_jq() {
  if [ "$have_jq" -eq 0 ]; then
    skip "PostToolUse routing by tool and path: jq is not installed"
    return 0
  fi
  new_project 'events пр'
  event_cwd=$project
  simple "$D" 2026-12-15-one.md
  for tool in Write Edit MultiEdit; do
    post $tool "$D/2026-12-15-one.md"; built "$tool in the location" "$D"
    lists "$tool in the location" "$D" 2026-12-15-one.md
    post $tool "$D/2026-12-15-one.js"; built "$tool of another file type"
    post $tool "$D/.2026-12-15-one.md"; built "$tool of a hidden file"
    post $tool "$D/index.tsv"; built "$tool of the index"
    post $tool "$D/deeper/one.md"; built "$tool below the location"
    post $tool "$project/README.md"; built "$tool of unrelated Markdown"
    post $tool "$project/README.md" "see .seamless/handoffs/2026-12-15-one.md"; built "$tool that mentions a handoff"
  done
  post Edit .seamless/handoffs/2026-12-15-one.md; built "relative path" "$D"
  post Edit "$project/x/../.seamless//handoffs/./2026-12-15-one.md"; built "path that needs cleaning" "$D"

  other="$project/під проєкт/.seamless/handoffs"
  mkdir -p "$other"
  post Write "$other/a b.md"; built "directory with spaces and UTF-8" "$other"
  above=$home/area/.seamless/handoffs
  mkdir -p "$above"
  post Write "$above/a.md"; built "ancestor" "$above"
  e_ancestors=0
  post Write "$above/a.md"; built "ancestor, switched off"
  post Write "$other/a.md"; built "descendant, ancestors switched off" "$other"
  settings
  mkdir -p "$home/.seamless/handoffs"
  post Write "$home/.seamless/handoffs/a.md"; built "home directory"
  rm -rf "$home/.seamless" "$above"
  mkdir -p "$project/1/2/3/4/5/.seamless/handoffs" "$project/1/2/3/4/5/6/.seamless/handoffs"
  post Write "$project/1/2/3/4/5/.seamless/handoffs/a.md"; built "seven levels down" "$project/1/2/3/4/5/.seamless/handoffs"
  post Write "$project/1/2/3/4/5/6/.seamless/handoffs/a.md"; built "eight levels down"
  for name in .git node_modules worktrees .worktrees .terraform vendor; do
    mkdir -p "$project/$name/x/.seamless/handoffs"
    post Write "$project/$name/x/.seamless/handoffs/a.md"; built "under $name"
  done
  for dir in "$work/other/.seamless/handoffs" "$project/handoffs" "$project/.claude/handoffs" "$project-2/.seamless/handoffs"; do
    mkdir -p "$dir"
    post Write "$dir/a.md"; built "Write in $dir"
    post Bash "rm -- '$dir/a.md'"; built "Bash in $dir"
    that_not "no index in $dir" [ -e "$dir/index.tsv" ]
  done

  # Bash: the location plus each eligible directory that is named.
  new_project events-bash
  event_cwd=$project
  simple "$D" 2026-12-15-one.md
  a=$project/a/.seamless/handoffs
  b=$project/b/.seamless/handoffs
  mkdir -p "$a" "$b"
  post Bash "rm -- '.seamless/handoffs/old.md'"; built "Bash rm" "$D"
  post Bash "mv a/.seamless/handoffs/a.md b/.seamless/handoffs/b.md"; built "Bash mv" "$D" "$a" "$b"
  post Bash "mv \"$a/a.md\" '$a/b.md' $a/c.md $D/x.md"; built "Bash, repeated directories" "$D" "$a"
  post Bash "cd sub &&${nl}  mv x.md ../b/.seamless/handoffs/x.md${nl}ls"; built "Bash, relative to the event only"
  post Bash "true${nl}rm b/.seamless/handoffs/x.md"; built "Bash, second line" "$D" "$b"
  post Bash "ls .seamless/handoffs"; built "Bash, directory without a file" "$D"
  post Bash "ls other/handoffs"; built "Bash, unrelated directory"
  post Bash 'rm -- "$item"'; built "Bash, nothing recognizable"
  post Bash 'echo handoffs are great'; built "Bash, the word alone"
  post Bash 'echo "$item" handoffs'; built "Bash, a variable and the word"
  # A variable is not expanded; a path that starts with one is taken for the location.
  post Bash 'rm "$BASE"/workspace/handoffs/2026-12-15-*.md'; built "Bash, quoted variable" "$D"
  post Bash 'rm $BASE/.seamless/handoffs/one.md'; built "Bash, bare variable" "$D"
  post Bash 'mv "${BASE:?}/handoffs/a.md" b/.seamless/handoffs/b.md'; built "Bash, variable and path" "$D" "$b"
  event_cwd=$project/a
  post Bash "rm .seamless/handoffs/a.md"; built "Bash from a subdirectory" "$D" "$a"
  event_cwd=$project

  rm -f "$D/2026-12-15-one.md"
  post Bash "rm .seamless/handoffs/2026-12-15-one.md"; built "last document removed" "$D"
  lists "last document removed" "$D"
  rm -rf "$D"
  post Bash "rm -r .seamless/handoffs"; built "location removed"
  that_not "location removed: not created again" [ -e "$D" ]

  # The override is the only directory in scope, whatever it is called.
  new_project events-override
  event_cwd=$project
  notes=$home/notes/ho
  mkdir -p "$notes/sub" "$project/.claude/handoffs"
  e_override='~/notes//x/../ho/'
  post Write "$notes/a.md"; built "Write in the override" "$notes"
  post Write "$notes/sub/a.md"; built "Write below the override"
  post Write "$D/a.md"; built "Write outside the override"
  post Bash "mv '$notes/a.md' /elsewhere/"; built "Bash with the override" "$notes"
  post Bash "rm .seamless/handoffs/a.md"; built "Bash outside the override"
  post Bash 'rm "$SEAMLESS_HANDOFF_DIR/a.md"'; built "Bash, override by its variable" "$notes"
  e_override=.claude/handoffs
  post Write "$project/.claude/handoffs/a.md"; built "override in .claude" "$project/.claude/handoffs"
  settings
  e_sandbox=$work/sandbox
  mkdir -p "$e_sandbox/workspace/handoffs"
  post Write "$e_sandbox/workspace/handoffs/a.md"; built "sandbox" "$e_sandbox/workspace/handoffs"
  post Bash "rm $D/a.md"; built "sandbox and project" "$e_sandbox/workspace/handoffs" "$D"
  settings

  # Without CLAUDE_PROJECT_DIR the directory of the event is the startup directory.
  saved=$project
  project=""
  post Write "$D/a.md"; built "startup directory from the event" "$D"
  project=$saved

  : > "$builds"
  printf '{"tool_name":"Bash", handoffs' > "$work/input"
  isolated "$sh" "$work/counted/scripts/post-tool-index.sh" < "$work/input" > "$work/out" 2>&1
  expect "malformed event: exit code" 0 "$?"
  expect "malformed event: silent" '' "$(cat "$work/out")"
  built "malformed event"
}

test_events_nojq() {
  new_project events-nojq
  event_cwd=$project
  e_path=$path_nojq
  other=$project/other/.seamless/handoffs
  mkdir -p "$other"
  simple "$D" 2026-12-15-one.md
  for tool in Write Edit MultiEdit; do
    post $tool "$D/2026-12-15-one.md"; built "$tool without jq" "$D"
    post $tool "$other/a.md"; built "$tool elsewhere without jq" "$D"
    post $tool "$project/notes.txt" "rm .seamless/handoffs/a.md"; built "$tool that mentions a handoff, without jq" "$D"
    post $tool "$project/README.md"; built "unrelated $tool without jq"
  done
  post Bash "mv other/.seamless/handoffs/a.md .seamless/handoffs/"; built "Bash without jq" "$D"
  post Bash "ls other/handoffs"; built "Bash elsewhere without jq" "$D"
  post Bash "true${nl}make test"; built "unrelated Bash without jq"
  e_override=$home/notes/ho
  mkdir -p "$e_override"
  post Bash "ls $home/notes/ho"; built "override without jq" "$home/notes/ho"
  post Bash "ls $home/notes"; built "unrelated Bash with an override, without jq"
  post Bash 'rm "$SEAMLESS_HANDOFF_DIR/a.md"'; built "override by its variable, without jq" "$home/notes/ho"
  e_override=""
  rm -rf "$D"
  post Write "$D/a.md"; built "missing location without jq"
  that_not "missing location is not created" [ -e "$D" ]
}

test_repair() {
  # What an event leaves behind, and what the next start finds.
  for e_path in "$path_jq" "$path_nojq"; do
    [ "$have_jq" -eq 1 ] || [ "$e_path" = "$path_nojq" ] || continue
    chosen=$e_path
    how="with jq"
    [ "$e_path" = "$path_jq" ] || how="without jq"
    new_project "repair $how"
    e_path=$chosen
    event_cwd=$project
    simple "$D" 2026-12-15-one.md
    start startup
    cp "$D/index.tsv" "$work/kept"

    # An edit of the body: the same row, and an index that is current again.
    touch -t 202612170000 "$D/index.tsv"
    printf 'more text\n' >> "$D/2026-12-15-one.md"
    touch -t "$written" "$D/2026-12-15-one.md"
    post Edit "$D/2026-12-15-one.md"; built "body edit $how" "$D"
    same_file "body edit $how: same bytes" "$work/kept" "$D/index.tsv"
    touch "$D/2026-12-15-one.md"
    post Edit "$D/2026-12-15-one.md"
    that_not "body edit $how: index not older than the document" [ "$D/2026-12-15-one.md" -nt "$D/index.tsv" ]
    start startup; built "start after a body edit $how"; pointer "start after a body edit $how" "$(location_pointer "$D")"
    touch -t 202612170000 "$D/index.tsv"
    start startup; built "start after an edit without an event $how" "$D"
    start startup; built "second start after it $how"

    # New text under the same mtime: only a targeted write repairs it.
    simple "$D" 2026-12-15-one.md
    start startup
    simple "$D" 2026-12-15-one.md rewritten
    start startup; built "unseen change $how"
    that_not "unseen change $how: the index still has the old text" grep -q rewritten "$D/index.tsv"
    post Write "$D/2026-12-15-one.md"
    { printf '%s\n' "$header"; simple_row 2026-12-15-one.md rewritten; } > "$work/golden"
    same_file "unseen change $how: repaired by a write" "$work/golden" "$D/index.tsv"

    # A failed build keeps a current index and removes a stale one.
    : > "$work/fail-build"
    post Write "$D/2026-12-15-one.md"; built "failed build $how" "$D"
    same_file "failed build $how: current index kept" "$work/golden" "$D/index.tsv"
    simple "$D" 2026-12-14-two.md
    post Write "$D/2026-12-14-two.md"
    that_not "failed build $how: stale index removed" [ -e "$D/index.tsv" ]
    printf 'my own notes\n' > "$D/index.tsv"
    post Write "$D/2026-12-14-two.md"
    expect "failed build $how: foreign file kept" 'my own notes' "$(cat "$D/index.tsv")"
    rm -f "$work/fail-build"
    post Write "$D/2026-12-14-two.md"
    expect "foreign file $how: kept" 'my own notes' "$(cat "$D/index.tsv")"
  done
}

# --- PreToolUse: names of new handoffs -----------------------------------------------------------

check_with() {
  # NAME SCRIPT: run a name check on the event in $work/input.
  isolated "$sh" "$2" < "$work/input" > "$work/out" 2> "$work/err"
  expect "$1: exit code" 0 "$?"
  expect "$1: stderr" '' "$(cat "$work/err")"
}

offer() {
  # NAME PATH [TEXT]: a Write that is about to happen.
  o_name=$1
  shift
  event_name=PreToolUse
  payload Write "$@" > "$work/input"
  event_name=PostToolUse
  check_with "$o_name" "$work/counted/scripts/check-handoff-name.sh"
}

silent() {
  # NAME: not one byte, not even an "allow".
  expect "$1: no output" '' "$(cat "$work/out")"
  that_not "$1: empty output" [ -s "$work/out" ]
}

accepted() { offer "$@"; silent "$1"; }

denied() {
  # NAME PATH PROBLEM [REMEDY]: exactly one JSON document with exactly this decision.
  d_reason="seamless: nothing was written. $2 would be a new handoff, but $3. A handoff is named <YYYY-MM-DD>-<TICKET>-<slug>.md, or <YYYY-MM-DD>-<slug>.md without a ticket. Repeat the Write with ${4:-a corrected name}."
  jq -nc --arg reason "$d_reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}}' > "$work/want"
  jq -c . "$work/out" > "$work/got" 2>&1
  same_file "$1: decision" "$work/want" "$work/got"
}

form='its name is not a day followed by "-" and a slug (ASCII letters, digits, ".", "_" and "-", starting with a letter or digit)'

dated() {
  # LINE...: front matter with these lines, and a body.
  printf -- '---\ntask: queue-drain\n'
  printf '%s\n' "$@"
  printf -- '---\n# Queue drain\n'
}

test_names() {
  if [ "$have_jq" -eq 0 ]; then
    skip "names of new handoffs: jq is not installed"
    return 0
  fi
  new_project 'names пр'
  event_cwd=$project
  rm -rf "$project/.seamless"

  # The first handoff of a project: the directory does not exist yet.
  for name in 2026-12-05-AB-12-queue-drain.md 2026-12-05-queue-drain.md 2026-12-05-tool-0.37.0.md \
    2026-12-05-9_a.md 2024-02-29-leap.md 2000-02-29-leap.md 2026-12-31-x.md 2026-08-09-x.md; do
    accepted "name $name" "$D/$name"
  done
  for name in queue-drain.md README.md handoff-queue-drain-2026-12-05.md 2026-12-05.md 2026-12-05-.md \
    2026-12-05--x.md 2026-12-05-.x.md 2026-12-05_x.md 2026-12-5-x.md 20261205-x.md x2026-12-05-x.md \
    '2026-12-05-two words.md' 2026-12-05-черга.md 2026-12-05-café.md '2026-12-05-"x".md' \
    "2026-12-05-x${nl}y.md" "2026-12-05-x.md${nl}y.md" "x${nl}2026-12-05-x.md"; do
    offer "name $name" "$D/$name"
    denied "name $name" "$D/$name" "$form"
  done
  for name in 2026-13-01 2026-00-10 2026-12-00 2026-12-32 2026-02-30 2026-04-31 2025-02-29 1900-02-29; do
    offer "day $name" "$D/$name-x.md"
    denied "day $name" "$D/$name-x.md" "$name in its name is not a calendar day"
  done
  that_not "the check creates nothing" [ -e "$project/.seamless" ]

  # The "date" key.
  day=2026-12-05
  path=$D/$day-queue-drain.md
  accepted "no front matter" "$path" "# Queue drain"
  accepted "empty document" "$path" "$nl"
  accepted "no date" "$path" "$(dated 'status: active')"
  for value in "$day" "\"$day\"" "'$day' # today" "${day}T23:30:00Z" "\"$day 08:00\"" soon 2026-02-30 2026-12-041 null ''; do
    accepted "date: $value" "$path" "$(dated "date: $value")"
  done
  for value in '"2026-12-04' "'2026-12-04 # start" "\"2026-12-04'"; do
    accepted "unclosed quote: $value" "$path" "$(dated "date: $day" "date: $value")"
  done
  accepted "last date wins" "$path" "$(dated 'date: 2026-12-04' "date: $day" 'date: later')"
  accepted "indented date" "$path" "$(dated 'key_points:' '  date: 2026-12-04')"
  accepted "date in the body" "$path" "$(dated "date: $day"; echo 'date: 2026-12-04')"
  accepted "front matter not on the first line" "$path" "$nl$(dated 'date: 2026-12-04')"
  differs() {
    # NAME TEXT [DAY]
    offer "$1" "$path" "$2"
    denied "$1" "$path" "its name says $day and the \`date\` key in its front matter says ${3:-2026-12-04}; both must be the day the handoff covers" 'a corrected name or `date` key'
  }
  for value in 2026-12-04 '"2026-12-04"' "'2026-12-04'" 2026-12-04T23:59:00Z '2026-12-04 08:00 # start'; do
    differs "date: $value" "$(dated "date: $value")"
  done
  differs "one day later" "$(dated 'date: 2026-12-06')" 2026-12-06
  differs "last date wins, refused" "$(dated "date: $day" 'date: 2026-12-04')"
  differs "no closing fence" "---${nl}date: 2026-12-04${nl}# Queue drain"
  filler=$(rep "k: v$nl" 38; echo .)
  differs "date on line 40" "---$nl${filler%.}date: 2026-12-04$nl---"
  accepted "date on line 41" "$path" "---$nl${filler%.}k: v${nl}date: 2026-12-04$nl---"
  event_name=PreToolUse
  payload Write "$path" "---@CR@${nl}date: 2026-12-04@CR@$nl---@CR@$nl" | sed 's/@CR@/\\r/g' > "$work/input"
  event_name=PostToolUse
  check_with "CRLF" "$work/counted/scripts/check-handoff-name.sh"
  denied "CRLF" "$path" "its name says $day and the \`date\` key in its front matter says 2026-12-04; both must be the day the handoff covers" 'a corrected name or `date` key'

  # Paths.
  offer "relative path" .seamless/handoffs/notes.md
  denied "relative path" .seamless/handoffs/notes.md "$form"
  offer "path that needs cleaning" "$project/x/../.seamless//handoffs/./notes.md"
  denied "path that needs cleaning" "$project/x/../.seamless//handoffs/./notes.md" "$form"
  accepted "another extension" "$D/notes.txt"
  accepted "extension in capitals" "$D/notes.MD"
  accepted "hidden file" "$D/.notes.md"
  accepted "subdirectory" "$D/deeper/notes.md"
  accepted "unrelated Markdown" "$project/README.md"
  accepted "unrelated Markdown that mentions a handoff" "$project/README.md" "see .seamless/handoffs/notes.md"
  mkdir -p "$D"
  offer "directory exists" "$D/notes.md"
  denied "directory exists" "$D/notes.md" "$form"
  simple "$D" handoff-queue-drain-2026-12-05.md
  accepted "existing file with an old name" "$D/handoff-queue-drain-2026-12-05.md"
  simple "$D" "$day-queue-drain.md"
  accepted "existing file, another date" "$path" "$(dated 'date: 2026-12-04')"
  ln -s nowhere "$D/link.md"
  accepted "symlink to a missing file" "$D/link.md"
  rm -rf "$project/.seamless"
  saved=$project
  project=""
  offer "startup directory from the event" "$D/notes.md"
  denied "startup directory from the event" "$D/notes.md" "$form"
  project=$saved

  # Anything but a readable Write event, and every failure of the check itself.
  event_name=PreToolUse
  for tool in Edit MultiEdit; do
    payload $tool "$D/notes.md" > "$work/input"
    check_with "$tool" "$work/counted/scripts/check-handoff-name.sh"; silent "$tool"
  done
  event_name=PostToolUse
  for text in '' handoffs '{"tool_name":"Write", handoffs' '["handoffs"]' '{"tool_name":"Write","cwd":"handoffs"}' \
    '{"tool_name":"Write","tool_input":{"file_path":["handoffs/notes.md"],"content":"x"}}' \
    '{"tool_name":"Write","tool_input":"handoffs/notes.md"}'; do
    printf '%s' "$text" > "$work/input"
    check_with "event $text" "$work/counted/scripts/check-handoff-name.sh"; silent "event $text"
  done
  printf '{"tool_name":"Write","cwd":7,"tool_input":{"file_path":"%s","content":7}}' "$(json_text "$D/notes.md")" > "$work/input"
  check_with "content and cwd of another type" "$work/counted/scripts/check-handoff-name.sh"
  denied "content and cwd of another type" "$D/notes.md" "$form"
  double broken-jq jq <<EOF
printf '%s\n' / '{"hookSpecificOutput":{}}' '$D/notes.md'
exit 5
EOF
  e_path=$work/bin:$work/broken-jq:$PATH
  accepted "jq that fails" "$D/notes.md"
  settings
  mkdir -p "$work/alone"
  cp "$plugin/scripts/check-handoff-name.sh" "$work/alone/"
  offer "event for a broken installation" "$D/notes.md"
  check_with "helper missing" "$work/alone/check-handoff-name.sh"; silent "helper missing"
  echo 'if then (' > "$work/alone/handoff-paths.sh"
  check_with "helper with a syntax error" "$work/alone/check-handoff-name.sh"; silent "helper with a syntax error"
  cp "$plugin/scripts/handoff-paths.sh" "$work/alone/"
  check_with "complete installation" "$work/alone/check-handoff-name.sh"
  denied "complete installation" "$D/notes.md" "$form"
  chmod 000 "$work/alone/handoff-paths.sh"
  if [ -r "$work/alone/handoff-paths.sh" ]; then
    skip "unreadable helper: this user can read any file"
  else
    check_with "helper unreadable" "$work/alone/check-handoff-name.sh"; silent "helper unreadable"
  fi

  # An unrelated Write ends before jq.
  double logged-jq jq <<EOF
echo jq >> '$work/jq.log'
exec jq "\$@"
EOF
  e_path=$work/bin:$work/logged-jq:$PATH
  : > "$work/jq.log"
  accepted "unrelated Write" "$project/src/main.js"
  e_override=$home/notes/ho
  accepted "unrelated Write with an override" "$project/src/main.md"
  expect "unrelated Write: jq not started" '' "$(cat "$work/jq.log")"
  offer "Write in the override" "$e_override/notes.md"
  denied "Write in the override" "$e_override/notes.md" "$form"
  expect "Write in the override: jq started once" jq "$(cat "$work/jq.log")"
  settings
}

test_names_nojq() {
  new_project names-nojq
  event_cwd=$project
  e_path=$path_nojq
  accepted "wrong name without jq" "$D/notes.md"
  accepted "right name without jq" "$D/2026-12-05-queue-drain.md"
  e_override=$home/notes/ho
  accepted "override without jq" "$e_override/notes.md"
  settings
}

scope_is() {
  # NAME YES|NO DIRECTORY...: whether the name check covers these directories, before and after
  # they exist, and whether an index may be built there once they do. All three must agree.
  s_name=$1
  s_want=$2
  shift 2
  for s_dir in "$@"; do
    [ ! -e "$s_dir" ] || rm -rf "$s_dir"
    s_got=""
    offer "$s_name: $s_dir" "$s_dir/notes.md"
    if grep -q '"deny"' "$work/out"; then s_got=yes; else s_got=no; fi
    isolated "$sh" "$work/eligible.sh" "$s_dir" && s_got="$s_got missing-yes" || s_got="$s_got missing-no"
    mkdir -p "$s_dir"
    offer "$s_name: $s_dir" "$s_dir/notes.md"
    if grep -q '"deny"' "$work/out"; then s_got="$s_got yes"; else s_got="$s_got no"; fi
    isolated "$sh" "$work/eligible.sh" "$s_dir" && s_got="$s_got index-yes" || s_got="$s_got index-no"
    expect "$s_name: $s_dir" "$s_want missing-no $s_want index-$s_want" "$s_got"
  done
}

test_name_scope() {
  if [ "$have_jq" -eq 0 ]; then
    skip "scope of the name check: jq is not installed"
    return 0
  fi
  cat > "$work/eligible.sh" <<EOF
script_dir='$plugin/scripts'
. "\$script_dir/handoff-paths.sh"
resolve_handoff_scope "\$CLAUDE_PROJECT_DIR"
index_eligible "\$1"
EOF
  new_project name-scope/start
  event_cwd=$project
  above=$home/area/name-scope/.seamless/handoffs
  below=$project/1/2/3/4/5/.seamless/handoffs
  scope_is "default" yes "$D" "$above" "$home/area/.seamless/handoffs" "$below" "$project/під проєкт/.seamless/handoffs"
  scope_is "default" no "$home/.seamless/handoffs" "$work/.seamless/handoffs" "$project-2/.seamless/handoffs" \
    "$project/1/2/3/4/5/6/.seamless/handoffs" "$project/handoffs" "$project/.claude/handoffs" "$D/deeper" \
    "$project/x${nl}y/.seamless/handoffs"
  for name in .git node_modules worktrees .worktrees .terraform vendor; do
    scope_is "pruned" no "$project/$name/x/.seamless/handoffs"
  done
  e_ancestors=0
  scope_is "ancestors off" yes "$D" "$below"
  scope_is "ancestors off" no "$above"
  settings
  e_override='~/notes/x/../handoff-notes/'
  scope_is "override" yes "$home/notes/handoff-notes"
  scope_is "override" no "$D" "$above" "$below" "$home/notes/handoff-notes/sub" "$home/notes"
  e_override=.claude/handoffs
  scope_is "relative override" yes "$project/.claude/handoffs"
  settings
  e_sandbox=$work/box
  scope_is "sandbox" yes "$work/box/workspace/handoffs" "$D" "$above" "$below"
  scope_is "sandbox" no "$work/box/handoffs"
  settings
}

test_wiring() {
  if [ "$have_jq" -eq 0 ]; then
    skip "hooks.json: jq is not installed"
    return 0
  fi
  expect "hooks.json: PreToolUse entry" \
    '[{"matcher":"Write","hooks":[{"type":"command","command":"sh \"${CLAUDE_PLUGIN_ROOT}/scripts/check-handoff-name.sh\"","timeout":5}]}]' \
    "$(jq -c .hooks.PreToolUse "$plugin/hooks/hooks.json")"
  expect "hooks.json: PostToolUse entry" \
    '[{"matcher":"Write|Edit|MultiEdit|Bash","hooks":[{"type":"command","command":"sh \"${CLAUDE_PLUGIN_ROOT}/scripts/post-tool-index.sh\"","timeout":5}]},{"matcher":"Write|Edit|MultiEdit|Bash","hooks":[{"type":"command","command":"sh \"${CLAUDE_PLUGIN_ROOT}/scripts/memory-hook.sh\" tool","timeout":10}]}]' \
    "$(jq -c .hooks.PostToolUse "$plugin/hooks/hooks.json")"
  expect "hooks.json: SessionStart entries" \
    '[{"matcher":"startup|clear|resume|compact","hooks":[{"type":"command","command":"sh \"${CLAUDE_PLUGIN_ROOT}/scripts/session-start-context.sh\" \"${CLAUDE_PLUGIN_DATA}\"","timeout":10}]},{"matcher":"startup|clear","hooks":[{"type":"command","command":"sh \"${CLAUDE_PLUGIN_ROOT}/scripts/memory-hook.sh\" start","timeout":10}]}]' \
    "$(jq -c .hooks.SessionStart "$plugin/hooks/hooks.json")"
}

# --- timing --------------------------------------------------------------------------------------

now_ms() {
  # Milliseconds; whole seconds where date has no %N.
  n_now=$(date +%s%N)
  case "$n_now" in
    *N) echo "$(( ${n_now%%[!0-9]*} * 1000 ))" ;;
    *) echo "$(( n_now / 1000000 ))" ;;
  esac
}

timed() {
  # Append the duration of a command to $work/times.
  t_start=$(now_ms)
  "$@"
  t_end=$(now_ms)
  echo "$(( t_end - t_start ))" >> "$work/times"
}

report() {
  # NAME LIMIT: median and worst of $work/times; over the limit is a failure.
  sort -n "$work/times" > "$work/sorted"
  r_count=$(wc -l < "$work/sorted")
  r_median=$(sed -n "$(( (r_count + 1) / 2 ))p" "$work/sorted")
  r_worst=$(tail -1 "$work/sorted")
  printf '%-52s runs %s  median %5s ms  worst %5s ms  limit %s ms\n' "$1" "$(( r_count ))" "$r_median" "$r_worst" "$2"
  if [ "$r_worst" -lt "$2" ]; then pass; else fail "$1: over the limit"; fi
  : > "$work/times"
}

big_directory() {
  # 200 dated documents with 960-character summaries and 150 without metadata.
  mkdir -p "$1"
  awk -v dir="$1" 'BEGIN {
    for (i = 0; i < 96; i++) text = text "abcdefghi "
    for (i = 1; i <= 200; i++) {
      day = sprintf("2026-%02d-%02d", int((i - 1) / 28) + 1, (i - 1) % 28 + 1)
      file = dir "/" day "-task-" i ".md"
      printf "---\ntask: task-%d\nticket: AB-%d\ndate: %s\nstarted: %s\nstatus: done\ntags: [one, two]\nrelated: [task-1]\nsummary: %s\n---\n# Heading\n\nText.\n", i, i, day, day, text > file
      close(file)
    }
    for (i = 1; i <= 150; i++) {
      file = dir "/handoff-old-" i "-2025-11-" sprintf("%02d", i % 28 + 1) ".md"
      printf "# Old task %d\n\nText.\n", i > file
      close(file)
    }
  }'
  touch -t "$written" "$1"/*.md
}

quiet_post() { isolated "$sh" "$work/counted/scripts/post-tool-index.sh" < "$work/input" > /dev/null 2>&1; }
quiet_check() { isolated "$sh" "$work/counted/scripts/check-handoff-name.sh" < "$work/input" > /dev/null 2>&1; }

two_hundred() {
  # COMMAND
  n=0
  while [ $n -lt 200 ]; do n=$(( n + 1 )); "$1"; done
}

unrelated() {
  # NAME COMMAND: 200 events that have nothing to do with handoffs, already in $work/input.
  timed two_hundred "$2"
  total=$(cat "$work/times")
  : > "$work/times"
  printf '%-52s total %s ms, mean %s.%s ms  target 15 ms\n' "200 unrelated $1 events" \
    "$total" "$(( total / 200 ))" "$(( total % 200 / 20 ))"
  [ "$total" -lt 3000 ] || echo "OVER TARGET: unrelated $1 events"
}

run_timing() {
  : > "$work/times"
  new_project timing
  event_cwd=$project
  payload Edit "$project/src/main.js" > "$work/input"
  unrelated "Edit (after)" quiet_post
  event_name=PreToolUse
  payload Write "$project/src/main.js" > "$work/input"
  event_name=PostToolUse
  unrelated "Write (before)" quiet_check

  big_directory "$D"
  for i in 1 2 3 4 5; do timed build "350 documents" "$D"; done
  report "full build, 350 documents (target 2000 ms)" 5000

  a=$project/a/.seamless/handoffs
  b=$project/b/.seamless/handoffs
  big_directory "$a"
  big_directory "$b"
  if [ "$have_jq" -eq 1 ]; then
    payload Bash "mv a/.seamless/handoffs/a.md b/.seamless/handoffs/b.md" > "$work/input"
    for i in 1 2 3 4 5; do
      : > "$builds"
      timed quiet_post
      built "Bash mv, three directories of 350" "$D" "$a" "$b"
    done
    report "Bash mv, three builds of 350 documents" 5000
  else
    skip "Bash mv with three builds: jq is not installed"
  fi

  new_project timing-start
  big_directory "$D"
  i=1
  while [ $i -lt 30 ]; do
    simple "$project/part-$i/.seamless/handoffs" 2026-12-15-one.md
    i=$(( i + 1 ))
  done
  quiet_start() { isolated "$sh" "$work/counted/scripts/session-start-context.sh" "$data" < "$work/input" > "$work/out" 2>&1; }
  for source in startup clear; do
    printf '{"session_id":"session-1","transcript_path":"%s","cwd":"%s","hook_event_name":"SessionStart","source":"%s"}\n' \
      "$home/.claude/projects/p/session-1.jsonl" "$project" "$source" > "$work/input"
    for state in cold warm stale; do
      case $state in cold) want=30 ;; warm) want=0 ;; stale) want=1 ;; esac
      for i in 1 2 3 4 5; do
        case $state in
          cold) find "$project" -name index.tsv -type f -exec rm -f {} + ;;
          stale) touch -t 202601010000 "$D/index.tsv" ;;
        esac
        : > "$builds"
        timed quiet_start
        expect "$source, $state: builds" "$want" "$(( $(wc -l < "$builds") ))"
      done
      report "SessionStart $source, 30 directories, $state, $want builds" 10000
    done
  done
}

# --- run -----------------------------------------------------------------------------------------

if [ "$mode" = timing ]; then
  run_timing
else
  test_grammar
  test_values
  test_batches
  test_budget
  test_targets
  test_publication
  test_freshness
  test_scope
  test_context
  test_baseline
  test_events_jq
  test_events_nojq
  test_repair
  test_names
  test_names_nojq
  test_name_scope
  test_wiring
fi
printf '%s (%s): %s checks, %s failed, %s skipped\n' "$mode" "$interpreter" "$checks" "$failures" "$skipped"
[ "$failures" -eq 0 ]

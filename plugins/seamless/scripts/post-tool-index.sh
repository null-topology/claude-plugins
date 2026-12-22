#!/bin/sh
# PostToolUse hook for the seamless plugin (Write, Edit, MultiEdit, Bash). POSIX sh.
#
# Rebuilds index.tsv in the handoff directory a tool call has just touched. Nearly every call has
# nothing to do with handoffs, so a substring test on the raw input decides first, without jq or
# awk. After that:
#   Write, Edit, MultiEdit  the directory of the edited *.md file;
#   Bash                    the handoff location plus every handoff directory the command names,
#                           read as plain text: a "cd" is not followed, and a path that starts with
#                           a variable, as in "$DIR/handoffs/a.md", is taken for the location;
#   without jq              the handoff location only, whatever the call was.
# Only directories the SessionStart hook would list are touched, and there is no directory walk.
# Whatever this misses is repaired at the next session start there.
#
# It prints nothing and always exits 0: a failed build must not disturb the session.

exec >/dev/null 2>&1

input=$(cat)
case "$input" in
  *handoffs*|*SEAMLESS_HANDOFF_DIR*) named=1 ;;
  *) named=0; [ -n "${SEAMLESS_HANDOFF_DIR:-}" ] || exit 0 ;;
esac

case "$0" in */*) script_dir=${0%/*} ;; *) script_dir=. ;; esac
[ -r "$script_dir/handoff-paths.sh" ] || exit 0
. "$script_dir/handoff-paths.sh"

have_jq=0
command -v jq && have_jq=1

event=""
parse_event() {
  # Sets tool, event_cwd and value: the file path of an edit or the command of a Bash call. The "="
  # keeps an empty value on a line of its own.
  [ -z "$event" ] || return 0
  event=$(printf '%s' "$input" | jq -r '
    def path: if type == "string" and (contains("\n") or contains("\r") | not) then . else "" end;
    (.tool_name | path), (.cwd | path),
    "=" + (if .tool_name == "Bash" then .tool_input.command // "" | tostring else .tool_input.file_path | path end)') || return 1
  tool=${event%%"$nl"*}
  value=${event#*"$nl"}
  event_cwd=${value%%"$nl"*}
  value=${value#*"$nl"=}
}

start_dir=${CLAUDE_PROJECT_DIR:-}
if [ -z "$start_dir" ] && [ "$have_jq" -eq 1 ]; then
  parse_event || exit 0
  start_dir=$event_cwd
fi
resolve_handoff_scope "${start_dir:-$PWD}"
if [ "$named" -eq 0 ]; then
  case "$input" in *"$override"*) ;; *) exit 0 ;; esac
fi

if [ "$have_jq" -eq 0 ]; then
  index_eligible "$location" && build_index "$location"
  exit 0
fi
parse_event || exit 0

absolute() {
  # Path $1 -> $cleaned, relative to the working directory of the tool call.
  case "$1" in
    /*) clean_path "$1" ;;
    *) clean_path "${event_cwd:-$PWD}/$1" ;;
  esac
}

case "$tool" in
  Write|Edit|MultiEdit)
    [ -n "$value" ] || exit 0
    absolute "$value"
    case "${cleaned##*/}" in
      .*) exit 0 ;;
      *.md) ;;
      *) exit 0 ;;
    esac
    parent=${cleaned%/*}
    parent=${parent:-/}
    index_eligible "$parent" && build_index "$parent"
    ;;
  Bash)
    touched=$nl
    [ -n "$override" ] && case "$value" in
      *"$override"*|*SEAMLESS_HANDOFF_DIR*) touched=$nl$override$nl ;;
    esac
    # A lone "$" stands for a path that starts with a variable.
    names=$(printf '%s\n' "$value" | env LC_ALL=C awk '
      /\$[^ \t\r]*handoffs/ { print "$" }
      {
        n = split($0, word, /[ \t\r"\047]+/)
        for (i = 1; i <= n; i++) if (word[i] ~ /(^|\/)handoffs(\/[^\/]+[.]md)?$/) print word[i]
      }')
    while IFS= read -r name; do
      [ -n "$name" ] || continue
      case "$name" in \$) name=$location ;; *.md) name=${name%/*} ;; esac
      absolute "$name"
      index_eligible "$cleaned" || continue
      case "$touched" in *"$nl$cleaned$nl"*) ;; *) touched="$touched$cleaned$nl" ;; esac
    done <<EOF_NAMES
$names
EOF_NAMES
    [ "$touched" != "$nl" ] || exit 0
    index_eligible "$location" && build_index "$location"
    while IFS= read -r name; do
      [ -n "$name" ] && [ "$name" != "$location" ] || continue
      build_index "$name"
    done <<EOF_TOUCHED
$touched
EOF_TOUCHED
    ;;
esac
exit 0

#!/bin/sh
# PreToolUse hook for the seamless plugin (Write). POSIX sh.
#
# Refuses a Write that would create a handoff under a wrong name, which lookups by date and by file
# name would miss. The name is <YYYY-MM-DD>-<rest>.md: a real calendar day, then ASCII letters,
# digits, ".", "_" and "-", the first of them a letter or digit. A "date" key in the front matter
# that starts with a day must give the same day.
#
# Only a new *.md file directly in a directory of the handoff scope is checked (in_handoff_scope in
# handoff-paths.sh), also when that directory does not exist yet. A path that exists is never
# checked, so documents with older names stay editable.
#
# It prints one "deny" decision or nothing at all: an "allow" would bypass the user's approval.
# Without jq, for an event it cannot read and after any error of its own it exits 0 in silence,
# because a handoff must never be lost to this check.

exec 2>/dev/null
trap 'exit 0' EXIT

input=$(cat)
case "$input" in
  *handoffs*) named=1 ;;
  *) named=0; [ -n "${SEAMLESS_HANDOFF_DIR:-}" ] || exit 0 ;;
esac

case "$0" in */*) script_dir=${0%/*} ;; *) script_dir=. ;; esac
[ -r "$script_dir/handoff-paths.sh" ] || exit 0
. "$script_dir/handoff-paths.sh"

start_dir=${CLAUDE_PROJECT_DIR:-}
if [ "$named" -eq 0 ] && [ -n "$start_dir" ]; then
  resolve_handoff_scope "$start_dir"
  case "$input" in *"$override"*) ;; *) exit 0 ;; esac
fi
command -v jq >/dev/null || exit 0

# For a wrong name: the working directory of the event, the decision on one line, and the path,
# which comes last because it may contain a newline. For a right name: nothing.
event=$(printf '%s' "$input" | jq -r '
  def real_day:
    (split("-") | map(tonumber)) as [$y, $m, $d]
    | [31, (if $y % 4 == 0 and ($y % 100 != 0 or $y % 400 == 0) then 29 else 28 end),
       31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as $days
    | $m >= 1 and $m <= 12 and $d >= 1 and $d <= $days[$m - 1];

  # The day the last usable "date" key starts with, else null. Keys are read as for the index:
  # lines 2-40, up to the closing fence if there is one; a quote that is never closed is no value.
  def date_key:
    if type != "string" then null
    else
      split("\n")[:40] | map(rtrimstr("\r"))
      | if .[0] == "---" then .[1:] else [] end
      | .[:(index("---") // length)]
      | map(capture("\\Adate:[ \t]*(?:\"(?=[^\"]*\")|\u0027(?=[^\u0027]*\u0027)|)(?<day>[0-9]{4}-[0-9]{2}-[0-9]{2})(?![0-9])")
            | .day | select(real_day))
      | last
    end;

  # What is wrong with this file name, and what to correct.
  def problem($date):
    .[0:10] as $day
    | if test("\\A[0-9]{4}-[0-9]{2}-[0-9]{2}-[A-Za-z0-9][A-Za-z0-9._-]*[.]md\\z") | not then
        ["its name is not a day followed by \"-\" and a slug (ASCII letters, digits, \".\", \"_\" and \"-\", starting with a letter or digit)",
         "a corrected name"]
      elif $day | real_day | not then
        ["\($day) in its name is not a calendar day", "a corrected name"]
      elif $date != null and $date != $day then
        ["its name says \($day) and the `date` key in its front matter says \($date); both must be the day the handoff covers",
         "a corrected name or `date` key"]
      else empty end;

  select(.tool_name == "Write")
  | (.cwd | if type == "string" and (contains("\n") | not) then . else "" end) as $cwd
  | .tool_input.file_path as $path
  | .tool_input.content as $content
  | ($path | split("/") | map(select(. != "" and . != ".")) | last)
  | select(endswith(".md") and (startswith(".") | not))
  | problem($content | date_key) as [$what, $fix]
  | $cwd,
    ({hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "seamless: nothing was written. \($path) would be a new handoff, but \($what). A handoff is named <YYYY-MM-DD>-<TICKET>-<slug>.md, or <YYYY-MM-DD>-<slug>.md without a ticket. Repeat the Write with \($fix)."
    }} | tojson),
    $path') || exit 0
[ -n "$event" ] || exit 0
event_cwd=${event%%"$nl"*}
event=${event#*"$nl"}
decision=${event%%"$nl"*}
path=${event#*"$nl"}

resolve_handoff_scope "${start_dir:-${event_cwd:-$PWD}}"
case "$path" in /*) ;; *) path=${event_cwd:-$PWD}/$path ;; esac
clean_path "$path"
if [ -e "$cleaned" ] || [ -L "$cleaned" ]; then exit 0; fi
parent=${cleaned%/*}
in_handoff_scope "${parent:-/}" || exit 0
printf '%s\n' "$decision"
exit 0

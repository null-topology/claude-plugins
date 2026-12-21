#!/bin/sh
# SessionStart hook for the seamless plugin. POSIX sh: runs under dash, ash, bash and zsh.
#
# Every source gets the handoff location and search scope. On "resume" and "compact" the hook
# also reminds the session to load the save skill before working on. The
# resumed or compacted session has its context already; the sentence only makes sure the rules
# of the save skill get loaded, since a summary may have dropped them or the session may predate
# the plugin. Whatever the source, it records the session in onboarded/<session id> under the
# plugin data directory (an empty file); the UserPromptSubmit hook uses the file to spot a session
# that never got any SessionStart from this plugin (installed while the session was running).
#
# On a fresh session (source "startup" or "clear") it hands the new session a few facts: the
# startup directory, the handoff documents that exist for this project, the standing rule to keep
# a living handoff so the user can /clear at any time, and, when the chain names a predecessor,
# what that session was asked, what it last did and which files it edited.
#
# Which session is "the previous session" is resolved the same way on every source:
#   1. the chain: <plugin data>/chain/<old id>=<this id> exists when this session already consumed
#      its bridge once (a resume or a respawn keeps the session id, so the link is found again);
#   2. the bridge: <plugin data>/bridge/<key>=<old id>, left by the SessionEnd hook of the session
#      that /clear just closed in this same process (<key> identifies the process, see
#      session-end-mark.sh). It is turned into a chain entry and deleted;
#   3. neither: no predecessor on record, and none is guessed. A new process starts a new chain.
#      The newest transcript in the directory is not a predecessor: with several sessions running
#      in one directory it is as likely a neighbour's, so the block says there is none instead.
# The chain is the durable record: one empty file per transition, any depth by walking it.
#
# jq is optional. Without it the transcript cannot be parsed, so the previous session's prompt,
# message, edited files and handoffs are replaced by a note asking the user to install jq;
# everything that comes from the filesystem (previous session id, handoff directories, standing
# rule) still works.
#
# It reads only the current project's transcript directory (and, for a session id from the
# chain, that session's own transcript), so context from other projects never surfaces. It writes
# under the plugin data directory (the chain entry, the onboarded/<session id> marker, and the
# removal of the bridge it consumed) and, in handoff directories, index.tsv: on every source for
# the handoff location, on "startup" and "clear" also for every directory it lists. An index is
# rebuilt only when it is missing or stale, and a file of that name the plugin did not write is
# left alone (see handoff-paths.sh and handoff-index.sh).
#
# Usage: session-start-context.sh <plugin data dir>

set -u

input=$(cat)

have_jq=0
command -v jq >/dev/null 2>&1 && have_jq=1

case "$0" in */*) script_dir=${0%/*} ;; *) script_dir=. ;; esac
. "$script_dir/handoff-paths.sh"

# --- helpers -------------------------------------------------------------------------------------

json_str() {
  # Top-level field "$1" of the JSON on stdin, as a string. Without jq a sed fallback that is good
  # enough for the flat hook input and the marker file (plain strings and numbers).
  if [ "$have_jq" -eq 1 ]; then
    jq -r --arg k "$1" 'if has($k) and .[$k] != null then (.[$k] | tostring) else "" end'
  else
    tr -d '\n' | sed -n "s/.*\"$1\":[[:space:]]*\"\{0,1\}\([^\",}]*\)\"\{0,1\}.*/\1/p" | head -1
  fi
}

json_escape() {
  # stdin -> the body of a JSON string (no surrounding quotes). Used only when jq is missing.
  tab=$(printf '\t')
  sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e "s/$tab/\\\\t/g" \
    | awk 'BEGIN { ORS = "" } { if (NR > 1) printf "\\n"; printf "%s", $0 }'
}

# The stat and date flavours are detected once and only that flavour is called. A "BSD || GNU"
# chain does not work for stat: on GNU and busybox, "stat -f" means "file system status", succeeds
# and prints a report that the fallback then appends to. "stat -c" exists only in GNU and busybox;
# "date -j -f" only in BSD.
if stat -c %Y / >/dev/null 2>&1; then stat_flavour=gnu; else stat_flavour=bsd; fi
if date -j -f '%Y-%m-%d' 2000-01-01 '+%s' >/dev/null 2>&1; then date_flavour=bsd; else date_flavour=gnu; fi

mtime_human() {
  # "YYYY-MM-DD HH:MM" for a file, on both BSD and GNU userlands.
  if [ "$stat_flavour" = gnu ]; then
    stat -c '%y' "$1" 2>/dev/null | cut -c1-16
  else
    stat -f '%Sm' -t '%Y-%m-%d %H:%M' "$1" 2>/dev/null
  fi
}

mtime_epoch() {
  if [ "$stat_flavour" = gnu ]; then
    stat -c '%Y' "$1" 2>/dev/null
  else
    stat -f '%m' "$1" 2>/dev/null
  fi
}

date_epoch() {
  # Epoch for a YYYY-MM-DD string, on both BSD and GNU userlands.
  if [ "$date_flavour" = bsd ]; then
    date -j -f '%Y-%m-%d' "$1" '+%s' 2>/dev/null
  else
    date -d "$1" '+%s' 2>/dev/null
  fi
}

describe_handoff_dir() {
  # One line per handoff directory: newest file, its mtime, the file count and a date-mismatch
  # warning when the date in the filename and the mtime disagree by more than two days. The
  # warning is given only for a file with front matter, "status: active" and a "date" key: such a
  # file covers one day, so a much later mtime points to a reset. A file without front matter
  # (written before 0.5.0) spans its creation date to its mtime, and a frozen or done file is
  # normally edited after the day it covers; for those a gap is expected.
  dh_dir=${1%/}
  set --
  for dh_file in "$dh_dir"/*.md; do
    [ -f "$dh_file" ] && set -- "$@" "$dh_file"
  done
  dh_count=$#
  [ "$dh_count" -gt 0 ] || return 0
  dh_newest=$(ls -dt "$@" 2>/dev/null | head -1)
  [ -n "$dh_newest" ] || return 0
  dh_line="  $dh_newest (modified $(mtime_human "$dh_newest"); $dh_count file(s) in this directory)"
  dh_fm=$(awk '{sub(/\r$/,"")} NR==1&&$0!="---"{exit} NR>1&&$0=="---"{exit} NR>40{exit} NR>1' "$dh_newest" 2>/dev/null)
  dh_date=""
  if printf '%s\n' "$dh_fm" | grep -qE '^status:[[:space:]]*"?active"?[[:space:]]*(#.*)?$' \
     && printf '%s\n' "$dh_fm" | grep -qE '^date:[[:space:]]*"?[0-9]'; then
    dh_date=$(basename "$dh_newest" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -1)
  fi
  if [ -n "$dh_date" ]; then
    dh_fepoch=$(date_epoch "$dh_date")
    dh_mepoch=$(mtime_epoch "$dh_newest")
    if [ -n "$dh_fepoch" ] && [ -n "$dh_mepoch" ]; then
      dh_diff=$(( dh_mepoch - dh_fepoch ))
      [ "$dh_diff" -lt 0 ] && dh_diff=$(( -dh_diff ))
      if [ "$dh_diff" -gt 172800 ]; then
        dh_line="$dh_line — filename date $dh_date and mtime disagree; mtime may have been reset by git or rsync"
      fi
    fi
  fi
  printf '%s\n' "$dh_line"
}

cache_status() {
  # One clause about the prompt cache, from the fields Claude Code adds to the hook input on
  # "resume" (2.1.25x and later): seconds_since_last_response, context_tokens,
  # prompt_cache_likely_expired, estimated_cache_write_usd. Prints nothing when they are missing.
  cs_expired=$(printf '%s' "$input" | json_str prompt_cache_likely_expired)
  case "$cs_expired" in true|false) ;; *) return 0 ;; esac
  cs_idle=$(printf '%s' "$input" | json_str seconds_since_last_response)
  cs_tokens=$(printf '%s' "$input" | json_str context_tokens)
  cs_usd=$(printf '%s' "$input" | json_str estimated_cache_write_usd)
  cs_idle=${cs_idle%%.*}
  cs_tokens=${cs_tokens%%.*}
  cs_when=""
  case "$cs_idle" in
    ''|*[!0-9]*) ;;
    *) if [ "$cs_idle" -ge 3600 ]; then
         cs_when="$(( cs_idle / 3600 ))h $(( (cs_idle % 3600) / 60 ))m"
       else
         cs_when="$(( cs_idle / 60 ))m"
       fi ;;
  esac
  cs_size=""
  case "$cs_tokens" in
    ''|*[!0-9]*) ;;
    *) if [ "$cs_tokens" -ge 1000 ]; then cs_size="$(( cs_tokens / 1000 ))k tokens"; else cs_size="$cs_tokens tokens"; fi ;;
  esac
  cs_cost=""
  case "$cs_usd" in
    ''|*[!0-9.]*|.|*.*.*) ;;
    *) cs_cost=$(awk -v v="$cs_usd" 'BEGIN { printf "about $%.2f", v }') ;;
  esac
  if [ "$cs_expired" = true ]; then
    printf 'prompt cache is COLD%s: the first request re-caches %s%s. /clear costs nothing and a fresh session resumes from the handoff.' \
      "${cs_when:+ after $cs_when idle}" "${cs_size:-the whole context}" "${cs_cost:+ ($cs_cost)}"
  else
    cs_detail="${cs_when:+idle $cs_when}"
    [ -n "$cs_size" ] && cs_detail="${cs_detail:+$cs_detail, }$cs_size cached"
    printf 'prompt cache still warm%s.' "${cs_detail:+ ($cs_detail)}"
  fi
}

bridge_key() {
  # The identity of the Claude Code process both hooks of a /clear run in. Same function in the
  # SessionEnd hook; the two must agree. Only the checksum of the token is ever used.
  if [ -n "${CLAUDE_CODE_MESSAGING_TOKEN:-}" ]; then
    printf 'tok-%s' "$(printf '%s' "$CLAUDE_CODE_MESSAGING_TOKEN" | cksum | cut -d' ' -f1)"
  elif [ -n "${CLAUDE_PID:-}" ]; then
    printf 'pid-%s' "$CLAUDE_PID"
  else
    printf 'pid-%s' "$PPID"
  fi
}

chain_prev() {
  # Predecessor of session $1 according to the chain, or nothing.
  for cp_f in "$data_dir/chain/"*"=$1"; do
    [ -e "$cp_f" ] || return 0
    cp_name=${cp_f##*/}
    printf '%s' "${cp_name%%=*}"
    return 0
  done
}

transcript_of() {
  # Transcript of session id $1: this project's directory first, any other project otherwise
  # (the chain does not care where a session started).
  if [ -f "$project_dir/$1.jsonl" ]; then
    printf '%s' "$project_dir/$1.jsonl"
    return 0
  fi
  for to_t in "$config_dir/projects"/*/"$1.jsonl"; do
    [ -f "$to_t" ] || continue
    printf '%s' "$to_t"
    return 0
  done
}

handoffs_edited() {
  # Handoff documents the transcript $1 wrote or edited, most recent first, still on disk.
  jq -r 'select(.type=="assistant") | .message.content[]? | select(.type=="tool_use")
      | select(.name=="Write" or .name=="Edit" or .name=="MultiEdit")
      | .input.file_path // empty' "$1" 2>/dev/null \
    | HANDOFF_PREFIX="${override:+${override%/}/}" awk '
        BEGIN { prefix = ENVIRON["HANDOFF_PREFIX"] }
        (prefix != "" && index($0, prefix) == 1 && substr($0, length(prefix)+1) ~ /^[^\/]*\.md$/) ||
        (/\/handoffs\/[^\/]*\.md$/ && !index($0, "/.claude/handoffs/")) { a[++n] = $0 }
        END { for (i = n; i > 0; i--) print a[i] }' \
    | awk '!seen[$0]++' \
    | while IFS= read -r he_p; do [ -f "$he_p" ] && printf '%s\n' "$he_p"; done
}

# --- input ---------------------------------------------------------------------------------------

source=$(printf '%s' "$input" | json_str source)
case "$source" in
  startup|clear|resume|compact) ;;
  *) exit 0 ;;
esac

transcript=$(printf '%s' "$input" | json_str transcript_path)
hook_cwd=$(printf '%s' "$input" | json_str cwd)
session_id=$(printf '%s' "$input" | json_str session_id)

start_dir="${CLAUDE_PROJECT_DIR:-$hook_cwd}"
[ -n "$start_dir" ] || start_dir="$PWD"

# Resolve once for the chain, discovery and the index: override, location.
resolve_handoff_scope "$start_dir"

config_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ -n "$transcript" ]; then
  project_dir=$(dirname "$transcript")
else
  project_dir="$config_dir/projects/$(printf '%s' "$start_dir" | sed 's#[/._]#-#g')"
fi

data_dir="${1:-}"
case "$data_dir" in
  ""|*'${CLAUDE_PLUGIN_DATA}'*) data_dir="$config_dir/plugins/data/seamless" ;;
esac
case "$session_id" in
  */*|*=*|.*) session_id="" ;;
esac

# --- chain: which session this one continues ----------------------------------------------------

prev_id=""
prev_how=""
key=$(bridge_key)
if [ -n "$session_id" ]; then
  prev_id=$(chain_prev "$session_id")
  if [ -n "$prev_id" ]; then
    prev_how="the session this one continues from, on record"
  else
    # Several bridges under one key happen only when an earlier SessionStart hook died before
    # deleting its bridge; the newest is the right one.
    bridge=$(ls -t "$data_dir/bridge/$key="* 2>/dev/null | head -1)
    if [ -n "$bridge" ]; then
      bridge_name=${bridge##*/}
      old_id=${bridge_name#*=}
      if [ -n "$old_id" ] && [ "$old_id" != "$session_id" ]; then
        mkdir -p "$data_dir/chain" 2>/dev/null && : > "$data_dir/chain/$old_id=$session_id" 2>/dev/null
        prev_id="$old_id"
        prev_how="the session that was just cleared"
      fi
    fi
  fi
fi
# Whatever answered, a bridge under this process's key was left by this process and is spent.
rm -f "$data_dir/bridge/$key="* 2>/dev/null
# A bridge nobody consumed within an hour belongs to a process that died between /clear and the
# next start; its key can never match again.
find "$data_dir/bridge" -type f -mmin +60 -delete 2>/dev/null

# Handoff documents the predecessors kept, nearest session first, at most five, following the
# chain up to five steps. This is the list that names the document to read.
chain_handoffs=""
if [ "$have_jq" -eq 1 ] && [ -n "$prev_id" ]; then
  ch_cur="$prev_id"
  ch_depth=0
  while [ -n "$ch_cur" ] && [ "$ch_depth" -lt 5 ]; do
    ch_t=$(transcript_of "$ch_cur")
    [ -n "$ch_t" ] && chain_handoffs="$chain_handoffs
$(handoffs_edited "$ch_t")"
    ch_cur=$(chain_prev "$ch_cur")
    ch_depth=$(( ch_depth + 1 ))
  done
  chain_handoffs=$(printf '%s\n' "$chain_handoffs" | awk 'NF && !seen[$0]++' | head -5)
fi

# SEAMLESS_DEBUG=1 appends one line per hook run to <plugin data>/debug.log, for troubleshooting.
case "${SEAMLESS_DEBUG:-}" in
  1|true|yes) mkdir -p "$data_dir" 2>/dev/null && printf '%s SessionStart source=%s session_id=%s prev_id=%s bridge=%s transcript=%s cwd=%s cache_expired=%s idle_s=%s context_tokens=%s\n' \
    "$(date '+%Y-%m-%d %H:%M:%S')" "$source" "$session_id" "${prev_id:-none}" "$key" "$transcript" "$hook_cwd" \
    "$(printf '%s' "$input" | json_str prompt_cache_likely_expired)" \
    "$(printf '%s' "$input" | json_str seconds_since_last_response)" \
    "$(printf '%s' "$input" | json_str context_tokens)" >> "$data_dir/debug.log" 2>/dev/null ;;
esac

# --- onboarding marker ---------------------------------------------------------------------------

emit() {
  # $1 = context for the model, $2 = status line for the user. Also records this session in
  # onboarded/<session id>: its presence tells the UserPromptSubmit hook that the session has heard
  # from the plugin. Records older than a month are dropped so the directory does not grow without
  # bound; chain entries older than three months likewise.
  if [ "$have_jq" -eq 1 ]; then
    jq -n --arg ctx "$1" --arg msg "$2" \
      '{systemMessage: $msg, hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $ctx}}'
  else
    printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' \
      "$(printf '%s' "$2" | json_escape)" "$(printf '%s' "$1" | json_escape)"
  fi
  if [ -n "$session_id" ]; then
    mkdir -p "$data_dir/onboarded" 2>/dev/null && : > "$data_dir/onboarded/$session_id" 2>/dev/null
  fi
  find "$data_dir/onboarded" -type f -mtime +30 -delete 2>/dev/null
  find "$data_dir/chain" -type f -mtime +90 -delete 2>/dev/null
  # The cleanup above fails when a directory does not exist yet (a first run has no chain/);
  # that is not a failure of the hook.
  return 0
}

# Name the target even when it does not exist yet. Only discovery needs a directory on disk.
if [ -n "$override" ]; then
  handoff_context="Handoff location: $override (set by SEAMLESS_HANDOFF_DIR; seamless:save writes new handoff documents here)
Handoff search: $override only (SEAMLESS_HANDOFF_DIR is set)."
else
  project_handoffs="$start_dir/.seamless/handoffs"
  sandbox_handoffs=""
  search_dirs="$project_handoffs, .seamless/handoffs in the descendants of $start_dir"
  if [ -n "${AGENT_WORKING_DIR:-}" ]; then
    sandbox_handoffs="$AGENT_WORKING_DIR/workspace/handoffs"
    search_dirs="$sandbox_handoffs, $search_dirs"
  fi
  if [ "${SEAMLESS_ANCESTORS:-}" = 0 ]; then
    search_dirs="$search_dirs, not in its ancestors (SEAMLESS_ANCESTORS=0)."
  else
    search_dirs="$search_dirs, and in its ancestors below \$HOME."
  fi
  handoff_context="Handoff location: ${sandbox_handoffs:-$project_handoffs} (seamless:save writes new handoff documents here)
Handoff search: $search_dirs"
fi

# --- handoff index -------------------------------------------------------------------------------

# The index of the handoff location is checked on every source. One line points to it; its rows
# are never injected.
index_columns="columns date, modified, status, task, ticket, file, previous, next, related, started, tags, summary; query with Grep"
index_pointer=""
if refresh_index "$location"; then
  index_pointer="Handoff index: ${location%/}/index.tsv ($index_columns; listed handoff directories keep their own index.tsv where one could be built)"
fi
no_jq_note=""
if [ "$have_jq" -eq 0 ]; then
  no_jq_note="Without jq, edits refresh the index only in this session's handoff location. Other directories refresh at the next session start there."
fi

if [ "$source" = "resume" ] || [ "$source" = "compact" ]; then
  msg="seamless: $source; the session is asked to load the save skill before working on."
  # On resume Claude Code also reports how stale the prompt cache is. Once it has gone cold the
  # first request re-sends the whole context, so the price of continuing is shown next to the
  # alternative this plugin exists for: /clear costs nothing when the handoff is in place.
  if [ "$source" = "resume" ]; then
    cache_note=$(cache_status)
    [ -n "$cache_note" ] && msg="seamless: resume; $cache_note The session is asked to load the save skill before working on."
  fi
  ctx="[seamless] Before any further work, invoke the seamless:save skill once to load its rules on when to write."
  ctx="$ctx
$handoff_context${index_pointer:+$nl$index_pointer}${no_jq_note:+$nl$no_jq_note}"
  msg="$msg${no_jq_note:+ $no_jq_note}"
  # A resumed session has its context back, but the handoff documents its predecessors kept are
  # the ones it should go on updating; a compacted session already knows them.
  if [ "$source" = "resume" ] && [ -n "$chain_handoffs" ]; then
    ctx="$ctx
Handoff documents kept by the session(s) this one continues from (nearest first):"
    while IFS= read -r p; do
      ctx="$ctx
  $p"
    done <<EOF_CHAIN
$chain_handoffs
EOF_CHAIN
  fi
  emit "$ctx" "$msg"
  exit 0
fi

# --- previous session ----------------------------------------------------------------------------

# Only the chain names a predecessor. Without it there is none: no transcript is picked by age.
prev=""
[ -n "$prev_id" ] && prev=$(transcript_of "$prev_id")

# --- handoff directories: the override alone, or the default search -------------------------------

handoff_dirs=""
if [ -n "$override" ]; then
  [ -d "$override" ] && handoff_dirs="$override"
  search_scope="in $override (SEAMLESS_HANDOFF_DIR)"
else
  # The sandbox's bind-mounted directory comes before the project directories.
  [ -d "$sandbox_handoffs" ] && handoff_dirs="$sandbox_handoffs"
  [ -d "$project_handoffs" ] && handoff_dirs="$handoff_dirs
$project_handoffs"

  search_scope="under the startup directory"
  if [ "${SEAMLESS_ANCESTORS:-}" != 0 ]; then
    search_scope="$search_scope or its ancestors"
    parent=$(dirname "$start_dir")
    while [ "$parent" != "/" ] && [ "$parent" != "$HOME" ] && [ "$parent" != "$(dirname "$parent")" ]; do
      [ -d "$parent/.seamless/handoffs" ] && handoff_dirs="$handoff_dirs
$parent/.seamless/handoffs"
      parent=$(dirname "$parent")
    done
  fi

  found_dirs=$(find "$start_dir" -maxdepth 7 \
    \( -name .git -o -name node_modules -o -name worktrees -o -name .worktrees -o -name .terraform -o -name vendor \) -prune \
    -o -type d -path '*/.seamless/handoffs' -print 2>/dev/null | sort)
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    [ "$d" = "$project_handoffs" ] && continue
    handoff_dirs="$handoff_dirs
$d"
  done <<EOF_FOUND
$found_dirs
EOF_FOUND
  handoff_dirs=$(printf '%s\n' "$handoff_dirs" | awk 'NF && !seen[$0]++')
fi

# --- assemble ------------------------------------------------------------------------------------

if [ "$source" = "clear" ]; then
  ctx="[seamless] This session replaces one the user just cleared. Context recovered:"
else
  ctx="[seamless] New session. What is on record for this project at start:"
fi
ctx="$ctx
Startup directory: $start_dir
$handoff_context"

if [ -n "$prev" ]; then
  ctx="$ctx
Previous session: $prev_id — $prev_how (last activity $(mtime_human "$prev"))"
elif [ -n "$prev_id" ]; then
  ctx="$ctx
Previous session: $prev_id — $prev_how; its transcript is no longer on disk, so nothing can be quoted from it."
elif [ "$source" = "clear" ]; then
  ctx="$ctx
Previous session: not on record. This process left no bridge when the user cleared, so the cleared session cannot be named, and none is guessed."
else
  ctx="$ctx
Previous session: none. A new session has no predecessor on record; the chain links sessions only through /clear and resume. Other sessions may be running in this directory, and none of them is this session's past."
fi

if [ -n "$prev" ] && [ "$have_jq" -eq 1 ]; then
  # The user's last prompt is the last "user" entry carrying prompt text. Slash commands are
  # recorded as user entries too (content starts with "<command-name>"), and tool results are
  # user entries whose content is an array of tool_result blocks; both are skipped. The
  # "last-prompt" entry is only a fallback: it is written when a turn ends, so a /clear issued
  # while a turn is still running leaves it one prompt behind.
  last_prompt=$(jq -c 'select(.type=="user" and (.isMeta // false | not))
      | .message.content
      | if type == "string" then .
        elif type == "array" then ([.[] | select(.type == "text") | .text] | join(" "))
        else "" end
      | select(length > 0)
      | select(startswith("<command-name>") | not)
      | select(startswith("<local-command") | not)' "$prev" 2>/dev/null | tail -1)
  if [ -z "$last_prompt" ]; then
    last_prompt=$(jq -c 'select(.type=="last-prompt") | .lastPrompt' "$prev" 2>/dev/null | tail -1)
  fi
  last_prompt=$(printf '%s' "$last_prompt" \
    | jq -r 'gsub("\\s+"; " ") | if length > 300 then .[0:300] + "…" else . end' 2>/dev/null)
  if [ -n "$last_prompt" ]; then
    ctx="$ctx
Last prompt of the previous session: $last_prompt"
  fi

  # What the agent last did. If its last message ended the turn (stop_reason "end_turn"), that
  # message is the closing summary and is quoted whole. Otherwise the session was cleared while a
  # turn was still running: an older summary would misdescribe the state, so instead the last few
  # actions (tool calls and messages, oldest first, with times) are listed, so the new session can
  # work out how far the previous one got after the handoff was last updated.
  last_stop=$(jq -r 'select(.type=="assistant") | .message.stop_reason // "unknown"' "$prev" 2>/dev/null | tail -1)
  if [ "$last_stop" = "end_turn" ]; then
    last_message=$(jq -c 'select(.type=="assistant" and .message.stop_reason=="end_turn")
        | [.message.content[]? | select(.type=="text") | .text] | join("\n") | select(length > 0)' "$prev" 2>/dev/null \
      | tail -1 | jq -r 'if length > 1500 then .[0:1500] + " […cut]" else . end' 2>/dev/null)
    if [ -n "$last_message" ]; then
      ctx="$ctx
Last message of the previous session (its turn was completed):
$last_message"
    fi
  elif [ -n "$last_stop" ]; then
    actions=$(jq -r 'select(.type=="assistant") | .timestamp as $t | .message.content[]?
        | select(.type=="text" or .type=="tool_use")
        | ($t | if . then ((sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 | localtime | strftime("%H:%M")) + " ") else "" end) as $when
        | if .type == "text" then
            (.text | gsub("\\s+"; " ") | select(length > 0)
             | $when + "said: \"" + (if length > 300 then .[0:300] + "…" else . end) + "\"")
          else
            (.name as $n | .input as $i
             | ($i.description // $i.file_path // $i.notebook_path // $i.skill // $i.pattern // $i.command // $i.prompt // $i.url
                // ($i | tojson)) | tostring | gsub("\\s+"; " ")
             | $when + "called " + $n + ": " + (if length > 160 then .[0:160] + "…" else . end))
          end' "$prev" 2>/dev/null | tail -3)
    if [ -n "$actions" ]; then
      ctx="$ctx
The previous session was cleared while a turn was still running, so there is no closing summary. Its last actions before that (oldest first):"
      while IFS= read -r a; do
        ctx="$ctx
  $a"
      done <<EOF_ACTIONS
$actions
EOF_ACTIONS
    fi
  fi

  tmp_prefix="${TMPDIR:-/tmp}"
  edited=$(jq -r 'select(.type=="assistant") | .message.content[]? | select(.type=="tool_use")
      | select(.name=="Write" or .name=="Edit" or .name=="MultiEdit" or .name=="NotebookEdit")
      | .input.file_path // .input.notebook_path // empty' "$prev" 2>/dev/null \
    | grep -v -e '^/private/tmp/' -e '^/tmp/' -e "^$tmp_prefix" \
    | awk '{ a[NR] = $0 } END { for (i = NR; i > 0; i--) print a[i] }' \
    | awk '!seen[$0]++' | head -5)
  if [ -n "$edited" ]; then
    ctx="$ctx
Recently edited in the previous session (most recent first):"
    while IFS= read -r p; do
      ctx="$ctx
  $p"
    done <<EOF_EDITED
$edited
EOF_EDITED
  fi
elif [ -n "$prev" ]; then
  ctx="$ctx
Details of that session (its last prompt, its last message or actions, the files it edited) are unavailable: jq is not installed on this machine, and the transcript cannot be read without it. Tell the user once, at the start of your first reply: seamless is working, but installing jq (for example \"brew install jq\" or \"apt install jq\"; see https://jqlang.github.io/jq/) would also let it show what the previous session was doing."
fi

handoff_lines=""
listed_index=0
checked_dirs="$nl$location$nl"
while IFS= read -r d; do
  [ -n "$d" ] || continue
  dir_line=$(describe_handoff_dir "$d")
  handoff_lines="$handoff_lines$dir_line
"
  # Every directory found keeps its own index; the location was checked above. Only one with a line
  # in the list is worth a pointer.
  case "$d" in /*) clean_path "$d"; d=$cleaned ;; *) continue ;; esac
  case "$checked_dirs" in *"$nl$d$nl"*) continue ;; esac
  checked_dirs="$checked_dirs$d$nl"
  refresh_index "$d" && [ -n "$dir_line" ] && listed_index=1
done <<EOF_DIRS
$handoff_dirs
EOF_DIRS

if [ -n "$chain_handoffs" ]; then
  ctx="$ctx
Handoff documents kept by the previous session(s) (nearest session first; the first one is the document to read):"
  while IFS= read -r p; do
    ctx="$ctx
  $p"
  done <<EOF_CHAIN
$chain_handoffs
EOF_CHAIN
fi

have_dir_lines=0
[ -n "$(printf '%s' "$handoff_lines" | tr -d '[:space:]')" ] && have_dir_lines=1
if [ "$have_dir_lines" -eq 1 ]; then
  ctx="$ctx
Handoff documents (newest per directory, absolute paths):
$(printf '%s' "$handoff_lines")"
fi
if [ -z "$index_pointer" ] && [ "$listed_index" -eq 1 ]; then
  index_pointer="Handoff index: index.tsv in listed handoff directories where one could be built ($index_columns)"
fi
ctx="$ctx${index_pointer:+$nl$index_pointer}${no_jq_note:+$nl$no_jq_note}"

# The chain decides what to read whether or not the per-directory scan covers the directory its
# documents are in (a document under a pruned directory such as .worktrees is in the chain list
# only). "None found" is said only when both lists are empty.
if [ -n "$chain_handoffs" ]; then
  if [ "$have_dir_lines" -eq 1 ]; then
    neighbours=" other sessions may be running in this directory, so a newer file in the per-directory list is not necessarily this session's."
  else
    neighbours=" it is the document even though it lies outside the directories scanned for the per-directory list."
  fi
  ctx="$ctx
Now: before asking the user what they were working on, read the first document listed under \"kept by the previous session(s)\" with the seamless:restore skill;$neighbours Right after that, invoke the seamless:save skill once to load its rules."
elif [ "$have_dir_lines" -eq 1 ]; then
  if [ -n "$prev_id" ]; then
    why="no handoff document could be matched to the previous session on record"
  else
    why="this session has no predecessor on record"
  fi
  ctx="$ctx
Now: $why, so none of the documents listed is known to be this session's, and other sessions may be working on them. Do not restore one on your own: if the user refers to earlier work, ask which document applies and restore only that one with the seamless:restore skill."
else
  ctx="$ctx
Handoff documents: none found $search_scope.
Now: if the user continues earlier work, use the lines above to form a hypothesis and confirm it with one precise question."
fi

ctx="$ctx
Standing rule: keep a living handoff. Before any work, invoke the seamless:save skill once if not already loaded in this session. Follow its rules on when to write; loading them is not an update."

# One visible line for the user (additionalContext goes to the model only), so it is obvious that
# the mechanism fired and that the session is waiting for a message. systemMessage is a top-level
# field of the hook output, not part of hookSpecificOutput; Claude Code ignores it elsewhere.
handoff_count=$(printf '%s' "$handoff_lines" | grep -c '^  ' 2>/dev/null | tr -d ' ')
if [ -n "$prev_id" ]; then
  prev_summary="previous session on record"
elif [ "$source" = "clear" ]; then
  prev_summary="cleared session not on record"
else
  prev_summary="new session, no predecessor"
fi
if [ "${handoff_count:-0}" -gt 0 ]; then
  if [ "$handoff_count" -eq 1 ]; then dirs_word="directory"; else dirs_word="directories"; fi
  if [ -n "$prev_id" ]; then next_step="resume"; else next_step="continue"; fi
  msg="seamless: $prev_summary, $handoff_count handoff $dirs_word listed. Send any message to $next_step."
elif [ -n "$chain_handoffs" ]; then
  kept_count=$(printf '%s\n' "$chain_handoffs" | grep -c . | tr -d ' ')
  msg="seamless: $prev_summary, $kept_count handoff document(s) kept by it listed. Send any message to resume."
else
  msg="seamless: $prev_summary, no handoff documents. Send any message to continue."
fi
if [ "$have_jq" -eq 0 ]; then
  msg="$msg jq is not installed: previous-session details unavailable (brew install jq / apt install jq). $no_jq_note"
fi

# Only the default search warns about old files in the startup directory.
if [ -z "$override" ] && [ -d "$start_dir/.claude/handoffs" ]; then
  for legacy in "$start_dir/.claude/handoffs/"*.md; do
    [ -f "$legacy" ] || continue
    msg="$msg
seamless 0.6.0 does not read .claude/handoffs/ in the startup directory. Move it to .seamless/handoffs/ (README: Upgrading from 0.5)."
    break
  done
fi

# SEAMLESS_VERBOSE=1 shows the user the whole block the model receives, for debugging. The UI
# truncates systemMessage at 4000 characters, so the standing rule at the end may be cut off.
case "${SEAMLESS_VERBOSE:-}" in
  1|true|yes) msg="$msg
$ctx" ;;
esac

emit "$ctx" "$msg"
exit 0

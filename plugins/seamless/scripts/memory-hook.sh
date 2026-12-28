#!/bin/sh
# SessionStart and PostToolUse hook for the handoff memory. POSIX sh.
#
# Decides whether Node is needed at all and hands the event on to dist/hook.js. Nearly every tool
# call has nothing to do with handoffs, so the same test as in post-tool-index.sh comes first: the
# raw input names "handoffs", SEAMLESS_HANDOFF_DIR or that directory.
#
# Without a Node that can run the memory, a session start says so in one line and a tool call says
# nothing. It always exits 0: the memory must not disturb the session.
#
# Usage: memory-hook.sh start|tool

input=$(cat)
[ "${SEAMLESS_MEMORY:-}" != off ] || exit 0

case "$0" in */*) script_dir=${0%/*} ;; *) script_dir=. ;; esac

if [ "${1:-}" = tool ]; then
  case "$input" in
    *handoffs*|*SEAMLESS_HANDOFF_DIR*) ;;
    *)
      [ -n "${SEAMLESS_HANDOFF_DIR:-}" ] && [ -r "$script_dir/handoff-paths.sh" ] || exit 0
      . "$script_dir/handoff-paths.sh"
      resolve_handoff_scope "${CLAUDE_PROJECT_DIR:-$PWD}"
      case "$input" in *"$override"*) ;; *) exit 0 ;; esac
      ;;
  esac
fi

hook=$script_dir/../dist/hook.js
[ -r "$hook" ] || exit 0

# dist/hook.js itself exits 0 in every Node that can load it.
if command -v node >/dev/null 2>&1 && output=$(printf '%s' "$input" | node "$hook" 2>/dev/null); then
  [ -z "$output" ] || printf '%s\n' "$output"
elif [ "${1:-}" = start ]; then
  line='seamless: the handoff memory is not working: it needs Node 22.16 or later as \"node\" on the PATH. Handoffs work without it; SEAMLESS_MEMORY=off silences this line.'
  printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$line" "$line"
fi
exit 0

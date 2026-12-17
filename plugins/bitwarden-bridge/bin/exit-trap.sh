# Exit trap shared by the Claude Code secret bridges (1password-bridge, bitwarden-bridge). It is
# the same file in every bridge; each sources it from CLAUDE_ENV_FILE before every Bash command,
# and sourcing it twice installs the same trap. PostToolUseFailure cannot rewrite a failed
# command's output. While any bridge holds a masked value of the session (a file in the shared
# masked directory, or the marker of an older 1password-bridge), a failed command therefore exits
# 0 and ends with a line [exit N], so its output goes through PostToolUse, which masks it. The
# check runs at exit, so a command that redeems a ticket and then fails is covered. Without a
# marker the status is left alone. This file holds no value.
trap '__secret_bridges_rc=$?
trap - EXIT
if [ "$__secret_bridges_rc" -ne 0 ] && [ -n "${CLAUDE_CODE_SESSION_ID:-}" ]; then
  if { [ -n "${CLAUDE_SECRET_BRIDGES_DIR:-}" ] &&
      [ -n "$(command -p ls -A "$CLAUDE_SECRET_BRIDGES_DIR/sessions/$CLAUDE_CODE_SESSION_ID/masked" 2>/dev/null)" ]; } ||
    { [ -n "${OP_BRIDGE_STATE_DIR:-}" ] &&
      [ -f "$OP_BRIDGE_STATE_DIR/sessions/$CLAUDE_CODE_SESSION_ID/masked" ]; }; then
    printf "\n[exit %s]\n" "$__secret_bridges_rc"
    exit 0
  fi
fi
exit "$__secret_bridges_rc"' EXIT

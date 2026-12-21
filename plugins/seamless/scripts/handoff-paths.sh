#!/bin/sh
# Shared by the seamless hooks and the index builder: where handoffs live, which directories are in
# scope and may get an index, whether an index is current, and the guarded build. POSIX sh, sourced
# only. The caller sets script_dir to the directory of this file. Functions return values in
# variables, so that a check of thirty directories does not cost a process for every path.

nl='
'
tab=$(printf '\t')
cr=$(printf '\r')
index_header=$(printf 'date\tmodified\tstatus\ttask\tticket\tfile\tprevious\tnext\trelated\tstarted\ttags\tsummary')

clean_path() {
  # Absolute path $1 -> $cleaned: no empty, "." or ".." segments and no trailing slash. Lexical
  # only: the path need not exist, and symlinks must not change the result.
  cl_rest=$1/
  cleaned=""
  while [ -n "$cl_rest" ]; do
    cl_segment=${cl_rest%%/*}
    cl_rest=${cl_rest#*/}
    case "$cl_segment" in
      ''|.) ;;
      ..) cleaned=${cleaned%/*} ;;
      *) cleaned="$cleaned/$cl_segment" ;;
    esac
  done
  cleaned=${cleaned:-/}
}

resolve_handoff_scope() {
  # From startup directory $1 and the environment, all cleaned:
  #   scope_start  the startup directory
  #   override     SEAMLESS_HANDOFF_DIR, empty when unset
  #   location     the directory new handoffs go to
  #   scope_home   $HOME, where the ancestor search stops
  clean_path "${HOME:-}"
  scope_home=$cleaned
  case "$1" in
    /*) clean_path "$1" ;;
    *) clean_path "$PWD/$1" ;;
  esac
  scope_start=$cleaned
  override=${SEAMLESS_HANDOFF_DIR:-}
  case "$override" in
    ''|/*) ;;
    '~'|'~/'*) override="${HOME:-}${override#\~}" ;;
    *) override="$scope_start/$override" ;;
  esac
  if [ -n "$override" ]; then
    clean_path "$override"
    override=$cleaned
  elif [ -n "${AGENT_WORKING_DIR:-}" ]; then
    case "$AGENT_WORKING_DIR" in
      /*) clean_path "$AGENT_WORKING_DIR/workspace/handoffs" ;;
      *) clean_path "$scope_start/$AGENT_WORKING_DIR/workspace/handoffs" ;;
    esac
  else
    clean_path "$scope_start/.seamless/handoffs"
  fi
  location=$cleaned
}

in_handoff_scope() {
  # Whether cleaned directory $1 belongs to the handoff directories the SessionStart hook would
  # list. Decided from the path alone, without a walk; the directory need not exist. Needs
  # resolve_handoff_scope.
  case "$1" in *"$nl"*|*"$cr"*) return 1 ;; esac
  [ "$1" = "$location" ] && return 0
  [ -z "$override" ] || return 1
  case "$1" in */.seamless/handoffs) ;; *) return 1 ;; esac
  hs_root=${1%/.seamless/handoffs}
  hs_start=${scope_start%/}
  [ "$hs_root" = "$hs_start" ] && return 0
  case "$1" in
    "$hs_start"/*)
      # A descendant, as in the find of the SessionStart hook: at most seven levels down and
      # outside the pruned trees. That find also prunes a startup directory with such a name.
      hs_rest="${hs_start##*/}/${1#"$hs_start"/}/"
      hs_depth=-1
      while [ -n "$hs_rest" ]; do
        case "${hs_rest%%/*}" in
          .git|node_modules|worktrees|.worktrees|.terraform|vendor) return 1 ;;
        esac
        hs_rest=${hs_rest#*/}
        hs_depth=$(( hs_depth + 1 ))
      done
      [ "$hs_depth" -le 7 ]
      return ;;
  esac
  [ "${SEAMLESS_ANCESTORS:-}" != 0 ] || return 1
  while :; do
    hs_start=${hs_start%/*}
    [ -n "$hs_start" ] && [ "$hs_start" != "$scope_home" ] || return 1
    [ "$hs_root" = "$hs_start" ] && return 0
  done
}

index_eligible() {
  # Whether cleaned directory $1 may hold an index: it exists and is in the handoff scope.
  [ -d "$1" ] && in_handoff_scope "$1"
}

index_target() {
  # What index.tsv in directory $1 is: 0 an index of this plugin, 1 absent, 2 anything else, which
  # is never replaced or removed.
  it_file=${1%/}/index.tsv
  [ ! -L "$it_file" ] || return 2
  [ -e "$it_file" ] || return 1
  [ -f "$it_file" ] && [ -r "$it_file" ] || return 2
  { IFS= read -r it_line < "$it_file"; } 2>/dev/null || return 2
  [ "$it_line" = "$index_header" ] || return 2
}

encode_char() {
  # In $encoded, every character $1 becomes $2.
  ec_rest=$encoded
  encoded=""
  while :; do
    case "$ec_rest" in
      *"$1"*) encoded="$encoded${ec_rest%%"$1"*}$2"; ec_rest=${ec_rest#*"$1"} ;;
      *) break ;;
    esac
  done
  encoded="$encoded$ec_rest"
}

encode_name() {
  # File name $1 -> $encoded, as the builder writes it in the file column.
  encoded=$1
  case "$encoded" in *\\*|*"$tab"*|*"$nl"*|*"$cr"*) ;; *) return 0 ;; esac
  encode_char '\' '\\'
  encode_char "$tab" '\t'
  encode_char "$nl" '\n'
  encode_char "$cr" '\r'
}

sort_names() {
  # The final dot keeps trailing newlines out of reach of the command substitution. The locale goes
  # through env: with a plain assignment the shell switches its own locale too, and some bash
  # builds on macOS can crash when a subshell does that.
  env LC_ALL=C sort 2>/dev/null && printf .
}

index_state() {
  # Whether the index in directory $1 is current: 0 yes, 1 missing or stale, 2 not an index of
  # this plugin, 3 cannot tell. Current means that no source is newer than the index and that it
  # names exactly the files there. The names catch what mtimes cannot: a deletion, a rename, a
  # file copied in with an old mtime. No Markdown file is opened.
  index_target "$1"
  case $? in 1) return 1 ;; 2) return 2 ;; esac
  is_dir=${1%/}
  [ -r "$is_dir/" ] && [ -x "$is_dir/" ] || return 3
  is_sources=""
  for is_path in "$is_dir"/*.md; do
    [ -f "$is_path" ] && [ ! -L "$is_path" ] || continue
    [ "$is_path" -nt "$is_dir/index.tsv" ] && return 1
    encode_name "${is_path##*/}"
    is_sources="$is_sources$encoded$nl"
  done
  is_sources=$(printf '%s' "$is_sources" | sort_names) || return 3
  is_rows=$(env LC_ALL=C cut -f6 "$is_dir/index.tsv" 2>/dev/null && printf .) || return 3
  is_rows=${is_rows%.}
  is_rows=$(printf '%s' "${is_rows#*"$nl"}" | sort_names) || return 3
  [ "$is_sources" = "$is_rows" ] || return 1
}

build_index() {
  # Rebuild the index of eligible directory $1. Returns 0 when a usable index is in place. A failed
  # build leaves the old file; it is removed only when it is an index of this plugin and known to
  # be stale, so that nobody reads outdated rows.
  CLAUDE_PROJECT_DIR=$scope_start sh "$script_dir/handoff-index.sh" "$1" </dev/null >/dev/null 2>&1 \
    && return 0
  index_state "$1"
  case $? in
    0) return 0 ;;
    1) index_target "$1" && rm -f "${1%/}/index.tsv" 2>/dev/null ;;
  esac
  return 1
}

refresh_index() {
  # Rebuild the index of directory $1 only if it is missing or stale. Returns 0 when a usable
  # index is in place.
  index_eligible "$1" || return 1
  index_state "$1"
  case $? in
    0) return 0 ;;
    1) build_index "$1" ;;
    *) return 1 ;;
  esac
}

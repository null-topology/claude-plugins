#!/bin/sh
# Builds index.tsv for one handoff directory: a header and one row per handoff document, newest
# covered day first. POSIX sh and awk. Internal: the hooks run it through handoff-paths.sh.
#
# Every direct, regular, nonhidden *.md file gets a row, whatever its name or content. The whole
# index is rebuilt from the documents each time and replaced with an atomic rename, also when no
# byte changed: only the new mtime shows that the index is current after an edit that leaves the
# row as it was. The documents are never written. An index.tsv this plugin did not write is
# never replaced.
#
# A data row is kept to 500 characters because Claude Code's Grep tool hides longer lines. The
# summary is cut first, at a space and with an ellipsis; when less than 120 characters would be
# left for it, tags and then related tasks are dropped from the end.
#
# Usage: handoff-index.sh <absolute cleaned handoff directory>
# The directory must be in scope for the startup directory: CLAUDE_PROJECT_DIR, else the current
# directory. Exits 0 only after the index was published; prints nothing on success.

set -u
LC_ALL=C
export LC_ALL
umask 077

case "$0" in */*) script_dir=${0%/*} ;; *) script_dir=. ;; esac
. "$script_dir/handoff-paths.sh"

[ $# -eq 1 ] || exit 2
dir=$1
case "$dir" in /*) ;; *) exit 2 ;; esac
clean_path "$dir"
[ "$cleaned" = "$dir" ] || exit 2
resolve_handoff_scope "${CLAUDE_PROJECT_DIR:-$PWD}"

target_ok() {
  # Checked before the build and again right before the rename.
  index_eligible "$dir" && [ -r "$dir" ] && [ -x "$dir" ] || return 1
  index_target "$dir"
  [ $? -ne 2 ]
}
target_ok || exit 3

index_tmp=""
rows_tmp=""
dates_tmp=""
cleanup() {
  for tmp_file in "$index_tmp" "$rows_tmp" "$dates_tmp"; do
    [ -z "$tmp_file" ] || rm -f "$tmp_file"
  done
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Only the finished file is made next to the index, for the rename. The work files, which several
# processes write in turn, go to the system's temporary directory: on a directory shared with a
# container (seen with Docker Desktop) such a file can come back with lines missing.
index_tmp=$(mktemp "${dir%/}/.index.tsv.XXXXXXXX") || exit 4
rows_tmp=$(mktemp "${TMPDIR:-/tmp}/seamless-rows.XXXXXXXX") || exit 4
dates_tmp=$(mktemp "${TMPDIR:-/tmp}/seamless-dates.XXXXXXXX") || exit 4

# The stat flavour is detected once on a known file. On GNU and busybox "stat -f" describes the
# file system, so the exit code alone does not tell them apart: the output must be a date.
stat_flavour=""
detect_stat() {
  stat_probe=$(stat -f '%Sm' -t '%Y-%m-%d' "$script_dir/handoff-paths.sh" 2>/dev/null) || stat_probe=""
  case "$stat_probe" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) stat_flavour=bsd; return 0 ;;
  esac
  stat_probe=$(stat -c '%y' "$script_dir/handoff-paths.sh" 2>/dev/null) || return 1
  case "$stat_probe" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*) stat_flavour=gnu; return 0 ;;
  esac
  return 1
}

project() {
  # Append one row per document to $rows_tmp. The dates file has one line per argument, in order.
  # The grammar is the front matter contract of the save skill, not general YAML; what does not
  # fit it leaves its cell empty or shows as plain text, and never drops the row.
  if [ "$stat_flavour" = bsd ]; then
    stat -f '%Sm' -t '%Y-%m-%d' "$@" > "$dates_tmp" || return 1
  else
    stat -c '%y' "$@" > "$dates_tmp" || return 1
  fi
  awk '
    function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s); return s }
    function is_day(s) { return s ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/ }

    # The day of a date or of a timestamp such as 2026-12-15T21:20:00Z; "" for anything else.
    function day_of(s,   d) {
      d = substr(s, 1, 10); s = substr(s, 11)
      if (s !~ /^(([Tt]|[ \t]+)[0-9][0-9]?:[0-9][0-9](:[0-9][0-9]([.][0-9]*)?)?[ \t]*([Zz]|[-+][0-9][0-9]?(:?[0-9][0-9])?)?)?$/) return ""
      return is_day(d) ? d : ""
    }

    # Characters, not bytes: in the C locale every byte but a UTF-8 continuation starts one.
    function chars(s) { gsub(/[\200-\277]/, "", s); return length(s) }

    function encode(s, in_list,   out, c) {
      out = ""
      while (match(s, /[\\\t\n\r,]/)) {
        c = substr(s, RSTART, 1)
        out = out substr(s, 1, RSTART - 1)
        if (c == "\\") out = out "\\\\"
        else if (c == "\t") out = out "\\t"
        else if (c == "\n") out = out "\\n"
        else if (c == "\r") out = out "\\r"
        else out = out (in_list ? "\\," : ",")
        s = substr(s, RSTART + 1)
      }
      return out s
    }

    # Decode the quoted scalar s starts with. closed: it has a closing quote; after: what follows.
    function unquote(s,   q, out, c) {
      q = substr(s, 1, 1); s = substr(s, 2); out = ""; closed = 0; after = ""
      while (match(s, /["\\\047]/)) {
        c = substr(s, RSTART, 1)
        out = out substr(s, 1, RSTART - 1)
        s = substr(s, RSTART + 1)
        if (c == q) {
          if (q != "\047" || substr(s, 1, 1) != q) { closed = 1; after = s; return out }
          out = out q; s = substr(s, 2)
        } else if (c == "\\" && q == "\"") {
          c = substr(s, 1, 1); s = substr(s, 2)
          if (c == "\"" || c == "\\") out = out c
          else if (c == "t") out = out "\t"
          else if (c == "n") out = out "\n"
          else if (c == "r") out = out "\r"
          else out = out "\\" c
        } else out = out c
      }
      return ""
    }

    function blank(s) { return s ~ /^[ \t]*$/ || s ~ /^[ \t]+#/ }

    # A scalar that may be followed by a comment. s still has the whitespace after the separator.
    # An unquoted YAML null is no value.
    function scalar(s,   v) {
      v = s; sub(/^[ \t]+/, "", v)
      if (v ~ /^["\047]/) { v = unquote(v); return closed && blank(after) ? v : "" }
      if (match(s, /[ \t]#/)) s = substr(s, 1, RSTART - 1)
      s = trim(s)
      return s == "null" || s == "~" ? "" : s
    }

    # Free text (summary, task): a "#" belongs to it, and so do quotes that do not enclose all of it.
    function text(s,   v) {
      s = trim(s)
      if (s ~ /^["\047]/) {
        v = unquote(s)
        if (!closed) return ""
        if (after == "") return v
      }
      return s ~ /^([|>][-+0-9]*|null|~)$/ ? "" : s
    }

    function clear(k) { if (k == "tags") tags = 0; else rels = 0 }
    function add_item(k, s) {
      if (s == "") return
      if (k == "tags") tag[++tags] = encode(s, 1); else rel[++rels] = encode(s, 1)
    }
    function plain_item(s) { s = scalar(s); return s ~ /^[[{]/ ? "" : s }

    # "[a, b]" without its opening bracket. Added only once the whole list has proved well formed.
    function flow(k, s,   n, item, v, quoted, comma, end, i) {
      n = 0
      do {
        v = s; sub(/^[ \t]+/, "", v)
        quoted = v ~ /^["\047]/
        if (quoted) { v = unquote(v); if (!closed) return; s = after }
        comma = index(s, ","); end = index(s, "]")
        if (!end) return
        if (comma && comma < end) end = comma
        else comma = 0
        if (!quoted) v = plain_item(substr(s, 1, end - 1))
        else if (!blank(substr(s, 1, end - 1))) v = ""
        item[++n] = v
        s = substr(s, end + 1)
      } while (comma)
      if (!blank(s)) return
      clear(k)
      for (i = 1; i <= n; i++) add_item(k, item[i])
    }

    function meta(line,   p, k, v) {
      if (line ~ /^[ \t]/) {
        if (list != "" && line ~ /^[ \t]+-[ \t]/) {
          sub(/^[ \t]+-/, "", line)
          add_item(list, line ~ /^[ \t]*["\047]/ ? scalar(line) : plain_item(line))
        }
        return
      }
      if (line == "" || line ~ /^#/) return
      list = ""
      if (line !~ /^[A-Za-z_][A-Za-z0-9_-]*:/) return
      p = index(line, ":"); k = substr(line, 1, p - 1); line = substr(line, p + 1)
      if (k == "summary") { v = text(line); if (v != "") summary = v }
      else if (k == "task") { v = text(line); if (v != "") task = v }
      else if (k == "tags" || k == "related") {
        v = line; sub(/^[ \t]+/, "", v)
        if (substr(v, 1, 1) == "[") flow(k, substr(v, 2))
        else if (blank(line)) { clear(k); list = k }
      }
      else if (k == "status") { v = scalar(line); if (v == "active" || v == "frozen" || v == "done") status = v }
      else if (k == "date") { v = day_of(scalar(line)); if (v != "") date = v }
      else if (k == "started") { v = day_of(scalar(line)); if (v != "") started = v }
      else if (k == "ticket") { v = scalar(line); if (v != "") ticket = v }
      else if (k == "previous") { v = scalar(line); if (v != "") prev = v }
      else if (k == "next") { v = scalar(line); if (v != "") succ = v }
    }

    # Whether this body line is the H1. Fences are skipped as in the heading command of restore.
    function heading(line,   s, i, ch, n, rest) {
      s = line; i = 0
      while (i < 3 && substr(s, 1, 1) == " ") { s = substr(s, 2); i++ }
      ch = substr(s, 1, 1); n = 0
      if (ch == "`" || ch == "~") while (substr(s, n + 1, 1) == ch) n++
      rest = substr(s, n + 1)
      if (fence != "") { if (ch == fence && n >= fence_size && rest ~ /^[ \t]*$/) fence = ""; return 0 }
      if (n >= 3 && !(ch == "`" && index(rest, "`"))) { fence = ch; fence_size = n; return 0 }
      return line ~ /^# /
    }

    # The metadata of one document and, when it has no summary, its H1. Lines 2-40 may hold keys;
    # without a closing fence line 41 belongs to neither part. Returns 0 on a read error.
    function read_document(path,   line, rc, n, in_meta) {
      date = status = task = ticket = prev = succ = started = summary = list = fence = ""
      tags = rels = n = in_meta = 0
      while ((rc = (getline line < path)) > 0) {
        n++
        sub(/\r$/, "", line)
        if (n == 1 && line == "---") in_meta = 1
        else if (in_meta) {
          if (line == "---" || n > 40) in_meta = 0
          else meta(line)
        }
        else if (summary != "") break
        else if (heading(line)) { summary = trim(substr(line, 3)); break }
      }
      if (rc >= 0) close(path)
      return rc >= 0
    }

    function join(cells, n,   i, out) {
      out = ""
      for (i = 1; i <= n; i++) out = out (i > 1 ? "," : "") cells[i]
      return out
    }

    # Cut s at the last space that leaves room for the text before it and an ellipsis (U+2026).
    function cut(s, room,   i, n, c, seen, last) {
      if (s == "" || chars(s) <= room) return s
      s = substr(s, 1, room > 0 ? 4 * room + 4 : 1)
      n = length(s); seen = last = 0
      for (i = 1; i <= n; i++) {
        c = substr(s, i, 1)
        if (c !~ /[\200-\277]/) seen++
        if (seen > room) break
        if (c == " ") last = i
      }
      return (last ? substr(s, 1, last - 1) : "") "\342\200\246"
    }

    function emit(file, modified,   head, room) {
      if (date == "") {
        if (file ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-.+[.]md$/) date = substr(file, 1, 10)
        else if (file ~ /^handoff-.+-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][.]md$/)
          date = substr(file, length(file) - 12, 10)
      }
      head = date "\t" modified "\t" status "\t" encode(task) "\t" encode(ticket) "\t" encode(file) \
        "\t" encode(prev) "\t" encode(succ) "\t"
      room = 500 - chars(head "\t" started "\t\t" join(rel, rels) join(tag, tags))
      while (room < 120 && tags > 0) { room += chars(tag[tags]) + (tags > 1); tags-- }
      while (room < 120 && rels > 0) { room += chars(rel[rels]) + (rels > 1); rels-- }
      print head join(rel, rels) "\t" started "\t" join(tag, tags) "\t" cut(encode(summary), room)
    }

    BEGIN {
      dates = ARGV[1]
      for (a = 2; a < ARGC; a++) {
        if ((getline day < dates) <= 0) exit 1
        day = substr(day, 1, 10)
        if (!is_day(day) || !read_document(ARGV[a])) exit 1
        name = ARGV[a]; sub(/^.*\//, "", name)
        emit(name, day)
      }
      exit ((getline day < dates) > 0)
    }
  ' "$dates_tmp" "$@" >> "$rows_tmp"
}

# Batches of 64 keep the argument list short whatever the number of documents.
total=0
set --
for file in "${dir%/}"/*.md; do
  [ -f "$file" ] && [ ! -L "$file" ] || continue
  if [ "$total" -eq 0 ]; then detect_stat || exit 5; fi
  total=$(( total + 1 ))
  set -- "$@" "$file"
  [ $# -eq 64 ] || continue
  project "$@" || exit 5
  set --
done
if [ $# -gt 0 ]; then project "$@" || exit 5; fi

{ printf '%s\n' "$index_header" && sort -t "$tab" -k1,1r -k6,6 "$rows_tmp"; } > "$index_tmp" || exit 6
# A write cut short, on a full disk for example, does not always show in an exit code.
lines=$(wc -l < "$index_tmp") || exit 6
[ "$lines" -eq $(( total + 1 )) ] || exit 6

target_ok || exit 3
mv -f "$index_tmp" "${dir%/}/index.tsv" || exit 7
index_tmp=""
exit 0

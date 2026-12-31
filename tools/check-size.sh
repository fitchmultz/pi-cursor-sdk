#!/bin/sh
set -eu
LC_ALL=C
export LC_ALL

usage() {
  printf '%s\n' \
    'Usage: check-size.sh [--root <dir>] [--record <path>] [--overrides <path>]' \
    >&2
}

root_arg=
record_arg=
overrides_arg=

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --root)
      [ "$#" -ge 2 ] || { printf 'Option --root requires a value.\n' >&2; exit 1; }
      root_arg=$2
      shift 2
      ;;
    --record)
      [ "$#" -ge 2 ] || { printf 'Option --record requires a value.\n' >&2; exit 1; }
      record_arg=$2
      shift 2
      ;;
    --overrides)
      [ "$#" -ge 2 ] || { printf 'Option --overrides requires a value.\n' >&2; exit 1; }
      overrides_arg=$2
      shift 2
      ;;
    *)
      printf 'Unknown argument: %s\n' "$1" >&2
      usage
      exit 1
      ;;
  esac
done

case "$record_arg" in
  ''|/*) ;;
  *) record_arg="$(pwd -P)/$record_arg" ;;
esac
case "$overrides_arg" in
  ''|/*) ;;
  *) overrides_arg="$(pwd -P)/$overrides_arg" ;;
esac

if [ -n "$root_arg" ]; then
  cd "$root_arg"
  repo_root=$(pwd -P)
else
  repo_root=$(git rev-parse --show-toplevel)
  cd "$repo_root"
fi

record_file=${record_arg:-.fitchhub/standards-record.json}
overrides_file=${overrides_arg:-.fitchhub/size-overrides.tsv}

tmp=
overrides_tmp=
safe_tmp=
cleanup() {
  [ -z "${tmp:-}" ] || rm -f -- "$tmp"
  [ -z "${overrides_tmp:-}" ] || rm -f -- "$overrides_tmp"
  [ -z "${safe_tmp:-}" ] || rm -f -- "$safe_tmp"
  trap - EXIT INT TERM
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

tmp=$(mktemp)
overrides_tmp=$(mktemp)
safe_tmp=$(mktemp)

if [ -f "$record_file" ] && ! command -v node >/dev/null 2>&1; then
  if grep -q '"sizeOverrides"' "$record_file"; then
    printf '%s: node is required to read sizeOverrides.\n' "$record_file" >&2
    exit 1
  fi
elif [ -f "$record_file" ]; then
  node -e '
    const fs = require("node:fs");
    const raw = fs.readFileSync(process.argv[1], "utf8");
    const doc = JSON.parse(raw);
    if (Array.isArray(doc.sizeOverrides)) {
      for (const item of doc.sizeOverrides) {
        if (
          item &&
          typeof item.path === "string" &&
          Number.isSafeInteger(item.maxBytes) &&
          item.maxBytes >= 1
        ) {
          const ml =
            Number.isSafeInteger(item.maxLines) && item.maxLines >= 1
              ? item.maxLines
              : 0;
          process.stdout.write(
            item.path + "\t" + String(item.maxBytes) + "\t" + String(ml) + "\n"
          );
        }
      }
    }
  ' "$record_file" >> "$overrides_tmp"
fi

if [ -f "$overrides_file" ]; then
  awk '
    /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
    { print }
  ' "$overrides_file" >> "$overrides_tmp"
fi

has_csproj=0
if git ls-files --cached --others --exclude-standard -- '*.csproj' | grep -q .; then
  has_csproj=1
fi

git ls-files -z --cached --others --exclude-standard --deduplicate > "$tmp"

[ -s "$tmp" ] || exit 0

# Both file reads and Git attribute lookups can follow a symlinked parent.
xargs -0 -n 64 sh -ec '
  count=$#
  for f do
    p="./$f"
    while [ "$p" != . ] && [ ! -L "$p" ]; do p=${p%/*}; done
    if [ "$p" = . ] && [ -f "./$f" ]; then
      set -- "$@" "$f"
    fi
  done
  shift "$count"
  [ "$#" -gt 0 ] || exit 0

  # Git quotes multiline paths and emits one line per requested attribute in order.
  attrs=$(git check-attr linguist-generated linguist-vendored size-exempt -- "$@")
  for f do
    exempt=0
    for _ in 1 2 3; do
      IFS= read -r attr
      case "${attr##*: }" in
        [Ss][Ee][Tt]|[Tt][Rr][Uu][Ee]|[Yy][Ee][Ss]|1|[Tt][Aa][Bb][Ll][Ee])
          exempt=1
          ;;
      esac
    done
    if [ "$exempt" -eq 0 ]; then
      printf "%s\000" "$f"
    fi
  done <<EOF
$attrs
EOF
' sh < "$tmp" > "$safe_tmp"

[ -s "$safe_tmp" ] || exit 0

if ! xargs -0 -n 64 sh -c '
ovfile=$1
has_csproj=$2
shift 2

nl="
"

is_go_generated() {
  gf=$1
  LC_ALL=C grep -q "DO NOT EDIT\." "./$gf" 2>/dev/null || return 1
  raw_b=$(wc -c < "./$gf")
  nonul_b=$(tr -d "\000" < "./$gf" | wc -c)
  [ "$raw_b" -eq "$nonul_b" ] || return 1
  awk '\''
    BEGIN { in_block = 0; found = 0 }
    {
      line = $0
      if (NR == 1) {
        sub(/^\357\273\277/, "", line)
      }
      sub(/\r$/, "", line)
      while (length(line) > 0) {
        if (in_block) {
          end_idx = index(line, "*/")
          if (end_idx == 0) {
            line = ""
            break
          }
          line = substr(line, end_idx + 2)
          in_block = 0
          continue
        }
        sub(/^[ \t]+/, "", line)
        if (length(line) == 0) {
          break
        }
        if (substr(line, 1, 2) == "/*") {
          line = substr(line, 3)
          in_block = 1
          continue
        }
        if (substr(line, 1, 2) == "//") {
          if (line ~ /^\/\/ Code generated .* DO NOT EDIT\.$/) {
            found = 1
            exit 0
          }
          line = ""
          break
        }
        exit 1
      }
    }
    END { exit(found ? 0 : 1) }
  '\'' "./$gf"
}

awk_prog='\''
  function load_maps(    line, parts, n) {
    if (ovfile != "") {
      while ((getline line < ovfile) > 0) {
        n = split(line, parts, "\t")
        if (n >= 2 && parts[1] != "") {
          ov_bytes[parts[1]] = parts[2] + 0
          if (n >= 3 && (parts[3] == "0" || parts[3] + 0 > 0)) {
            ov_lines[parts[1]] = parts[3] + 0
          }
        }
      }
      close(ovfile)
    }
  }
  function classify(f, fl,    kind, is_test, max_b, max_l) {
    kind = ""
    if (f ~ /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/) kind = "ts"
    else if (f ~ /\.rs$/) kind = "rs"
    else if (f ~ /\.(py|pyi)$/) kind = "py"
    else if (f ~ /\.go$/) kind = "go"
    else if (f ~ /\.cs$/) kind = "cs"
    else if (f ~ /\.swift$/) kind = "swift"
    else if (f ~ /\.(c|cpp|cc|cxx|m|mm|metal)$/) kind = "csrc"
    else if (f ~ /\.(h|hpp|hh|hxx|metalh)$/) kind = "chdr"
    else if (f ~ /\.css$/) kind = "css"
    else if (f ~ /\.(sh|bash|awk)$/) kind = "sh"
    else if (fl ~ /^#!/) {
      if (fl ~ /^#![[:space:]]*(\/usr\/bin\/env[[:space:]]+(-S[[:space:]]+)?)?([^[:space:]]*\/)?python(3(\.[0-9]+)?)?([[:space:]]|$)/) kind = "py"
      else if (fl ~ /^#![[:space:]]*(\/usr\/bin\/env[[:space:]]+(-S[[:space:]]+)?)?([^[:space:]]*\/)?node[0-9]*([[:space:]]|$)/) kind = "ts"
      else if (fl ~ /^#![[:space:]]*(\/usr\/bin\/env[[:space:]]+(-S[[:space:]]+)?)?([^[:space:]]*\/)?(sh|bash|dash)([[:space:]]|$)/) kind = "sh"
    }
    if (kind == "") return ""

    is_test = 0
    if (kind == "ts") {
      if (f ~ /(^|\/)(tests?|__tests__|test-support|test-fixtures)\// || f ~ /\.(test|spec|test-d|spec-d|test-support|test-fixtures)\.[cm]?[jt]sx?$/) is_test = 1
      max_l = is_test ? 2000 : 1000
    } else if (kind == "rs") {
      if (f ~ /(^|\/)(tests|benches)\// || f ~ /(^|\/)tests\.rs$/ || f ~ /_tests?\.rs$/) is_test = 1
      max_l = is_test ? 2000 : 1000
    } else if (kind == "py") {
      if (f ~ /(^|\/)tests\// || f ~ /(^|\/)test_[^\/]*\.py$/ || f ~ /_test\.py$/ || f ~ /(^|\/)conftest\.py$/) is_test = 1
      max_l = is_test ? 1800 : 900
    } else if (kind == "go") {
      if (f ~ /_test\.go$/) is_test = 1
      max_l = is_test ? 1800 : 900
    } else if (kind == "cs") {
      if (f ~ /(^|\/)(tests|[^\/]*Tests)\//) is_test = 1
      max_l = is_test ? 1800 : 900
    } else if (kind == "swift") {
      if (f ~ /(^|\/)Tests\// || f ~ /Tests\.swift$/) is_test = 1
      max_l = is_test ? 1600 : 800
    } else if (kind == "csrc") {
      if (f ~ /(^|\/)(tests?|benches)\// || f ~ /(_test|Tests?)\.(c|cpp|cc|cxx|m|mm|metal)$/) is_test = 1
      max_l = is_test ? 1600 : 800
    } else if (kind == "chdr") {
      if (f ~ /(^|\/)(tests?|benches)\// || f ~ /(_test|Tests?)\.(h|hpp|hh|hxx|metalh)$/) is_test = 1
      max_l = is_test ? 1600 : 500
    } else if (kind == "css") {
      if (f ~ /(^|\/)(tests?|__tests__)\//) is_test = 1
      max_l = is_test ? 2000 : 1200
    } else if (kind == "sh") {
      if (f ~ /(^|\/)tests?\// || f ~ /_test\.(sh|bash|awk)$/) is_test = 1
      max_l = is_test ? 1200 : 600
    }
    max_b = is_test ? 81920 : 49152
    return max_b " " max_l
  }
  BEGIN {
    load_maps()
    bad = 0
    if (single_bytes != "") {
      bytes[ARGV[1]] = single_bytes + 0
      start_idx = 1
    } else {
      start_idx = 2
    }
  }
  single_bytes == "" && FILENAME == "-" {
    if (FNR <= nfiles) {
      raw = $0
      sub(/^[[:space:]]+/, "", raw)
      idx = index(raw, " ")
      if (idx == 0) idx = index(raw, "\t")
      if (idx > 0) {
        b = substr(raw, 1, idx - 1) + 0
        rest = substr(raw, idx + 1)
        sub(/^[[:space:]]+/, "", rest)
        bytes[rest] = b
      }
    }
    next
  }
  FNR == 1 {
    first_line[FILENAME] = $0
  }
  {
    lines[FILENAME] = FNR
  }
  END {
    for (i = start_idx; i < ARGC; i++) {
      arg = ARGV[i]
      f = arg
      sub(/^\.\//, "", f)
      if (!(arg in bytes)) {
        printf "%s: failed to determine byte size\n", f > "/dev/stderr"
        bad = 1
        continue
      }
      b = bytes[arg]
      l = (arg in lines) ? lines[arg] : 0
      fl = (arg in first_line) ? first_line[arg] : ""
      spec = classify(f, fl)
      if (spec == "") continue
      split(spec, lim, " ")
      max_b = lim[1] + 0
      max_l = lim[2] + 0
      if (f in ov_bytes && ov_bytes[f] > 0) max_b = ov_bytes[f]
      if (f in ov_lines) max_l = ov_lines[f]
      if (b > max_b || (max_l > 0 && l > max_l)) {
        line_limit = max_l > 0 ? max_l : "unlimited"
        printf "%s: %d bytes (limit %d), %d lines (limit %s)\n", f, b, max_b, l, line_limit > "/dev/stderr"
        bad = 1
      }
    }
    exit bad
  }
'\''

rc=0
count=0
n=$#
while [ "$n" -gt 0 ]; do
  f=$1
  shift
  n=$((n - 1))

  case "$f" in
    .fitchhub/*|\
    pnpm-lock.yaml|*/pnpm-lock.yaml|Cargo.lock|*/Cargo.lock|uv.lock|*/uv.lock|\
    *.lock.json|package-lock.json|npm-shrinkwrap.json|\
    *.pb.go|*.g.cs|*.g.i.cs|*.Designer.cs|*.designer.cs|*.min.js|*.min.css|\
    *.d.ts|*.d.mts|*.d.cts)
      continue
      ;;
  esac

  if [ "$has_csproj" -eq 1 ]; then
    case "$f" in
      obj/*.cs|*/obj/*.cs|bin/Debug/*.cs|bin/Release/*.cs|*/bin/Debug/*.cs|*/bin/Release/*.cs)
        continue
        ;;
    esac
  fi

  case "$f" in
    *.ts|*.tsx|*.mts|*.cts|*.js|*.jsx|*.mjs|*.cjs|\
    *.rs|*.py|*.pyi|*.cs|*.swift|\
    *.c|*.cpp|*.cc|*.cxx|*.m|*.mm|*.metal|\
    *.h|*.hpp|*.hh|*.hxx|*.metalh|\
    *.css|*.sh|*.bash|*.awk)
      ;;
    *.go)
      if is_go_generated "$f"; then
        continue
      fi
      ;;
    *)
      shebang=
      { IFS= read -r shebang || :; } < "./$f" || exit 1
      case "$shebang" in
        "#!"*python*|"#!"*node*|"#!"*sh*)
          ;;
        *)
          continue
          ;;
      esac
      ;;
  esac

  case "$f" in
    *"$nl"*)
      sb=$(wc -c < "./$f")
      if ! awk -v ovfile="$ovfile" -v single_bytes="$sb" "$awk_prog" "./$f"; then
        rc=1
      fi
      continue
      ;;
  esac

  set -- "$@" "./$f"
  count=$((count + 1))
done

if [ "$count" -gt 0 ]; then
  if ! wc -c -- "$@" | awk -v ovfile="$ovfile" -v nfiles="$count" -v single_bytes="" "$awk_prog" - "$@"; then
    rc=1
  fi
fi

exit "$rc"
' sh "$overrides_tmp" "$has_csproj" < "$safe_tmp"; then
  exit 1
fi

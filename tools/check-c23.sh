#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

tmp_dir=""
cleanup() {
	trap - EXIT INT TERM
	if [[ -n "$tmp_dir" ]]; then
		rm -rf -- "$tmp_dir"
	fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
tmp_dir="$(mktemp -d)"

cc="${CC:-clang}"
analyzer="${ANALYZER:-}"
if [[ -z "$analyzer" ]]; then
	case "$("$cc" --version)" in
		*clang*) analyzer="$cc" ;;
		*) analyzer=clang ;;
	esac
fi
warn=(
	-std=c23 -Wall -Wextra -Werror -Wpedantic -Wswitch-enum -Wformat=2
	-Wmissing-prototypes -Wundef -Wconversion -Wsign-conversion -Wshadow
)
sanitize=(
	"-fsanitize=address,undefined,vptr,float-divide-by-zero"
	-fno-sanitize-recover=all -fno-omit-frame-pointer
)
debug=(-O0 -g3)
release=(-O2 -DNDEBUG)

runtime_check=./test/fixtures/compat-c23-check.c
files=()
git ls-files -z --deduplicate --cached --others --exclude-standard -- '*.[ch]' > "$tmp_dir/paths"
while IFS= read -r -d '' path; do
	files+=("./$path")
done < "$tmp_dir/paths"

printf 'Checking C23 formatting and banned calls\n'
clang-format --dry-run --Werror -- "${files[@]}"
LC_ALL=C awk -f tools/check-c23-banned.awk "${files[@]}"

check_mode() {
	local mode="$1" file
	shift
	printf 'Checking C23 headers, VLAs, debug/release builds, and fatal sanitizers (%s)\n' "$mode"
	for file in "${files[@]}"; do
		case "$file" in
			*.h) "$cc" "${warn[@]}" "$@" -Werror=vla -x c -fsyntax-only -include "$file" /dev/null ;;
			*.c)
				"$cc" "${warn[@]}" "$@" -Werror=vla -fsyntax-only "$file"
				"$cc" "${warn[@]}" "$@" "${debug[@]}" -c "$file" -o "$tmp_dir/check.o"
				"$cc" "${warn[@]}" "$@" "${release[@]}" -c "$file" -o "$tmp_dir/check.o"
				;;
		esac
	done
	"$cc" "${warn[@]}" "$@" "${debug[@]}" "${sanitize[@]}" "$runtime_check" -o "$tmp_dir/compat"
	"$tmp_dir/compat"
	"$cc" "${warn[@]}" "$@" "${release[@]}" "${sanitize[@]}" "$runtime_check" -o "$tmp_dir/compat"
	"$tmp_dir/compat"
}
check_mode native
check_mode fallback -DCOMPAT_C23_FORCE_FALLBACK

printf 'Checking that fallback checked arithmetic rejects bool\n'
if LC_ALL=C "$cc" "${warn[@]}" -DCOMPAT_C23_FORCE_FALLBACK -DCOMPAT_C23_TEST_REJECT_BOOL \
	-fsyntax-only "$runtime_check" > "$tmp_dir/reject-bool.log" 2>&1; then
	printf 'Expected fallback ckd_add to reject a bool operand\n' >&2
	exit 1
fi
if ! grep -Eq 'array size is negative|size of unnamed array is negative' "$tmp_dir/reject-bool.log"; then
	printf 'Expected the negative-array-size diagnostic for a bool operand\n' >&2
	cat "$tmp_dir/reject-bool.log" >&2
	exit 1
fi

printf 'Running Clang Static Analyzer on C23 release sources\n'
for file in "${files[@]}"; do
	if [[ "$file" == *.c ]]; then
		"$analyzer" "${warn[@]}" "${release[@]}" --analyze \
			-Xanalyzer -analyzer-output=text -Xanalyzer -analyzer-werror "$file" -o /dev/null
	fi
done
printf 'C23 checks passed\n'

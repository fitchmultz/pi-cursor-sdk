#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" != "pack" ]]; then
	printf 'fake npm only supports pack, got: %s\n' "$*" >&2
	exit 64
fi

destination=""
shift
while (( $# )); do
	case "$1" in
		--pack-destination)
			(( $# >= 2 )) || {
				printf 'missing --pack-destination value\n' >&2
				exit 64
			}
			destination="$2"
			shift 2
			;;
		*)
			shift
			;;
	esac
done

[[ -n "$destination" ]] || {
	printf 'missing --pack-destination\n' >&2
	exit 64
}
[[ -n "${FAKE_NPM_MARKER:-}" ]] || {
	printf 'missing FAKE_NPM_MARKER\n' >&2
	exit 64
}

mkdir -p "$destination/.fake/package"
printf '{"name":"fake-package","version":"1.0.0"}\n' >"$destination/.fake/package/package.json"
tar -czf "$destination/fake-package-1.0.0.tgz" -C "$destination/.fake" package
printf 'pack\n' >"$FAKE_NPM_MARKER"

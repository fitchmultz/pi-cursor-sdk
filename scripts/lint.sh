#!/usr/bin/env bash
set -euo pipefail

shopt -s nullglob
if ! shellcheck --version | grep -Fx 'version: 0.12.0'; then
	printf 'Install ShellCheck 0.12.0 to lint scripts and workflow steps.\n' >&2
	exit 1
fi

case "${1:-}" in
	shell)
		scripts=(scripts/*.sh scripts/lib/*.sh tools/*.sh)
		(( ${#scripts[@]} > 0 )) || exit 1
		for script in "${scripts[@]}"; do
			first_line=""
			IFS= read -r first_line <"$script" || true
			case "$first_line" in
				"#!/bin/sh"|"#!/bin/sh "*|"#!/usr/bin/env sh"|"#!/usr/bin/env sh "*)
					sh -n "$script"
					;;
				*)
					bash -n "$script"
					;;
			esac
		done
		shellcheck "${scripts[@]}"
		;;
	workflows)
		if ! actionlint --version | grep -Fx '1.7.12'; then
			printf 'Install actionlint 1.7.12 to lint workflows.\n' >&2
			exit 1
		fi
		workflows=(.github/workflows/*.yml .github/workflows/*.yaml)
		(( ${#workflows[@]} > 0 )) || exit 1
		actionlint -shellcheck "$(command -v shellcheck)" "${workflows[@]}"
		;;
	*)
		printf 'Usage: bash scripts/lint.sh shell|workflows\n' >&2
		exit 2
		;;
esac

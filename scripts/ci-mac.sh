#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
	printf 'Usage: bash scripts/ci-mac.sh <suite>\n' >&2
	exit 2
fi

suite="$1"
official_version="latest"
expected_installer_sha256=""
case "$suite" in
	native-platforms)
		;;
	native-platforms.*)
		suite_suffix="${suite#native-platforms.}"
		official_version="${suite_suffix%.*}"
		expected_installer_sha256="${suite_suffix##*.}"
		semver_re='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
		sha256_re='^[a-f0-9]{64}$'
		if [ "$official_version" = "$suite_suffix" ] ||
			! LC_ALL=C grep -Eq "$semver_re" <<<"$official_version" ||
			! LC_ALL=C grep -Eq "$sha256_re" <<<"$expected_installer_sha256"; then
			printf 'Invalid official Pi version or installer SHA-256 in macOS suite: %s\n' "$suite" >&2
			exit 2
		fi
		;;
	*)
		printf 'Unknown macOS CI suite: %s\n' "$suite" >&2
		exit 2
		;;
esac

export PI_OFFLINE=1
export PI_CURSOR_SETTING_SOURCES=none
export GIT_TERMINAL_PROMPT=0
if [ -z "${GH_TOKEN:-}" ]; then
	unset GH_TOKEN
fi
# Native host tests create nested Unix sockets; keep the POSIX root short on macOS.
work_tmp="$(mktemp -d /tmp/pcmac.XXXXXXXX)"
evidence_dir="$work_tmp/native-host"
automation_dir="$work_tmp/automation"

cleanup() {
	local rc=$?
	trap - EXIT INT TERM
	if [ "$rc" -ne 0 ] && [ -d "$evidence_dir" ]; then
		node --input-type=module -e '
			import fs from "node:fs";
			import path from "node:path";
			import { scrubSensitiveText } from "./shared/cursor-sensitive-text.mjs";

			const evidenceDir = process.argv[1];
			const readBounded = (filePath, maxBytes, fromEnd = false) => {
				try {
					const stat = fs.statSync(filePath);
					if (!stat.isFile()) return null;
					const text = fs.readFileSync(filePath, "utf8");
					const clipped =
						text.length <= maxBytes
							? text
							: fromEnd
								? "...[truncated]\n" + text.slice(-maxBytes)
								: text.slice(0, maxBytes) + "\n...[truncated]";
					return scrubSensitiveText(clipped);
				} catch {
					return null;
				}
			};
			const official = readBounded(path.join(evidenceDir, "official.json"), 4096);
			if (official) {
				console.log("--- macOS failure evidence: official.json ---");
				console.log(official);
			}
			const resumeDir = path.join(evidenceDir, "same-file-resume");
			if (fs.existsSync(resumeDir)) {
				const entries = fs
					.readdirSync(resumeDir)
					.map((name) => {
						const full = path.join(resumeDir, name);
						try {
							const stat = fs.statSync(full);
							return stat.isFile() ? { name, full, mtimeMs: stat.mtimeMs } : null;
						} catch {
							return null;
						}
					})
					.filter((entry) => entry !== null)
					.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
				const diagnostics = entries.filter((entry) => !entry.name.startsWith("fixture-root-")).slice(0, 8);
				const fixtures = entries.filter((entry) => entry.name.startsWith("fixture-root-")).slice(0, 4);
				console.log(
					"--- macOS failure evidence: same-file-resume (" + entries.length + " files) ---",
				);
				for (const entry of [...diagnostics, ...fixtures]) {
					const content = readBounded(entry.full, 4096, entry.name.endsWith(".jsonl"));
					if (content) {
						console.log("--- same-file-resume/" + entry.name + " ---");
						console.log(content);
					}
				}
			}
			const ownerDirs = fs
				.readdirSync(evidenceDir)
				.filter((name) => name.startsWith("cursor-native-owners-"))
				.sort()
				.slice(-4);
			if (ownerDirs.length > 0) {
				console.log("--- macOS failure evidence: retained owner roots ---");
				console.log(scrubSensitiveText(ownerDirs.join("\n")));
			}
		' "$evidence_dir" || true
	fi
	if [ -f "$evidence_dir/official.json" ]; then
		host_root="$(node -e '
			const fs = require("node:fs");
			const path = require("node:path");
			try {
				const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
				if (typeof data.directory === "string" && data.directory.length > 0) {
					const parent = path.dirname(data.directory);
					if (/^\/(?:private\/)?tmp\/pc-[^/]+$/.test(parent)) {
						console.log(parent);
					}
				}
			} catch {}
		' "$evidence_dir/official.json" 2>/dev/null || true)"
		if [ -n "$host_root" ] && [ -d "$host_root" ]; then
			rm -rf -- "$host_root"
		fi
	fi
	rm -rf -- "$work_tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

automation_ref="$(node -e '
	const fs = require("node:fs");
	const text = fs.readFileSync(".github/workflows/pi-compatibility-check.yml", "utf8");
	const match = text.match(/fitchmultz\/\.github\/\.github\/workflows\/resolve-hosts\.yml@([0-9a-f]{40})\b/);
	if (!match) {
		console.error("Missing pinned resolve-hosts.yml SHA in .github/workflows/pi-compatibility-check.yml");
		process.exit(1);
	}
	console.log(match[1]);
')"

mkdir -p "$automation_dir" "$evidence_dir/same-file-resume"
git -C "$automation_dir" init --quiet
git -C "$automation_dir" remote add origin https://github.com/fitchmultz/.github.git
git -C "$automation_dir" fetch --quiet --depth 1 origin "$automation_ref"
git -C "$automation_dir" checkout --quiet --detach FETCH_HEAD

npm ci --ignore-scripts --no-audit --no-fund

installer_cache="$work_tmp/official-installer.json"
cache_args=(
	scripts/ci-mac-installer-cache.mjs
	--automation "$automation_dir"
	--official-version "$official_version"
	--output "$installer_cache"
)
if [ -n "$expected_installer_sha256" ]; then
	cache_args+=(--expected-sha256 "$expected_installer_sha256")
fi
resolved_installer="$(node "${cache_args[@]}")"
IFS=$'\t' read -r resolved_version installer_sha256 <<<"$resolved_installer"

PI_COMPAT_EVIDENCE_DIR="$evidence_dir" \
	PI_OFFICIAL_INSTALLER_CACHE="$installer_cache" \
	PI_OFFICIAL_INSTALLER_SHA256="${expected_installer_sha256:-$installer_sha256}" \
	node scripts/ci-compatibility.mjs \
	--automation "$automation_dir" \
	--official-version "$resolved_version" \
	--select-only

npm run build

PI_CURSOR_TEST_EVIDENCE_DIR="$evidence_dir/same-file-resume" \
	TMPDIR="$evidence_dir" \
	TMP="$evidence_dir" \
	TEMP="$evidence_dir" \
	node --test 'test/native-cursor-ownership*.test.mjs' test/native-cursor-preferences.test.mjs

node -e "require('node-pty')"
node --test test/platform-smoke-live-runner-pty.test.mjs
npm test -- --project platform --project native-runtime --testTimeout=15000
npm pack --dry-run --ignore-scripts

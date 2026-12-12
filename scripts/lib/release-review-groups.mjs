import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { digest } from "./release-review-hash.mjs";
import { reviewContextReads, verifiedBytes } from "./release-review-read-coverage.mjs";

// The default Z.ai reviewer has a 1M-token window. Even at one token per byte,
// leave room for the system prompt, contract lookups and the 131k output window.
const groupBytes = 800 * 1024;
const image = path => /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(path);

function reader() {
	const cache = new Map();
	return path => {
		if (!cache.has(path)) cache.set(path, readFileSync(path));
		return cache.get(path);
	};
}

function record(read, label, path, start = 0, end = read(path).length) {
	const data = read(path).subarray(start, end);
	assert.ok(isUtf8(data) && !data.includes(0), `Cannot present non-text evidence: ${path}`);
	return { label, path, start, end, sha256: digest(data) };
}

// A Git creation/deletion hunk often contains the entire file (including maps).
// Open BOTH originals. Present the bytes once only when the complete file can
// be recovered exactly, not merely because the diff names the same path.
function fullHunk(diff, text) {
	const match = /\n@@ [^\n]+ @@[^\n]*\n([+-])/.exec(diff);
	if (!match) return false;
	const body = diff.slice(match.index + match[0].length - 1);
	const prefix = match[1];
	const terminated = text.endsWith("\n") ? text.slice(0, -1) : text;
	const suffix = text.endsWith("\n") ? "\n" : "\n\\ No newline at end of file\n";
	return body === prefix + terminated.replaceAll("\n", `\n${prefix}`) + suffix;
}

export function readReviewGroup(records, read = reader()) {
	const seen = new Map();
	let previous;
	return records.map(entry => {
		const { label, path, start, end, sha256 } = entry;
		const file = read(path), bytes = verifiedBytes(entry, file);
		const text = bytes.toString("utf8");
		const header = `\n--- ${label}: ${path} [bytes ${start}..${end} of ${file.length}, end exclusive] ---\n`;
		let content = text;
		if (previous?.diff && fullHunk(previous.text, text)) content = "Complete file above in the preceding hunk; remove the first +/- from each line.";
		else if (seen.has(sha256)) {
			const copy = `Byte-identical to ${seen.get(sha256)} above.`;
			if (Buffer.byteLength(copy) < bytes.length) content = copy;
		}
		if (!seen.has(sha256)) seen.set(sha256, label);
		previous = { diff: label.endsWith(" diff"), text };
		return header + content;
	}).join("");
}

// Git emits patch records in --name-status order. A T path consumes both
// deletion and creation blocks; use Git's path identity, not quoted headers.
function* diffBlocks(read, label, path, entries) {
	const data = read(path);
	function nextBlock(start) {
		assert.ok(start < data.length, `Missing ${label} block: ${path}`);
		const next = data.indexOf("\ndiff --git ", start);
		return next < 0 ? data.length : next + 1;
	}
	let start = 0;
	for (const [file, typeChange] of entries) {
		let end = nextBlock(start);
		if (typeChange) end = nextBlock(end);
		yield { path: file, block: record(read, label, path, start, end) };
		start = end;
	}
	assert.equal(start, data.length, `Unassigned ${label} bytes: ${path}`);
}

export function planReviewGroups(root, scope, inputPath) {
	const read = reader();
	const { common, release } = reviewContextReads(scope, inputPath);
	// One path can supply several roles, e.g. a checked-in verification report.
	const roles = new Map();
	function assign(label, file) {
		const path = resolve(file);
		roles.set(path, roles.has(path) ? `${roles.get(path)}; ${label}` : label);
		return path;
	}
	for (const [label, file] of [...common, ...release]) assign(label, file);
	const files = scope.sourceFiles.map(({ path, status, before, after }) => {
		assert.ok(status, `Missing Git status for changed source ${path}`);
		const tree = status === "D" ? scope.sourceBase : root;
		return [assign(`${status} source ${path} (${before} → ${after} lines)`, resolve(tree, path)), status === "T"];
	});
	const typeChanges = new Set(scope.artifactTypeChanges);
	const packages = (scope.artifactFiles ?? []).map(path => {
		const candidate = resolve(scope.newDir, path), previous = resolve(scope.oldDir, path);
		const file = statSync(candidate, { throwIfNoEntry: false })?.isFile()
			? assign(`candidate artifact ${path}`, candidate) : assign(`previous artifact ${path}`, previous);
		return [file, typeChanges.has(path)];
	});
	const sourcePatch = assign("source diff", scope.patch);
	const packagePatch = scope.mode === "release" && assign("package diff", scope.artifactPatch);
	const paths = [...roles.keys()];
	// Keep ordinary small reviews on Pi's built-in read. A single line over its
	// 50 KiB cap cannot be paged with offset/limit, even in an otherwise tiny diff.
	let size = 0;
	if (paths.length <= 50 && paths.every(path => {
		if (image(path)) return true;
		const data = read(path);
		size += data.length;
		return size <= groupBytes && !data.toString("utf8").split("\n").some(line => Buffer.byteLength(line) > 50 * 1024);
	})) return;

	const groups = [];
	let records = [], images = [], used = 0;
	function flush() {
		if (!records.length && !images.length) return;
		const text = readReviewGroup(records, read);
		assert.ok(Buffer.byteLength(text) <= groupBytes, "Oversized release review group");
		groups.push({ records, images, sha256: digest(text) });
		records = []; images = []; used = 0;
	}
	function add(unit) {
		const bytes = Buffer.byteLength(readReviewGroup(unit, read));
		if (bytes > groupBytes) {
			if (unit.length > 1) return unit.forEach(entry => add([entry]));
			// An individual file (or diff hunk) can exceed even the group budget.
			// Split without losing UTF-8 bytes, preferring a nearby line boundary.
			const [{ path, start, end, label }] = unit;
			const data = read(path);
			let middle = Math.floor((start + end) / 2);
			const newline = data.lastIndexOf(10, middle);
			if (newline > (start + middle) / 2) middle = newline + 1;
			while ((data[middle] & 0xc0) === 0x80) middle--;
			assert.ok(start < middle && middle < end, `Cannot split ${path}`);
			add([record(read, label, path, start, middle)]);
			add([record(read, label, path, middle, end)]);
			return;
		}
		if (used + bytes > groupBytes) flush();
		records.push(...unit);
		used += bytes;
	}
	const units = new Map();
	function pairFiles(entries, patch) {
		const label = roles.get(patch);
		roles.delete(patch);
		if (!entries.length) add([record(read, label, patch)]);
		for (const { path, block } of diffBlocks(read, label, patch, entries)) {
			const name = roles.get(path);
			roles.delete(path);
			if (!name || image(path)) {
				add([block]);
				if (name) images.push(path);
			} else {
				// Keep matching source and package copies in the same context.
				const file = record(read, name, path);
				const unit = units.get(file.sha256) ?? [];
				unit.push(block, file);
				units.set(file.sha256, unit);
			}
		}
	}
	pairFiles(files, sourcePatch);
	if (packagePatch) pairFiles(packages, packagePatch);
	for (const unit of units.values()) add(unit);
	for (const [path, label] of roles) add([record(read, label, path)]);
	flush();
	// Validate the partition independently of packing order and hunk reuse.
	const ends = new Map();
	for (const { path, start, end } of groups.flatMap(group => group.records).sort((a, b) => a.start - b.start)) {
		assert.equal(start, ends.get(path) ?? 0, `Gap or overlap in review evidence: ${path}`);
		ends.set(path, end);
	}
	const assignedImages = new Set(groups.flatMap(group => group.images));
	for (const path of paths) {
		if (!assignedImages.has(path)) assert.equal(ends.get(path), read(path).length, `Incomplete review assignment: ${path}`);
	}
	return groups;
}

export function synthesisGroup(path, groups, reports) {
	const originals = [];
	const handoff = groups.map(({ records, images }, index) => ({
		report: reports[index].report, images,
		evidence: records.map(entry => {
			const id = originals.push(entry);
			return [id, entry.path, entry.start, entry.end];
		}),
	}));
	writeFileSync(path, JSON.stringify(handoff));
	const read = reader();
	const records = [record(read, "independent reviewer reports", path)];
	const text = readReviewGroup(records, read);
	const budget = groupBytes - Buffer.byteLength(text);
	assert.ok(budget > 0, "Reviewer reports exceed the synthesis window");
	return { records, images: [], sha256: digest(text), synthesis: { records: originals, budget } };
}

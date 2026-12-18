import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { digest, hash } from "./release-review-hash.mjs";

const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile();

// A processing failure has no image block or details. Don't mistake a quoted notice in a text file for one.
function isImageOmission(part, path, offset = 1) {
	if (part.type !== "text") return false;
	const notice = part.text.match(/^Read image file .+?\]\n\[Image omitted: [^\n]+\]/s);
	if (!notice) return false;
	const file = readFileSync(path);
	if (!isUtf8(file)) return true;
	const first = Math.max(1, offset) - 1;
	const lines = file.toString("utf8").split("\n");
	return notice[0].split("\n").some((line, index) => lines[first + index] !== line);
}

export function verifiedBytes({ path, start, end, sha256 }, file = readFileSync(path)) {
	const bytes = file.subarray(start, end);
	assert.ok(bytes.length === end - start && digest(bytes) === sha256, `Review input changed: ${path}`);
	return bytes;
}

// A slice is authorized by an assigned record, never by a model-supplied path.
// Verify its entire original range before selecting the requested UTF-8 bytes.
export function createSliceReader({ records, budget }) {
	return ({ id, start, end }) => {
		const record = records[id - 1];
		assert.ok(record && [id, start, end].every(Number.isSafeInteger)
			&& record.start <= start && start < end && end <= record.end, "Invalid review record or byte range");
		assert.ok(end - start <= budget, `Synthesis byte budget remaining: ${budget}`);
		const bytes = verifiedBytes(record).subarray(start - record.start, end - record.start);
		assert.ok(isUtf8(bytes), "Select a range ending and starting at UTF-8 character boundaries");
		budget -= bytes.length;
		return bytes.toString("utf8");
	};
}

export function reviewContextReads(scope, inputPath) {
	const context = [["review input", inputPath], ["commit context", scope.commits]];
	if (scope.preparedReviewContext) context.push(["prepared verification context", scope.preparedReviewContext.path]);
	if (scope.reviewContext) context.push(["supplied review context", scope.reviewContext.path]);
	const release = scope.mode === "release" ? [
		["release notes", scope.notes], ["PR and issue context", scope.context],
		["catalog receipt", scope.catalogReceipt], ["catalog output", scope.catalogOutput],
		["npm registry receipt", scope.npmReceipt], ["previous GitHub release", scope.previousRelease],
	] : [];
	return { common: context, release };
}

// Both native feedback and the independent post-process gate consume this ledger.
export function createReviewReadCoverage(root, scope, inputPath) {
	const starts = new Map();
	const reads = new Map();
	const readSlice = scope.group?.synthesis && createSliceReader(scope.group.synthesis);
	let successfulReads = 0;
	let groupRead;
	function observe(event) {
		if (groupRead === "compacted") return;
		// The deciding turn must still have the originals, even after follow-up tools.
		if (scope.group && (event.type === "session_before_compact" || event.type === "compaction_start")) {
			// Reopening reports cannot restore the slices chosen during synthesis.
			groupRead = readSlice ? "compacted" : undefined;
			reads.clear();
			starts.clear();
			return;
		}
		if (groupRead === "pending" && event.type === "message_end" && event.message.role === "assistant"
			&& event.message.stopReason === "stop") groupRead = "reviewed";
		if (readSlice && event.toolName === "read_review_slice") {
			if (event.type === "tool_execution_start") starts.set(event.toolCallId, event.args);
			if (event.type === "tool_execution_end" && event.isError === false) {
				const expected = readSlice(starts.get(event.toolCallId));
				const content = event.result.content;
				assert.ok(content.length === 1 && content[0].type === "text" && content[0].text === expected, "Inexact synthesis slice");
				successfulReads++;
			}
			return;
		}
		if (scope.group && event.toolName === "read_review_group") {
			if (event.type === "tool_execution_start") starts.set(event.toolCallId, { group: true });
			if (event.type === "tool_execution_end" && starts.get(event.toolCallId)?.group && event.isError === false
				&& event.result.content.length === 1 && event.result.content[0].type === "text"
				&& digest(event.result.content[0].text) === scope.group.sha256) {
				groupRead = "pending";
				successfulReads++;
			}
			return;
		}
		if (event.type === "tool_execution_start" && event.toolName === "read" && typeof event.args?.path === "string") {
			starts.set(event.toolCallId, { ...event.args, path: resolve(root, event.args.path) });
		}
		if (event.type === "tool_execution_end" && event.toolName === "read" && event.isError === false && starts.has(event.toolCallId)) {
			const start = starts.get(event.toolCallId);
			const entries = reads.get(start.path) ?? [];
			entries.push({ ...start, result: event.result });
			reads.set(start.path, entries);
			successfulReads++;
		}
	}
	function inspect() {
		const missing = [];
		const requireRead = (label, ...paths) => {
			const alternatives = [];
			let incomplete;
			for (const path of paths.map((item) => resolve(item))) {
				const entries = reads.get(path);
				if (!entries?.length) {
					if (isFile(path)) alternatives.push({ path, unopened: true });
					continue;
				}
				if (entries.some(({ result }) => result?.content?.some(part => part.type === "image")
					&& !result.details?.imageUnsupportedByModel)) return path;
				// Pi keeps the image block for text-only models.
				if (entries.some(({ result, offset }) => result?.details?.imageUnsupportedByModel
					|| result?.content?.some(part => isImageOmission(part, path, offset)))) {
					incomplete ??= `Image for ${label} was not available to the reviewer`;
					alternatives.push({ path, imageUnavailable: true });
					continue;
				}
				const contents = readFileSync(path, "utf8");
				const lines = contents ? contents.split("\n").length - Number(contents.endsWith("\n")) : 0;
				const ranges = entries.map(({ offset, limit, result }) => {
					const first = offset ? Math.max(1, offset) : 1;
					const outputLines = result?.details?.truncation?.outputLines ?? Infinity;
					const last = Math.min(lines, first + Math.min(limit ?? Infinity, outputLines) - 1);
					return [first, last];
				}).sort((a, b) => a[0] - b[0]);
				let next = 1;
				const missingRanges = [];
				for (const [first, last] of ranges) {
					if (first > next && next <= lines) missingRanges.push([next, Math.min(first - 1, lines)]);
					next = Math.max(next, last + 1);
				}
				if (next <= lines) missingRanges.push([next, lines]);
				if (!missingRanges.length) return path;
				incomplete ??= `Incomplete read of ${label}: line ${missingRanges[0][0]} of ${lines} was not read`;
				alternatives.push({ path, missingRanges });
			}
			missing.push({ label, alternatives, message: incomplete ?? `No successful read recorded for ${label}` });
		};
		if (scope.group) {
			if (groupRead === "compacted") missing.push({ message: "Synthesis compacted before the verdict", terminal: true });
			else if (groupRead !== "reviewed") missing.push({ message: "Missing or inexact read_review_group result" });
			for (const path of scope.group.images) requireRead(`changed image ${path}`, path);
			return { missing, evidence: { successfulReads, sha256: scope.group.sha256 } };
		}
		requireRead("source diff", scope.patch);
		const { common, release } = reviewContextReads(scope, inputPath);
		for (const [label, path] of common) requireRead(label, path);
		const sourceReads = [];
		for (const { path, status } of scope.sourceFiles) {
			assert.ok(status, `Missing Git status for changed source ${path}`);
			const sourceTree = status === "D" ? "base" : "target";
			const absolutePath = resolve(sourceTree === "base" ? scope.sourceBase : root, path);
			requireRead(`changed source ${path}`, absolutePath);
			if (scope.mode === "release") sourceReads.push({ path, sourceTree, absolutePath, sha256: hash(absolutePath) });
		}
		const artifactSourceReads = [];
		if (scope.mode === "release") {
			for (const path of scope.artifactFiles) {
				const packagePaths = [resolve(scope.newDir, path), resolve(scope.oldDir, path)];
				const copies = packagePaths.flatMap((artifact, index) => {
					if (!reads.has(artifact)) return [];
					const sha256 = hash(artifact);
					const source = sourceReads.find((entry) => entry.sha256 === sha256);
					return source ? [{ artifactTree: index === 0 ? "candidate" : "previous", source, sha256 }] : [];
				});
				const readPath = requireRead(`changed package artifact ${path}`, ...packagePaths, ...copies.map(({ source }) => source.absolutePath));
				const reused = copies.find(({ source }) => source.absolutePath === readPath);
				if (reused) artifactSourceReads.push({ path, artifactTree: reused.artifactTree, source: reused.source.path,
					sourceTree: reused.source.sourceTree, sha256: reused.sha256 });
			}
			requireRead("package diff", scope.artifactPatch);
			for (const [label, path] of release) requireRead(label, path);
		}
		return { missing, evidence: { successfulReads, sourceFiles: scope.sourceFiles.length, artifactFiles: scope.artifactFiles?.length ?? 0,
			...(artifactSourceReads.length ? { artifactSourceReads } : {}) } };
	}
	return { observe, inspect };
}

export function verifyReadEvidence(root, scope, inputPath, events) {
	const coverage = createReviewReadCoverage(root, scope, inputPath);
	for (const event of events) coverage.observe(event);
	const { missing, evidence } = coverage.inspect();
	assert.ok(!missing.length, missing[0]?.message);
	return evidence;
}

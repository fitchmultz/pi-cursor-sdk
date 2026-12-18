import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import { createReadTool } from "@earendil-works/pi-coding-agent";
import { digest } from "../scripts/lib/release-review-hash.mjs";
import { createReviewReadCoverage, createSliceReader, verifyReadEvidence } from "../scripts/lib/release-review-read-coverage.mjs";

test("synthesis slices share a byte budget and authenticate even the unrequested part of each record", t => {
	const root = mkdtempSync(join(tmpdir(), "review-slice-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "map");
	writeFileSync(path, "a💡bcd");
	const records = [{ path, start: 1, end: 7, sha256: digest("💡bc") }];
	const read = createSliceReader({ records, budget: 5 });
	assert.throws(() => read({ id: 2, start: 1, end: 5 }), /Invalid review record/);
	assert.throws(() => read({ id: 1, start: 0, end: 5 }), /Invalid review record/);
	assert.throws(() => read({ id: 1, start: 1, end: 3 }), /UTF-8/);
	assert.equal(read({ id: 1, start: 1, end: 5 }), "💡");
	assert.throws(() => read({ id: 1, start: 5, end: 7 }), /Synthesis byte budget remaining: 1/);
	writeFileSync(path, "a💡bxd");
	assert.throws(() => read({ id: 1, start: 5, end: 6 }), /Review input changed/);
});

// Protect the actual release failure: base-head bytes do not cover an existing
// target, and complete diffs/grep results cannot fill skipped evidence intervals.
test("release feedback enumerates every genuine gap using the final gate's exact path and interval rules", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "review-coverage-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const lines = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
	const file = (name, contents = `${name}\n`) => {
		const path = join(root, name);
		mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents); return path;
	};
	const target = file("catalog.ts", lines(100));
	const base = file("base/catalog.ts", lines(100));
	// A file can be deleted even though its path still exists as a directory.
	const deleted = file("base/cli", "deleted\n");
	const replacement = file("cli/index.mjs", "export {};\n");
	const artifact = file("candidate/package/catalog.ts", lines(100));
	const input = file("input.json");
	const scope = { mode: "release", sourceBase: join(root, "base"), sourceFiles: [
			{ path: "catalog.ts", status: "M" }, { path: "cli", status: "D" }, { path: "cli/index.mjs", status: "A" },
		],
		newDir: join(root, "candidate"), oldDir: join(root, "previous"), artifactFiles: ["package/catalog.ts"],
		patch: file("source.diff"), commits: file("commits.txt"), artifactPatch: file("package.diff"), notes: file("notes.md"),
		context: file("context.json"), catalogReceipt: file("catalog.json"), catalogOutput: file("catalog.log"),
		npmReceipt: file("npm-pack.json", lines(13802)), previousRelease: file("previous-release.json", lines(188)),
		preparedReviewContext: { path: file("prepared.md") }, reviewContext: { path: file("supplied.md") } };
	const coverage = createReviewReadCoverage(root, scope, input), events = [];
	const reader = createReadTool(root);
	async function read(path, offset, limit) {
		const id = String(events.length);
		const start = { type: "tool_execution_start", toolName: "read", toolCallId: id, args: { path, offset, limit } };
		const result = await reader.execute(id, { path, offset, limit });
		const end = { type: "tool_execution_end", toolName: "read", toolCallId: id, isError: false, result };
		for (const event of [start, end]) { events.push(event); coverage.observe(event); }
	}
	for (const path of [input, scope.patch, scope.commits, scope.artifactPatch, scope.notes, scope.context,
		scope.catalogReceipt, scope.catalogOutput, scope.preparedReviewContext.path, scope.reviewContext.path, deleted, replacement]) await read(path);
	await read(base, 1, 40); await read(target, 41); await read(artifact, 1, 10);
	await read(scope.npmReceipt, 1, 420); await read(scope.npmReceipt, 13744);
	await read(scope.previousRelease, 1, 120);
	const { missing } = coverage.inspect();
	assert.deepEqual(missing.map(entry => entry.label), ["changed source catalog.ts", "changed package artifact package/catalog.ts", "npm registry receipt", "previous GitHub release"]);
	assert.deepEqual(missing[0].alternatives, [{ path: target, missingRanges: [[1, 40]] }]);
	assert.deepEqual(missing[1].alternatives, [{ path: artifact, missingRanges: [[11, 100]] }, { path: target, missingRanges: [[1, 40]] }]);
	assert.deepEqual(missing[2].alternatives, [{ path: scope.npmReceipt, missingRanges: [[421, 13743]] }]);
	assert.deepEqual(missing[3].alternatives, [{ path: scope.previousRelease, missingRanges: [[121, 188]] }]);
	assert.throws(() => verifyReadEvidence(root, scope, input, events), /changed source catalog.ts: line 1 of 100/);
	await read(target, 1, 40);
	// Real native truncation still limits coverage even with an oversized request.
	await read(scope.npmReceipt, 421, 13323);
	assert.deepEqual(coverage.inspect().missing.find(entry => entry.label === "npm registry receipt").alternatives[0].missingRanges, [[2421, 13743]]);
	for (let offset = 2421; offset <= 13743; offset += 1000) await read(scope.npmReceipt, offset, Math.min(1000, 13744 - offset));
	await read(scope.previousRelease, 121);
	assert.deepEqual(coverage.inspect().missing, []);
	const evidence = verifyReadEvidence(root, scope, input, events);
	assert.deepEqual(evidence, coverage.inspect().evidence);
	assert.deepEqual(evidence.artifactSourceReads.map(({ sha256, ...copy }) => copy), [{ path: "package/catalog.ts", artifactTree: "candidate", source: "catalog.ts", sourceTree: "target" }]);
});

test("image read coverage requires a visible image with or without a path in Pi's caption", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "review-coverage-image-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const file = (name, contents = `${name}\n`) => {
		const path = join(root, name);
		mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents); return path;
	};
	const image = join(root, "preview.png");
	const reason = "[Image omitted: could not be resized below the inline image size limit.]";
	const quoted = `Read image file [image/png]\n${reason}`;
	const named = `Read image file ${image} [image/png]\n${reason}`;
	// Insert both notices in a valid uncompressed PNG tEXt chunk before IEND.
	const png = readFileSync(new URL("../.github/readme/cursor-in-pi.png", import.meta.url));
	const body = Buffer.from(`tEXtComment\0${quoted}\n${named}`);
	const chunk = Buffer.alloc(body.length + 8);
	chunk.writeUInt32BE(body.length - 4);
	body.copy(chunk, 4);
	chunk.writeUInt32BE(crc32(body), chunk.length - 4);
	writeFileSync(image, Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]));
	const input = file("input.json");
	const scope = { mode: "pre-commit", sourceBase: join(root, "base"), sourceFiles: [{ path: "preview.png", status: "A" }],
		patch: file("source.diff", `header\n${named}\n${quoted}`), commits: file("commits.txt", `${quoted} (example)`) };
	const coverage = createReviewReadCoverage(root, scope, input), events = [];
	const reader = createReadTool(root);
	async function read(path, model, offset, limit) {
		const id = String(events.length);
		const args = { path, offset, limit };
		const start = { type: "tool_execution_start", toolName: "read", toolCallId: id, args };
		const result = await reader.execute(id, args, undefined, undefined, model ? { cwd: root, model } : undefined);
		const end = { type: "tool_execution_end", toolName: "read", toolCallId: id, isError: false, result };
		for (const event of [start, end]) { events.push(event); coverage.observe(event); }
		return result;
	}
	await read(input);
	await read(scope.commits);
	await read(scope.patch, undefined, 1, 1);
	await read(scope.patch, undefined, 2, 2);
	await read(scope.patch, undefined, 4);
	const context = events.slice();
	async function readUnavailable(model) {
		const result = await read(image, model);
		const [start, end] = events.slice(-2);
		// Pi also ships a caption that names the file. Keep the native payload and details.
		const content = result.content.map(part => part.type === "text"
			? { ...part, text: part.text.replace("Read image file [", `Read image file ${image} [`) } : part);
		for (const receipt of [result, { ...result, content }]) {
			assert.throws(() => verifyReadEvidence(root, scope, input, [...context, start, { ...end, result: receipt }]),
				/Image for changed source preview\.png was not available to the reviewer/);
		}
		return result;
	}
	const omitted = await readUnavailable({ id: "tiny", input: ["text", "image"],
		inputLimits: { images: { resize: { maxWidth: 1, maxHeight: 1, maxBytes: 1 } } } });
	assert.equal(omitted.content.some(part => part.type === "image"), false);
	assert.ok([quoted, named].includes(omitted.content[0].text));
	const unsupported = await readUnavailable({ id: "text-only", input: ["text"] });
	assert.equal(unsupported.content.some(part => part.type === "image"), true);
	assert.equal(unsupported.details?.imageUnsupportedByModel, "text-only");
	assert.deepEqual(coverage.inspect().missing, [{
		label: "changed source preview.png",
		alternatives: [{ path: image, imageUnavailable: true }],
		message: "Image for changed source preview.png was not available to the reviewer",
	}]);
	const supported = await read(image, { id: "vision", input: ["text", "image"] });
	assert.equal(supported.content.some(part => part.type === "image"), true);
	assert.equal(supported.details?.imageUnsupportedByModel, undefined);
	assert.deepEqual(coverage.inspect().missing, []);
	assert.equal(verifyReadEvidence(root, scope, input, events).sourceFiles, 1);
});

import { required } from "./helpers/required.js";
import {
	appendFileSync,
	closeSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
	appendDurableFrame,
	fsyncDirectoryIfSupported,
	fsyncExistingRegularFile,
	openExistingRegularFileNoFollow,
	readDurableFramesValidated,
} from "../src/cursor-durable-fs.js";

let tempDir: string | undefined;

afterEach(() => {
	if (tempDir !== undefined) {
		rmSync(tempDir, { recursive: true, force: true });
	}
	tempDir = undefined;
});

describe("cursor-durable-fs", () => {
	it.skipIf(process.platform === "win32")("checks missing and existing directories before flush", () => {
		tempDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-directory-"));
		const missing = join(tempDir, "missing");
		expect(() => fsyncDirectoryIfSupported(missing)).toThrow(/ENOENT/);
		expect(() => fsyncDirectoryIfSupported(required(tempDir))).not.toThrow();
	});
	it("skips the Windows directory open and flush while still writing the journal", () => {
		tempDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-directory-"));
		const missing = join(tempDir, "missing");
		const platform = required(Object.getOwnPropertyDescriptor(process, "platform"));
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			expect(() => fsyncDirectoryIfSupported(missing)).not.toThrow();
			const journal = join(tempDir, "journal");
			appendDurableFrame(journal, { hello: "world" });
			expect(readFileSync(journal, "utf8")).toBe('{"hello":"world"}\n');
		} finally {
			Object.defineProperty(process, "platform", platform);
		}
	});

	it("opens a usable descriptor and fsyncs an existing regular file", () => {
		tempDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-regular-"));
		const path = join(tempDir, "regular.txt");
		writeFileSync(path, "hello");
		const fd = openExistingRegularFileNoFollow(path, 0);
		try {
			expect(readFileSync(fd, "utf8")).toBe("hello");
		} finally {
			closeSync(fd);
		}
		expect(fsyncExistingRegularFile(path)).toBe(true);
	});

	it("returns false rather than fsyncing a missing file", () => {
		tempDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-missing-"));
		expect(fsyncExistingRegularFile(join(tempDir, "missing.txt"))).toBe(false);
	});

	it("validates only appended frames from a matching file cache and reloads after external changes", () => {
		tempDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-cache-"));
		const path = join(tempDir, "journal");
		let validateAllCalls = 0;
		let validateNextCalls = 0;
		const validator = {
			cacheKey: "frames",
			validateAll(frames: unknown[]): number {
				validateAllCalls += 1;
				return frames.length;
			},
			validateNext(state: number, _frame: unknown): number {
				validateNextCalls += 1;
				return state + 1;
			},
			isCachedState(value: unknown): value is number {
				return typeof value === "number";
			},
		};

		appendDurableFrame(path, { n: 1 }, validator);
		appendDurableFrame(path, { n: 2 }, validator);
		expect(validateAllCalls).toBe(1);
		expect(validateNextCalls).toBe(1);
		expect(readDurableFramesValidated(path, validator).state).toBe(2);
		expect(validateAllCalls).toBe(1);

		appendFileSync(path, '{"n":3}\n');
		appendDurableFrame(path, { n: 4 }, validator);
		expect(validateAllCalls).toBe(2);
		expect(validateNextCalls).toBe(1);
		expect(readDurableFramesValidated(path, validator).state).toBe(4);

		const original = readFileSync(path, "utf8");
		const changed = original.replace('{"n":1}', '{"n":9}');
		writeFileSync(path, changed);
		utimesSync(path, new Date(2030, 0, 1), new Date(2030, 0, 1));
		expect(readDurableFramesValidated(path, validator).state).toBe(4);
		expect(validateAllCalls).toBe(3);
	});

	it("rejects a same-size in-place rewrite even when the original mtime is restored", async () => {
		tempDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-rewrite-"));
		const path = join(tempDir, "journal");
		const fixed = new Date("2020-01-01T00:00:00Z");
		const validator = {
			cacheKey: "count",
			validateAll: (frames: unknown[]) => frames.length,
			validateNext: (count: number) => count + 1,
			isCachedState: (value: unknown): value is number => typeof value === "number",
		};
		writeFileSync(path, '{"n":1}\n');
		utimesSync(path, fixed, fixed);
		expect(readDurableFramesValidated(path, validator).state).toBe(1);
		const before = statSync(path, { bigint: true });
		// Let filesystems with tick-based timestamps advance before the rewrite.
		await setTimeout(20);
		writeFileSync(path, '{"n":!}\n');
		utimesSync(path, fixed, fixed);
		const after = statSync(path, { bigint: true });
		expect(after).toMatchObject({ ino: before.ino, size: before.size, mtimeNs: before.mtimeNs });
		expect(after.ctimeNs).not.toBe(before.ctimeNs);
		expect(() => readDurableFramesValidated(path, validator)).toThrow(SyntaxError);
		expect(() => appendDurableFrame(path, { n: 2 }, validator)).toThrow(SyntaxError);
	});

	it("rejects a symlink without opening or modifying its target", () => {
		tempDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-symlink-"));
		const outsideDir = mkdtempSync(join(tmpdir(), "cursor-durable-fs-target-"));
		try {
			const target = join(outsideDir, "target.txt");
			writeFileSync(target, "original");
			const targetMode = statSync(target).mode & 0o777;
			const link = join(tempDir, "link.txt");
			symlinkSync(target, link);

			expect(() => openExistingRegularFileNoFollow(link, 0)).toThrow(
				/not a regular file|ELOOP|symlink|symbolic link|EMLINK|too many levels/i,
			);
			expect(fsyncExistingRegularFile(link)).toBe(false);

			expect(readFileSync(target, "utf8")).toBe("original");
			expect(statSync(target).mode & 0o777).toBe(targetMode);
		} finally {
			rmSync(outsideDir, { recursive: true, force: true });
		}
	});
});

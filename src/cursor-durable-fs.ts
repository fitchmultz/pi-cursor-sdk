import { randomUUID } from "node:crypto";
import { isErrnoException } from "./cursor-record-utils.js";
import {
	closeSync,
	constants,
	fchmodSync,
	fstatSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	type BigIntStats,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export function sameFileIdentity(left: { dev: number; ino: number }, right: { dev: number; ino: number }): boolean {
	return left.dev === right.dev && left.ino === right.ino;
}

export function openExistingRegularFileNoFollow(path: string, flags: number): number {
	const before = lstatSync(path);
	if (!before.isFile()) {
		throw new Error("path is not a regular file");
	}
	let fd: number | undefined;
	try {
		fd = openSync(path, constants.O_NOFOLLOW | flags);
		const opened = fstatSync(fd);
		const after = lstatSync(path);
		if (!opened.isFile() || !after.isFile() || !sameFileIdentity(before, opened) || !sameFileIdentity(opened, after)) {
			throw new Error("path changed while opening regular file");
		}
		return fd;
	} catch (error) {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// Preserve the original open or identity error.
			}
		}
		throw error;
	}
}

/** Creates a private regular file without replacing or following an existing path. */
export function createRegularFileExclusive(path: string, flags: number, mode: number): number {
	const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | flags, mode);
	try {
		const opened = fstatSync(fd);
		const after = lstatSync(path);
		if (!opened.isFile() || !after.isFile() || !sameFileIdentity(opened, after)) {
			throw new Error("created file changed while opening");
		}
		return fd;
	} catch (error) {
		closeSync(fd);
		throw error;
	}
}

export type DurableFileIdentity = Pick<BigIntStats, "dev" | "ino" | "size" | "mtimeNs" | "ctimeNs">;

export interface DurableFramePrefix {
	frames: unknown[];
	incompleteTail: boolean;
	identity?: DurableFileIdentity;
}

export interface DurableFrameValidator<T> {
	readonly cacheKey: string;
	readonly validateAll: (frames: unknown[]) => T;
	readonly validateNext: (state: T, frame: unknown) => T;
	readonly isCachedState: (value: unknown) => value is T;
}

interface CachedFrameFile {
	identity: DurableFileIdentity;
	frames: unknown[];
	incompleteTail: boolean;
	validations: Map<string, unknown>;
}

const MAX_CACHED_FRAMES = 32;
const frameFileCache = new Map<string, CachedFrameFile>();

function statIdentity({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats): DurableFileIdentity {
	return { dev, ino, size, mtimeNs, ctimeNs };
}

function identitiesMatch(left: DurableFileIdentity, right: DurableFileIdentity): boolean {
	return (
		left.dev === right.dev &&
		left.ino === right.ino &&
		left.size === right.size &&
		left.mtimeNs === right.mtimeNs &&
		left.ctimeNs === right.ctimeNs
	);
}

function cacheFrameFile(path: string, entry: CachedFrameFile): void {
	frameFileCache.delete(path);
	frameFileCache.set(path, entry);
	while (frameFileCache.size > MAX_CACHED_FRAMES) {
		const oldest = frameFileCache.keys().next().value;
		if (oldest === undefined) {
			break;
		}
		frameFileCache.delete(oldest);
	}
}

function existingRegularFileIdentity(path: string): DurableFileIdentity | "missing" | "unsafe" {
	try {
		const info = lstatSync(path, { bigint: true });
		if (!info.isFile()) {
			return "unsafe";
		}
		return statIdentity(info);
	} catch (error) {
		if (isErrnoException(error, "ENOENT")) {
			return "missing";
		}
		throw error;
	}
}

function cachedFramePrefix(
	path: string,
	current: DurableFileIdentity | "missing" | "unsafe",
	maxBytes: number,
): DurableFramePrefix | undefined {
	if (current === "unsafe") {
		return undefined;
	}
	if (current === "missing") {
		frameFileCache.delete(path);
		return { frames: [], incompleteTail: false };
	}
	const cached = frameFileCache.get(path);
	if (!cached || !identitiesMatch(cached.identity, current)) {
		return undefined;
	}
	if (cached.identity.size > maxBytes) {
		throw new Error("journal exceeds size limit");
	}
	return {
		frames: cached.frames,
		incompleteTail: cached.incompleteTail,
		identity: cached.identity,
	};
}

function readJournalText(fd: number, size: number, maxBytes: number): string {
	const buffer = Buffer.alloc(Math.min(size + 1, maxBytes + 1));
	let length = 0;
	while (length < buffer.length) {
		const count = readSync(fd, buffer, length, buffer.length - length, length);
		if (count === 0) {
			break;
		}
		length += count;
	}
	if (length === buffer.length) {
		throw new Error("journal changed or exceeds size limit");
	}
	return buffer.subarray(0, length).toString("utf8");
}

function parseFrameText(text: string): unknown[] {
	const end = text.lastIndexOf("\n");
	if (end < 0) {
		return [];
	}
	return text
		.slice(0, end)
		.split("\n")
		.map((line) => JSON.parse(line) as unknown);
}

function cachedValidationState<T>(
	path: string,
	prefix: DurableFramePrefix,
	validator: DurableFrameValidator<T>,
): T | undefined {
	if (prefix.identity === undefined) {
		return undefined;
	}
	const cached = frameFileCache.get(path);
	if (!cached || !identitiesMatch(cached.identity, prefix.identity)) {
		return undefined;
	}
	const value = cached.validations.get(validator.cacheKey);
	return value !== undefined && validator.isCachedState(value) ? value : undefined;
}

function storeValidationState<T>(
	path: string,
	prefix: DurableFramePrefix,
	validator: DurableFrameValidator<T>,
	state: T,
): void {
	if (prefix.identity === undefined) {
		return;
	}
	const cached = frameFileCache.get(path);
	if (cached && identitiesMatch(cached.identity, prefix.identity)) {
		cached.validations.set(validator.cacheKey, state);
	}
}

/** Bounded, fail-closed framed journals; an incomplete last frame is not recognized. */
export function readDurableFramePrefix(path: string, maxBytes = 16 * 1024 * 1024): DurableFramePrefix {
	const current = existingRegularFileIdentity(path);
	const cached = cachedFramePrefix(path, current, maxBytes);
	if (cached) {
		return cached;
	}

	let fd: number;
	try {
		fd = openExistingRegularFileNoFollow(path, constants.O_RDONLY);
	} catch (error) {
		if (isErrnoException(error, "ENOENT")) {
			frameFileCache.delete(path);
			return { frames: [], incompleteTail: false };
		}
		throw error;
	}
	try {
		const stat = fstatSync(fd, { bigint: true });
		if (stat.size > maxBytes) {
			throw new Error("journal exceeds size limit");
		}
		const text = readJournalText(fd, Number(stat.size), maxBytes);
		const frames = parseFrameText(text);
		const incompleteTail = Boolean(text) && !text.endsWith("\n");
		const after = fstatSync(fd, { bigint: true });
		const identity = statIdentity(stat);
		if (identitiesMatch(identity, after)) {
			cacheFrameFile(path, { identity, frames, incompleteTail, validations: new Map() });
		}
		return { frames, incompleteTail, identity };
	} finally {
		closeSync(fd);
	}
}

export function readDurableFrames(path: string, maxBytes = 16 * 1024 * 1024): unknown[] {
	const result = readDurableFramePrefix(path, maxBytes);
	if (result.incompleteTail) {
		throw new Error("incomplete journal frame");
	}
	return result.frames;
}

export function readDurableFramesValidated<T>(
	path: string,
	validator: DurableFrameValidator<T>,
	maxBytes = 16 * 1024 * 1024,
): { frames: unknown[]; incompleteTail: boolean; state: T } {
	const prefix = readDurableFramePrefix(path, maxBytes);
	let state = cachedValidationState(path, prefix, validator);
	if (state === undefined) {
		state = validator.validateAll(prefix.frames);
		storeValidationState(path, prefix, validator, state);
	}
	return { frames: prefix.frames, incompleteTail: prefix.incompleteTail, state };
}

export function fsyncDirectoryIfSupported(path: string): void {
	// libuv uses FlushFileBuffers on Windows, which needs a write-capable handle.
	if (process.platform === "win32") {
		return;
	}
	const fd = openSync(path, constants.O_RDONLY);
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Replaces a file only after its new content and permissions are durable. */
export function replaceDurableFile(path: string, content: string, mode?: number): void {
	const parent = dirname(path);
	mkdirSync(parent, { recursive: true });
	const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
	const fd = openSync(tempPath, "wx", mode);
	try {
		try {
			writeFileSync(fd, content);
			if (mode !== undefined) {
				fchmodSync(fd, mode);
			}
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(tempPath, path);
	} catch (error) {
		try {
			unlinkSync(tempPath);
		} catch {
			// Preserve the replacement error.
		}
		throw error;
	}
	fsyncDirectoryIfSupported(parent);
}

interface FrameWrite {
	created: boolean;
	openedStat: BigIntStats;
	afterStat: BigIntStats;
	frameBytes: bigint;
}

function writeFrameFile(path: string, data: unknown): FrameWrite {
	let created = false;
	let fd: number | undefined;
	try {
		try {
			fd = createRegularFileExclusive(path, constants.O_RDWR | constants.O_APPEND, 0o600);
			created = true;
		} catch (error) {
			if (!isErrnoException(error, "EEXIST")) {
				throw error;
			}
			fd = openExistingRegularFileNoFollow(path, constants.O_RDWR | constants.O_APPEND);
		}
		const openedStat = fstatSync(fd, { bigint: true });
		fchmodSync(fd, 0o600);
		const frame = `${JSON.stringify(data)}\n`;
		const frameBytes = BigInt(Buffer.byteLength(frame));
		if (openedStat.size + frameBytes > 16 * 1024 * 1024) {
			throw new Error("journal exceeds size limit");
		}
		writeFileSync(fd, frame);
		fsyncSync(fd);
		if (created) {
			fsyncDirectoryIfSupported(dirname(path));
		}
		const afterStat = fstatSync(fd, { bigint: true });
		return { created, openedStat, afterStat, frameBytes };
	} finally {
		if (fd !== undefined) {
			closeSync(fd);
		}
	}
}

function validateAppendPayload<T>(
	path: string,
	prefix: DurableFramePrefix,
	validator: DurableFrameValidator<T> | undefined,
	validateAllCompat: ((frames: unknown[]) => void) | undefined,
	data: unknown,
): T | undefined {
	if (validator) {
		const state = cachedValidationState(path, prefix, validator);
		return state !== undefined ? validator.validateNext(state, data) : validator.validateAll([...prefix.frames, data]);
	}
	validateAllCompat?.([...prefix.frames, data]);
	return undefined;
}

function writeAppendFrame(path: string, data: unknown): FrameWrite {
	try {
		return writeFrameFile(path, data);
	} catch (error) {
		frameFileCache.delete(path);
		throw error;
	}
}

interface AppendedFrame<T> {
	written: FrameWrite;
	data: unknown;
	validator: DurableFrameValidator<T> | undefined;
	nextState: T | undefined;
}

function rememberAppendedFrame<T>(path: string, prefix: DurableFramePrefix, append: AppendedFrame<T>): void {
	const { written, data, validator, nextState } = append;
	const prefixMatchesOpened =
		prefix.identity !== undefined
			? identitiesMatch(written.openedStat, prefix.identity)
			: written.created && written.openedStat.size === 0n;
	const completeWrite = written.afterStat.size === written.openedStat.size + written.frameBytes;
	if (!prefixMatchesOpened || !completeWrite) {
		frameFileCache.delete(path);
		return;
	}
	const validations = new Map<string, unknown>();
	if (validator && nextState !== undefined) {
		validations.set(validator.cacheKey, nextState);
	}
	cacheFrameFile(path, {
		identity: statIdentity(written.afterStat),
		frames: [...prefix.frames, data],
		incompleteTail: false,
		validations,
	});
}

export function appendDurableFrame<T>(
	path: string,
	data: unknown,
	validation?: DurableFrameValidator<T> | ((frames: unknown[]) => void),
): void {
	// Validate framing and the owner's complete candidate history once, before recognition.
	const prefix = readDurableFramePrefix(path);
	if (prefix.incompleteTail) {
		throw new Error("incomplete journal frame");
	}
	const validator = typeof validation === "function" ? undefined : validation;
	const validateAllCompat = typeof validation === "function" ? validation : undefined;
	const nextState = validateAppendPayload(path, prefix, validator, validateAllCompat, data);
	const written = writeAppendFrame(path, data);
	rememberAppendedFrame(path, prefix, { written, data, validator, nextState });
}

/** Opens a read-write descriptor without following a swapped-in symlink. */
export function fsyncExistingRegularFile(path: string): boolean {
	let fd: number | undefined;
	try {
		fd = openExistingRegularFileNoFollow(path, constants.O_RDWR);
		fsyncSync(fd);
		return true;
	} catch {
		return false;
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// fsync already established the durability decision.
			}
		}
	}
}

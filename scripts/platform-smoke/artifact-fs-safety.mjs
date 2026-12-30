/**
 * No-follow filesystem safety primitives shared by artifact scanning, bundling, and extraction:
 * symlink-proof identity tracking, trusted-root traversal, bounded reads, safe extraction
 * writes/cleanup, and the exclusive spill-file writer used when a bundle is too big to inline.
 */

import { randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	fsyncSync,
	lstatSync,
	openSync,
	readSync,
	readdirSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { MAX_BUNDLE_FILE_BYTES } from "./artifact-bundle-contract.mjs";
import { writeExtractedFilesAnchored } from "./artifact-anchored-extract.mjs";

/** @import {Stats} from "node:fs" */
/** @typedef {{dev:number|bigint,ino:number|bigint}} Identity */
/** @typedef {ReturnType<typeof openTrustedDirectory>} Directory */
/** @typedef {Omit<Directory,"descriptor"> & {descriptor?:number}} DirectorySnapshot */
/** @typedef {(path:string,parents:undefined,root:string)=>void} Report */
/** @typedef {Parameters<typeof writeExtractedFilesAnchored>[1]} Files */
/** @typedef {{ok:true,content:Buffer} | {ok:false,reason:string,size?:number}} FileSnapshot */
/**
 * @param {Identity} left
 * @param {Identity} right
 */
function sameFileIdentity(left, right) {
	return left.dev === right.dev && left.ino === right.ino;
}

/**
 * @param {import('node:fs').BigIntStats} left
 * @param {import('node:fs').BigIntStats} right
 */
function sameStableFileSnapshot(left, right) {
	return (
		sameFileIdentity(left, right) &&
		left.size === right.size &&
		left.mode === right.mode &&
		left.nlink === right.nlink &&
		left.mtimeNs === right.mtimeNs &&
		left.ctimeNs === right.ctimeNs
	);
}

/**
 * @param {Stats} left
 * @param {Stats} right
 * @param {boolean} immutable
 */
function sameDirectorySnapshot(left, right, immutable) {
	return (
		sameFileIdentity(left, right) &&
		(!immutable ||
			(left.ctimeMs === right.ctimeMs &&
				left.mtimeMs === right.mtimeMs &&
				left.size === right.size &&
				left.mode === right.mode &&
				left.nlink === right.nlink))
	);
}

/** @param {DirectorySnapshot} directory */
export function reverifyDirectory(directory) {
	try {
		const current = lstatSync(directory.path);
		return (
			current.isDirectory() &&
			!current.isSymbolicLink() &&
			sameDirectorySnapshot(directory.stat, current, directory.immutable) &&
			(directory.descriptor === undefined ||
				sameDirectorySnapshot(directory.stat, fstatSync(directory.descriptor), directory.immutable))
		);
	} catch {
		return false;
	}
}

/** @param {Directory[]} directories */
export function reverifyDirectories(directories) {
	return directories.every(reverifyDirectory);
}

/**
 * @param {string} path
 * @param {Directory[]} [parentDirectories]
 */
export function openRegularFileNoFollow(path, parentDirectories = []) {
	if (!reverifyDirectories(parentDirectories)) {
		throw new Error("parent directory changed before file open");
	}
	const before = lstatSync(path);
	if (!before.isFile() || before.isSymbolicLink()) {
		throw new Error("path is not a regular file");
	}
	if (!reverifyDirectories(parentDirectories)) {
		throw new Error("parent directory changed before file open");
	}
	/** @type {number|undefined} */
	let descriptor;
	try {
		descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
		const opened = fstatSync(descriptor);
		const after = lstatSync(path);
		if (
			!opened.isFile() ||
			!after.isFile() ||
			after.isSymbolicLink() ||
			!sameFileIdentity(before, opened) ||
			!sameFileIdentity(opened, after) ||
			!reverifyDirectories(parentDirectories)
		) {
			throw new Error("path changed while opening regular file");
		}
		return descriptor;
	} catch (error) {
		if (descriptor !== undefined) {
			try {
				closeSync(descriptor);
			} catch {
				// Preserve the original operation result.
			}
		}
		throw error;
	}
}

/**
 * @param {string} path
 * @param {number} [maxBytes]
 * @param {Directory[]} [parentDirectories]
 * @returns {FileSnapshot}
 */
export function boundedFileSnapshot(path, maxBytes = MAX_BUNDLE_FILE_BYTES, parentDirectories = []) {
	/** @type {number|undefined} */
	let descriptor;
	/** @type {FileSnapshot} */
	let result;
	try {
		descriptor = openRegularFileNoFollow(path, parentDirectories);
		const before = fstatSync(descriptor, { bigint: true });
		if (!before.isFile()) {
			result = { ok: false, reason: "non-regular-entry" };
		} else if (before.size > BigInt(maxBytes)) {
			result = { ok: false, reason: "file-size", size: Number(before.size) };
		} else if (!reverifyDirectories(parentDirectories)) {
			result = { ok: false, reason: "file-changed" };
		} else {
			const content = Buffer.alloc(Number(before.size));
			let offset = 0;
			while (offset < content.length) {
				const bytesRead = readSync(descriptor, content, offset, content.length - offset, null);
				if (bytesRead === 0) {
					break;
				}
				offset += bytesRead;
			}
			const after = fstatSync(descriptor, { bigint: true });
			result =
				offset === Number(before.size) &&
				sameStableFileSnapshot(before, after) &&
				reverifyDirectories(parentDirectories)
					? { ok: true, content }
					: { ok: false, reason: "file-changed" };
		}
	} catch {
		result = { ok: false, reason: "file-read" };
	}
	if (descriptor !== undefined) {
		try {
			closeSync(descriptor);
		} catch {
			return { ok: false, reason: "file-close" };
		}
	}
	return result;
}

/**
 * Open a directory descriptor whose identity is pinned against symlink/rename swaps.
 *
 * `immutable: true` marks a traversal root/ancestor: its full stat snapshot (ctime/mtime/size/
 * mode/nlink) must stay frozen for the life of the walk, so `reverifyDirectory` compares the
 * whole snapshot — used for read-only scanning and bundling.
 * `immutable: false` (default) marks an extraction destination, where only device+inode identity
 * is pinned, since mtime/size legitimately change as files are written into it.
 */
/**
 * @param {string} path
 * @param {{immutable?:boolean,created?:boolean}} [options]
 */
export function openTrustedDirectory(path, { immutable = false, created = false } = {}) {
	const before = lstatSync(path);
	if (!before.isDirectory() || before.isSymbolicLink()) {
		throw new Error("trusted directory target is not a real directory");
	}
	/** @type {number|undefined} */
	let descriptor;
	try {
		descriptor = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
		const opened = fstatSync(descriptor);
		const after = lstatSync(path);
		if (
			!opened.isDirectory() ||
			!after.isDirectory() ||
			after.isSymbolicLink() ||
			!sameFileIdentity(before, opened) ||
			!sameFileIdentity(opened, after)
		) {
			throw new Error("trusted directory target changed");
		}
		return { path, stat: opened, descriptor, immutable, created };
	} catch (error) {
		if (descriptor !== undefined) {
			try {
				closeSync(descriptor);
			} catch {
				// Preserve the original operation result.
			}
		}
		throw error;
	}
}

/** @param {Directory | undefined} directory */
function closeDirectory(directory) {
	if (directory?.descriptor !== undefined) {
		closeSync(directory.descriptor);
	}
}

/** @param {string} root */
function canonicalTraversalRoot(root) {
	const lexicalRoot = resolve(root);
	const final = lstatSync(lexicalRoot);
	if (!final.isDirectory() || final.isSymbolicLink()) {
		throw new Error("artifact root is not a real directory");
	}
	const actualRoot = realpathSync(lexicalRoot);
	for (const lexicalBase of [resolve(process.cwd()), resolve(tmpdir())]) {
		const rel = relative(lexicalBase, lexicalRoot);
		if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
			continue;
		}
		if (actualRoot === resolve(realpathSync(lexicalBase), rel)) {
			return actualRoot;
		}
	}
	throw new Error("artifact root is outside a trusted canonical base");
}

/** @param {string} name */
function isNonArtifactInfrastructureDirectory(name) {
	return /^(?:node_modules|\.git)$/i.test(name);
}

/** Binary-safe, no-follow, symlink-race-proof walk of every file under a trusted root. */
/**
 * @param {string} root
 * @param {{directoryRead:Report,fileRead:Report,nonRegular:Report,file:(path:string,parents:Directory[],root:string)=>void}} handlers
 */
export function walkArtifactTree(root, handlers) {
	/** @type {Directory} */
	let rootDirectory;
	try {
		rootDirectory = openTrustedDirectory(canonicalTraversalRoot(root), { immutable: true });
	} catch {
		handlers.directoryRead(resolve(root), undefined, resolve(root));
		return;
	}
	/**
	 * @param {Report} handler
	 * @param {string} path
	 */
	function report(handler, path) {
		handler(path, undefined, rootDirectory.path);
	}
	/**
	 * @param {Directory} directory
	 * @param {Report} handler
	 * @param {string} path
	 */
	function closeDirectorySafely(directory, handler, path) {
		try {
			closeDirectory(directory);
		} catch {
			report(handler, path);
		}
	}
	/**
	 * @param {string} path
	 * @param {Directory[]} guards
	 */
	function walkChild(path, guards) {
		/** @type {Directory|undefined} */
		let child;
		try {
			child = openTrustedDirectory(path, { immutable: true });
			if (!reverifyDirectories(guards)) {
				throw new Error("artifact ancestor changed");
			}
			walk(child, guards);
		} catch {
			report(handlers.directoryRead, path);
		} finally {
			if (child) {
				closeDirectorySafely(child, handlers.directoryRead, path);
			}
		}
	}
	/**
	 * @param {Directory} directory
	 * @param {Directory[]} ancestors
	 */
	function walk(directory, ancestors) {
		const guards = [...ancestors, directory];
		/** @type {import("node:fs").Dirent[]} */
		let entries;
		try {
			if (!reverifyDirectories(guards)) {
				throw new Error("artifact directory changed before read");
			}
			entries = readdirSync(directory.path, { withFileTypes: true });
			if (!reverifyDirectories(guards)) {
				throw new Error("artifact directory changed after read");
			}
		} catch {
			report(handlers.directoryRead, directory.path);
			return;
		}
		for (const entry of entries) {
			if (!reverifyDirectories(guards)) {
				report(handlers.directoryRead, directory.path);
				return;
			}
			const path = resolve(directory.path, entry.name);
			/** @type {Stats|undefined} */
			let stat;
			try {
				stat = lstatSync(path);
			} catch {
				report(handlers.fileRead, path);
				continue;
			}
			if (stat.isDirectory() && !stat.isSymbolicLink()) {
				if (isNonArtifactInfrastructureDirectory(entry.name)) {
					continue;
				}
				walkChild(path, guards);
				if (!reverifyDirectories(guards)) {
					report(handlers.directoryRead, directory.path);
					return;
				}
			} else if (stat.isFile() && !stat.isSymbolicLink()) {
				handlers.file(path, guards, rootDirectory.path);
			} else {
				report(handlers.nonRegular, path);
			}
		}
	}
	try {
		walk(rootDirectory, []);
	} finally {
		try {
			closeDirectory(rootDirectory);
		} catch {
			report(handlers.directoryRead, rootDirectory.path);
		}
	}
}

/** @param {string} path */
function missingPath(path) {
	try {
		return { stat: lstatSync(path) };
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return {};
		}
		throw error;
	}
}

/**
 * @param {string} outputDir
 * @param {Files} files
 */
function preflightExtraction(outputDir, files) {
	const root = openTrustedDirectory(resolve(outputDir));
	try {
		const directoryPaths = new Set([root.path]);
		for (const file of files) {
			let path = dirname(resolve(outputDir, file.path));
			while (path !== root.path) {
				directoryPaths.add(path);
				path = dirname(path);
			}
		}
		const paths = [...directoryPaths].sort((left, right) => left.split(/[/\\]/).length - right.split(/[/\\]/).length);
		for (const path of paths) {
			const { stat } = missingPath(path);
			if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
				throw new Error("artifact destination parent is not a real directory");
			}
		}
		for (const file of files) {
			const path = resolve(outputDir, file.path);
			if (missingPath(path).stat) {
				throw new Error("artifact destination already exists");
			}
		}
		return { root };
	} catch (error) {
		try {
			closeSync(root.descriptor);
		} catch {
			// Preserve the original operation result.
		}
		throw error;
	}
}

/** Write prevalidated `{path, content}` files through descriptor-relative POSIX extraction and return
 * the `writeExtractedFilesAnchored` outcome; a destination that fails preflight is `rejected`. */
/**
 * @param {string} outputDir
 * @param {Files} files
 */
export function writeExtractedFiles(outputDir, files) {
	/** @type {ReturnType<typeof preflightExtraction>|undefined} */
	let preflight;
	let outcome = "rejected";
	try {
		preflight = preflightExtraction(outputDir, files);
		outcome = writeExtractedFilesAnchored(preflight.root.path, files, preflight.root.stat);
	} catch {
		// A failed preflight rejects extraction.
	}
	if (preflight?.root.descriptor !== undefined) {
		try {
			closeSync(preflight.root.descriptor);
		} catch {
			// Preserve the original operation result.
		}
	}
	return outcome;
}

/**
 * @param {string} path
 * @param {number} descriptor
 * @param {Stats} stat
 * @param {Uint8Array} content
 */
function writeSpillContents(path, descriptor, stat, content) {
	const afterOpen = lstatSync(path);
	if (!stat.isFile() || !afterOpen.isFile() || afterOpen.isSymbolicLink() || !sameFileIdentity(stat, afterOpen)) {
		throw new Error("platform artifact bundle changed while opening");
	}
	let offset = 0;
	while (offset < content.length) {
		const written = writeSync(descriptor, content, offset, content.length - offset);
		if (written < 1) {
			throw new Error("platform artifact bundle write made no progress");
		}
		offset += written;
	}
	const afterWrite = lstatSync(path);
	if (
		!afterWrite.isFile() ||
		afterWrite.isSymbolicLink() ||
		!sameFileIdentity(stat, fstatSync(descriptor)) ||
		!sameFileIdentity(stat, afterWrite)
	) {
		throw new Error("platform artifact bundle changed while writing");
	}
}
/** Exclusively create `path` (no-follow, fails if it already exists) and write `content` to it,
 * verifying identity before and after the write and unlinking on any failure. */
/**
 * @param {string} path
 * @param {Uint8Array} content
 */
export function writeBundleSpillFile(path, content) {
	/** @type {number|undefined} */
	let descriptor;
	/** @type {Stats|undefined} */
	let stat;
	/** @type {unknown} */
	let failure;
	try {
		descriptor = openSync(
			path,
			constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
			0o600,
		);
		stat = fstatSync(descriptor);
		writeSpillContents(path, descriptor, stat, content);
	} catch (error) {
		failure = error;
	}
	if (descriptor !== undefined) {
		try {
			closeSync(descriptor);
		} catch (error) {
			failure ??= error;
		}
	}
	if (failure !== undefined) {
		if (stat) {
			try {
				const current = lstatSync(path);
				if (current.isFile() && !current.isSymbolicLink() && sameFileIdentity(stat, current)) {
					unlinkSync(path);
				}
			} catch {
				// Preserve the original operation result.
			}
		}
		throw failure instanceof Error
			? failure
			: new Error("Failed to write platform artifact bundle", { cause: failure });
	}
}

/**
 * Best-effort fsync of a directory descriptor after an atomic rename.
 * Ignores EINVAL/EPERM/EBADF on filesystems or platforms where directory fsync is unsupported.
 *
 * @param {string} directoryPath
 */
function fsyncDirectoryBestEffort(directoryPath) {
	/** @type {number | undefined} */
	let dirFd;
	try {
		dirFd = openSync(directoryPath, constants.O_RDONLY);
		fsyncSync(dirFd);
	} catch (error) {
		const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
		if (code !== "EINVAL" && code !== "EPERM" && code !== "EBADF" && code !== "EACCES") {
			throw error;
		}
	} finally {
		if (dirFd !== undefined) {
			closeSync(dirFd);
		}
	}
}

/**
 * Atomically write UTF-8 text to `outPath` via an exclusive sibling temp file, fsync, rename,
 * and best-effort parent directory fsync, unlinking the temp file on failure.
 *
 * @param {string} outPath
 * @param {string} content
 */
export function writeAtomicUtf8FileSync(outPath, content) {
	const parentDir = dirname(outPath);
	const tmpPath = resolve(parentDir, `.${basename(outPath)}.${process.pid}.${randomUUID()}.tmp`);
	let renamed = false;
	try {
		const fd = openSync(tmpPath, "wx", 0o644);
		try {
			writeFileSync(fd, content, "utf8");
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(tmpPath, outPath);
		renamed = true;
		fsyncDirectoryBestEffort(parentDir);
	} finally {
		if (!renamed) {
			try {
				unlinkSync(tmpPath);
			} catch {
				// Preserve the original failure when cleanup also fails or temp was never created.
			}
		}
	}
}

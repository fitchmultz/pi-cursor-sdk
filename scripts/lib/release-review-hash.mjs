import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * @param {import("node:fs").PathOrFileDescriptor} path
 * @param {string} [algorithm]
 * @param {import("node:crypto").BinaryToTextEncoding} [encoding]
 * @returns {string}
 */
export function hash(path, algorithm = "sha256", encoding = "hex") {
	return createHash(algorithm).update(readFileSync(path)).digest(encoding);
}

/**
 * @param {import("node:crypto").BinaryLike} value
 * @returns {string}
 */
export const digest = (value) => createHash("sha256").update(value).digest("hex");

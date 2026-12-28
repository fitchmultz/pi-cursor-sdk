import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * @param {string} directory
 * @param {string} filename
 * @param {string | Uint8Array} data
 */
export function writeRawTestEvidence(directory, filename, data) {
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, filename), data);
}

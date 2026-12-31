import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
	PLATFORM_ARTIFACT_BUNDLE_END,
	PLATFORM_ARTIFACT_BUNDLE_START,
	type PlatformArtifactBundle,
} from "../../scripts/platform-smoke/artifacts.mjs";

export function artifactEntry(path: string, content: string | Buffer): PlatformArtifactBundle["files"][number] {
	const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
	return { path, size: bytes.length, contentBase64: bytes.toString("base64") };
}

// Bypass the production formatter to exercise the receiver's independent validation.
export function platformArtifactWire(json: string): string {
	const compressed = gzipSync(json, { level: 1 });
	return `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify({
		encoding: "gzip-base64",
		size: compressed.length,
		sha256: createHash("sha256").update(compressed).digest("hex"),
		contentBase64: compressed.toString("base64"),
	})}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
}

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * @param {string} path
 * @param {string} text
 * @returns {void}
 */
function writeUtf8(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text, "utf8");
}

/**
 * @param {readonly string[]} argv
 * @returns {string[]}
 */
export function redactedArgv(argv) {
	/** @type {string[]} */
	const redacted = [];
	let redactNext = false;
	for (const arg of argv) {
		if (redactNext) {
			redacted.push("[redacted]");
			redactNext = false;
			continue;
		}
		if (arg === "--prompt" || arg === "--prompt-file") {
			redacted.push(arg);
			redactNext = true;
			continue;
		}
		if (arg.startsWith("--prompt=") || arg.startsWith("--prompt-file=")) {
			const [flag = arg] = arg.split("=", 1);
			redacted.push(`${flag}=[redacted]`);
			continue;
		}
		redacted.push(arg);
	}
	return redacted;
}

/**
 * @param {string} prompt
 * @returns {string}
 */
export function promptDigest(prompt) {
	return createHash("sha256").update(prompt).digest("hex");
}

/**
 * @param {unknown} path
 * @returns {string | undefined}
 */
function manifestExistingPath(path) {
	return typeof path === "string" && path.length > 0 && existsSync(path) ? path : undefined;
}

/**
 * @param {string} path
 * @param {Record<string, unknown>} options
 * @param {Record<string, unknown>} artifacts
 * @param {Record<string, unknown>} [failure]
 * @returns {void}
 */
export function writeVisualManifest(path, options, artifacts, failure) {
	/** @type {Record<string, string>} */
	const paths = {};
	/**
	 * @param {string} key
	 * @param {unknown} candidate
	 * @returns {void}
	 */
	const addPath = (key, candidate) => {
		const existing = manifestExistingPath(candidate);
		if (existing !== undefined) {
			paths[key] = existing;
		}
	};
	addPath("ansi", artifacts["ansiPath"]);
	addPath("text", artifacts["textPath"]);
	addPath("html", artifacts["htmlPath"]);
	if (artifacts["pngWritten"] === true) {
		addPath("png", artifacts["pngPath"]);
	}
	addPath("jsonlPathFile", artifacts["jsonlPathFile"]);
	addPath("jsonl", artifacts["jsonlPath"]);
	const prompt = options["prompt"];
	if (typeof prompt !== "string") {
		throw new TypeError("options.prompt must be a string");
	}
	writeUtf8(
		path,
		`${JSON.stringify(
			{
				schemaVersion: 1,
				kind: "visual-tui-smoke-manifest",
				label: options["label"],
				safeLabel: options["safeLabel"],
				promptLength: prompt.length,
				promptSha256: promptDigest(prompt),
				width: options["width"],
				height: options["height"],
				model: options["model"],
				mode: options["mode"],
				cwd: options["cwd"],
				ext: options["ext"],
				outDir: options["outDir"],
				sessionDir: options["sessionDir"],
				sessionId: options["sessionId"],
				waitMs: options["waitMs"],
				startupMs: options["startupMs"],
				screenshot: options["screenshot"],
				paths,
				// pi's pane state when it was read; cleanup's tmux hangup is not proof that pi exited.
				...(artifacts["pi"] !== undefined && artifacts["pi"] !== null ? { pi: artifacts["pi"] } : {}),
				command: {
					argv: redactedArgv(process.argv.slice(2)),
					cwd: process.cwd(),
					pid: process.pid,
				},
				...(failure ? { failure } : {}),
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		)}\n`,
	);
}

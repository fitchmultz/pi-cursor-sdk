/**
 * @typedef {{ type: string, [key: string]: unknown }} PiRpcRecord
 */

/**
 * @typedef {PiRpcRecord & {
 *   type: "response",
 *   id: string,
 *   success: boolean,
 *   data?: unknown,
 *   error?: unknown,
 * }} PiRpcResponse
 */

/**
 * @typedef {{
 *   readonly events: PiRpcRecord[],
 *   readonly stderr: string,
 *   send: (type: string, extra?: Record<string, unknown>, timeoutMs?: number) => Promise<PiRpcResponse>,
 *   close: (reason: Error | PromiseLike<Error>) => void,
 * }} PiRpcChannel
 */

/**
 * @typedef {{
 *   resolve: (response: PiRpcResponse) => void,
 *   reject: (error: Error) => void,
 *   timer: NodeJS.Timeout,
 * }} PendingPiRpcRequest
 */

/**
 * @param {unknown} value
 * @returns {value is PiRpcRecord}
 */
function isPiRpcRecord(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		"type" in value &&
		typeof value.type === "string"
	);
}

/**
 * @param {PiRpcRecord} value
 * @returns {value is PiRpcResponse}
 */
function isPiRpcResponse(value) {
	return value.type === "response" && typeof value["id"] === "string" && typeof value["success"] === "boolean";
}

/**
 * @param {string | Buffer} chunk
 * @returns {string}
 */
function chunkToUtf8(chunk) {
	return typeof chunk === "string" ? chunk : chunk.toString("utf8");
}

/**
 * Pi RPC request state for one smoke child: strict JSONL framing, request IDs, per-request
 * timeouts and a single close path. Callers own process termination and route the child's
 * close/error events to close() under their own shutdown policy.
 *
 * @param {import("node:child_process").ChildProcessWithoutNullStreams} child
 * @param {{ idPrefix: string }} options
 * @returns {PiRpcChannel}
 */
export function createPiRpcChannel(child, { idPrefix }) {
	/** @type {PiRpcRecord[]} */
	const events = [];
	/** @type {Map<string, PendingPiRpcRequest>} */
	const pending = new Map();
	let requestId = 0;
	let stdoutBuffer = "";
	let stderr = "";
	/** @type {Promise<Error> | undefined} */
	let closeReason;

	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (/** @type {string | Buffer} */ chunk) => {
		stderr += chunkToUtf8(chunk);
	});
	// Pi frames records with LF only; U+2028/U+2029 stay inside JSON strings, so no readline.
	child.stdout.on("data", (/** @type {string | Buffer} */ chunk) => {
		stdoutBuffer += chunkToUtf8(chunk);
		let newlineIndex = stdoutBuffer.indexOf("\n");
		while (newlineIndex >= 0) {
			const line = stdoutBuffer.slice(0, newlineIndex);
			stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
			newlineIndex = stdoutBuffer.indexOf("\n");
			if (line.trim().length === 0) {
				continue;
			}
			/** @type {unknown} */
			let parsed;
			try {
				parsed = JSON.parse(line);
			} catch {
				continue;
			}
			if (!isPiRpcRecord(parsed)) {
				continue;
			}
			const request = isPiRpcResponse(parsed) ? pending.get(parsed.id) : undefined;
			if (!request) {
				events.push(parsed);
			} else if (!closeReason && isPiRpcResponse(parsed)) {
				pending.delete(parsed.id);
				clearTimeout(request.timer);
				request.resolve(parsed);
			}
		}
	});

	// The first reason wins. Responses stop settling at once; pending and later requests reject
	// with the reason once it resolves, so a caller can hold settlement behind its own shutdown.
	/**
	 * @param {Error | PromiseLike<Error>} reason
	 * @returns {void}
	 */
	const close = (reason) => {
		if (closeReason) {
			return;
		}
		closeReason = Promise.resolve(reason);
		for (const request of pending.values()) {
			clearTimeout(request.timer);
		}
		const rejectPending = (/** @type {Error} */ error) => {
			for (const request of pending.values()) {
				request.reject(error);
			}
			pending.clear();
		};
		closeReason
			.then((error) => {
				rejectPending(error);
				return true;
			})
			.catch((/** @type {unknown} */ error) => {
				rejectPending(error instanceof Error ? error : new Error(String(error), { cause: error }));
			});
	};

	/**
	 * @param {string} type
	 * @param {Record<string, unknown>} [extra]
	 * @param {number} [timeoutMs]
	 * @returns {Promise<PiRpcResponse>}
	 */
	const send = async (type, extra = {}, timeoutMs = 120_000) => {
		if (closeReason) {
			throw await closeReason;
		}
		return await new Promise((resolve, reject) => {
			const id = `${idPrefix}_${++requestId}`;
			const record = `${JSON.stringify({ id, type, ...extra })}\n`;
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`timeout waiting for ${type}. Stderr: ${stderr}`));
			}, timeoutMs);
			pending.set(id, { resolve, reject, timer });
			child.stdin.write(record);
		});
	};

	return {
		events,
		send,
		close,
		get stderr() {
			return stderr;
		},
	};
}

/// <reference types="node" />
import { AsyncLocalStorage } from "node:async_hooks";
import { isUtf8 } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";

/**
 * @typedef {import("./cursor-sdk-output-filter.d.mts").CursorSdkCapabilityNotice} CursorSdkCapabilityNotice
 * @typedef {import("./cursor-sdk-output-filter.d.mts").CursorSdkOutputNoticeHandler} CursorSdkOutputNoticeHandler
 * @typedef {"outsidePlugin" | "parserUnavailable" | "noise"} OutputClassification
 * @typedef {{ active: boolean }} SuppressionScope
 * @typedef {{ kind: "empty" }} EmptyParserState
 * @typedef {{ kind: "transparent" }} TransparentParserState
 * @typedef {{
 *   kind: "candidate";
 *   chunks: Buffer[];
 *   size: number;
 *   text: string;
 *   decoder: StringDecoder;
 *   owner: CursorSdkOutputNoticeHandler | undefined;
 *   suppressed: boolean;
 * }} CandidateParserState
 * @typedef {EmptyParserState | TransparentParserState | CandidateParserState} ParserState
 * @typedef {typeof process.stdout.write} ProcessWrite
 * @typedef {{
 *   write: ProcessWrite;
 *   flush: () => void;
 *   restore: () => void;
 *   console?: Console | undefined;
 * }} OutputFilterSink
 * @typedef {{
 *   stdoutWrite: ProcessWrite;
 *   stderrWrite: ProcessWrite;
 * }} OriginalProcessWrites
 * @typedef {{
 *   suppression: AsyncLocalStorage<SuppressionScope | false>;
 *   noticeOwner: AsyncLocalStorage<CursorSdkOutputNoticeHandler | undefined>;
 *   installs: number;
 *   originals: OriginalProcessWrites | undefined;
 *   sinks: [OutputFilterSink, OutputFilterSink] | undefined;
 *   processCleanup: (() => void) | undefined;
 *   savedOwnWriteDescriptors?: [PropertyDescriptor | undefined, PropertyDescriptor | undefined] | undefined;
 * }} OutputFilterState
 * @typedef {((err?: Error | null) => void) | undefined} WriteCallback
 */

const FILTER_STATE_SYMBOL = Symbol.for("pi-cursor-sdk:output-filter:v1");

/**
 * @param {unknown} value
 * @returns {value is OriginalProcessWrites}
 */
function isOriginalProcessWrites(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		"stdoutWrite" in value &&
		typeof value.stdoutWrite === "function" &&
		"stderrWrite" in value &&
		typeof value.stderrWrite === "function"
	);
}

/**
 * @param {unknown} value
 * @returns {value is OutputFilterSink}
 */
function isOutputFilterSink(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		"write" in value &&
		typeof value.write === "function" &&
		"flush" in value &&
		typeof value.flush === "function" &&
		"restore" in value &&
		typeof value.restore === "function"
	);
}

/**
 * @param {object} value
 * @param {string} key
 * @param {"boolean" | "function"} expectedType
 * @returns {boolean}
 */
function hasOptionalTypedField(value, key, expectedType) {
	if (!Object.hasOwn(value, key)) {
		return true;
	}
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	/** @type {unknown} */
	const field = descriptor?.value;
	return field === undefined || typeof field === expectedType;
}

/**
 * @param {unknown} value
 * @returns {value is PropertyDescriptor}
 */
function isPropertyDescriptor(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		hasOptionalTypedField(value, "configurable", "boolean") &&
		hasOptionalTypedField(value, "enumerable", "boolean") &&
		hasOptionalTypedField(value, "writable", "boolean") &&
		hasOptionalTypedField(value, "get", "function") &&
		hasOptionalTypedField(value, "set", "function")
	);
}

/**
 * @param {unknown} value
 * @returns {value is [PropertyDescriptor | undefined, PropertyDescriptor | undefined]}
 */
function isSavedOwnWriteDescriptors(value) {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		(value[0] === undefined || isPropertyDescriptor(value[0])) &&
		(value[1] === undefined || isPropertyDescriptor(value[1]))
	);
}

/**
 * @param {object} value
 * @returns {boolean}
 */
function hasValidOutputFilterSlots(value) {
	if ("originals" in value && value.originals !== undefined && !isOriginalProcessWrites(value.originals)) {
		return false;
	}
	if (
		"sinks" in value &&
		value.sinks !== undefined &&
		(!Array.isArray(value.sinks) || value.sinks.length !== 2 || !value.sinks.every(isOutputFilterSink))
	) {
		return false;
	}
	if (
		"savedOwnWriteDescriptors" in value &&
		value.savedOwnWriteDescriptors !== undefined &&
		!isSavedOwnWriteDescriptors(value.savedOwnWriteDescriptors)
	) {
		return false;
	}
	return (
		!("processCleanup" in value) || value.processCleanup === undefined || typeof value.processCleanup === "function"
	);
}

/**
 * @param {unknown} value
 * @returns {value is OutputFilterState}
 */
function isOutputFilterState(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		"suppression" in value &&
		value.suppression instanceof AsyncLocalStorage &&
		"noticeOwner" in value &&
		value.noticeOwner instanceof AsyncLocalStorage &&
		"installs" in value &&
		typeof value.installs === "number" &&
		hasValidOutputFilterSlots(value)
	);
}

/** @returns {OutputFilterState} */
function getOutputFilterState() {
	// npm 0.5.31 reads this slot directly; 0.5.62 mirrors it on globalThis.
	// Both restore `originals` on the last release, regardless of who installed
	// the sinks. The globalThis-only `patches` layout never shipped to npm.
	const descriptor = Object.getOwnPropertyDescriptor(process, FILTER_STATE_SYMBOL);
	/** @type {unknown} */
	const raw = descriptor?.value;
	if (isOutputFilterState(raw)) {
		return raw;
	}
	/** @type {OutputFilterState} */
	const created = {
		suppression: new AsyncLocalStorage(),
		noticeOwner: new AsyncLocalStorage(),
		installs: 0,
		originals: undefined,
		sinks: undefined,
		processCleanup: undefined,
		savedOwnWriteDescriptors: undefined,
	};
	Object.defineProperty(process, FILTER_STATE_SYMBOL, {
		value: created,
		configurable: true,
		enumerable: false,
		writable: true,
	});
	return created;
}

const state = getOutputFilterState();
const cursorSdkOutputSuppression = state.suppression;
const noticeOwner = state.noticeOwner;
// ponytail: larger frames pass unchanged. Raise this cap for a captured larger
// SDK frame, or use a public SDK sink when unbounded suppression is required.
const MAX_CANDIDATE_BYTES = 16 * 1024;
const PARSER_WARNING =
	"shell-parser: tree-sitter natives are unavailable in this artifact; shell command analysis degrades to parsingFailed";
const PLUGIN_PREFIX = "[local-plugins-bootstrap] loadUserLocalPlugin ";
// Fixed compatibility notices remain exact. Only the event name varies in
// these two verified SDK templates; unrelated [hooks] warnings must pass.
const HOOK_EVENT_NOTICES = [
	{ prefix: '[hooks] Unknown Claude Code event "', suffix: '", skipping' },
	{ prefix: '[hooks] Claude Code event "', suffix: '" is not supported in Cursor and will be ignored' },
];
const HOOK_NOTICES = [
	...["startup", "resume", "clear", "compact"].map(
		(trigger) =>
			`[hooks] SessionStart trigger matcher "${trigger}" is not supported in Cursor, hooks will fire for all triggers`,
	),
	...["manual", "auto"].map(
		(trigger) =>
			`[hooks] PreCompact trigger matcher "${trigger}" is not supported in Cursor, hooks will fire for all triggers`,
	),
	'[hooks] Tool "Glob" is not supported in Cursor and will be ignored',
];

export const CURSOR_SDK_STARTUP_NOISE_PATTERNS = [
	"managed_skills.startup_inventory",
	"managed_skills.removed",
	"CursorPluginsAgentSkillsService load completed",
	"LocalCursorRulesService load completed",
	"AgentSkillsCursorRulesService load completed",
];

/** @type {Record<CursorSdkCapabilityNotice, string>} */
const CURSOR_SDK_CAPABILITY_NOTICES = {
	outsidePlugin:
		"Cursor skipped a local plugin because its symlink points outside the local plugin directory. Install it inside that directory to enable it.",
	parserUnavailable:
		"Cursor shell analysis is degraded because native parsers are unavailable (parsingFailed). Check the native parser installation or CURSOR_TREE_SITTER_VENDOR_DIR.",
};

/** @returns {boolean} */
export function isCursorSdkOutputSuppressed() {
	const store = cursorSdkOutputSuppression.getStore();
	return store !== undefined && store !== false && store.active;
}

/**
 * @param {unknown} value
 * @returns {value is PromiseLike<unknown>}
 */
function isPromiseLike(value) {
	return (
		(typeof value === "object" || typeof value === "function") &&
		value !== null &&
		"then" in value &&
		typeof value.then === "function"
	);
}

/**
 * @template T
 * @param {() => T} operation
 * @returns {T | Promise<Awaited<T>>}
 */
export function suppressCursorSdkOutput(operation) {
	// Detached SDK tasks inherit ALS, but must not inherit an unbounded mute
	// after Agent.create() settles. Only known frames stay hidden afterward.
	/** @type {SuppressionScope} */
	const scope = { active: true };
	return cursorSdkOutputSuppression.run(scope, () => {
		try {
			const result = operation();
			if (isPromiseLike(result)) {
				return Promise.resolve(result).finally(() => {
					scope.active = false;
				});
			}
			scope.active = false;
			return result;
		} catch (error) {
			scope.active = false;
			throw error;
		}
	});
}

/**
 * Attribution follows the request's async work, including overlapping native sessions.
 * @template T
 * @param {CursorSdkOutputNoticeHandler | undefined} handler
 * @param {() => T} operation
 * @returns {T}
 */
export function withCursorSdkOutputNoticeHandler(handler, operation) {
	return noticeOwner.run(handler, operation);
}

/**
 * @param {string} line
 * @param {boolean} [partial]
 * @returns {boolean}
 */
function hookEventNotice(line, partial = false) {
	return HOOK_EVENT_NOTICES.some(({ prefix, suffix }) => {
		if (partial && prefix.startsWith(line)) {
			return true;
		}
		if (!line.startsWith(prefix)) {
			return false;
		}
		const rest = line.slice(prefix.length);
		const quote = rest.indexOf('"');
		if (quote < 0) {
			return partial && !/[\r\n]/.test(rest);
		}
		if (quote === 0 || /[\r\n]/.test(rest.slice(0, quote))) {
			return false;
		}
		const ending = rest.slice(quote);
		return partial ? suffix.startsWith(ending) || ending === `${suffix}\r` : ending === suffix;
	});
}

/**
 * @param {string} text
 * @returns {OutputClassification | null}
 */
function classify(text) {
	if (text.replace(/\x1b\[[\d;]*m/g, "").includes("\x1b")) {
		return null;
	}
	const line = stripVTControlCharacters(text).replace(/\r?\n$/, "");
	if (line === PARSER_WARNING) {
		return "parserUnavailable";
	}
	if (
		/^\[local-plugins-bootstrap\] loadUserLocalPlugin [^\r\n]+ rejected: symlink target [^\r\n]+ is outside [^\r\n]+(?: \{[^\r\n]*\})?$/.test(
			line,
		)
	) {
		return "outsidePlugin";
	}
	if (HOOK_NOTICES.includes(line) || hookEventNotice(line)) {
		return "noise";
	}
	const info = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3} INFO  (.+?)(?: ctx=[^\s]+)?(?: meta=\{[^\r\n]*\})?$/.exec(
		line,
	);
	const message = info?.[1];
	if (message !== undefined && CURSOR_SDK_STARTUP_NOISE_PATTERNS.includes(message)) {
		return "noise";
	}
	return null;
}

/**
 * ponytail: framed text cannot attribute an identical complete SDK signature to
 * its emitter. Upgrade to a public SDK logger/sink when strict attribution exists.
 * @param {string} text
 * @returns {boolean}
 */
export function isCursorSdkStartupNoise(text) {
	return classify(text) === "noise";
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function possibleDiagnostic(text) {
	// Only SGR may lead a diagnostic; Pi cursor/prompt controls forward immediately.
	const withoutSgr = text.replace(/\x1b\[[\d;]*m/g, "");
	const plain = stripVTControlCharacters(withoutSgr.replace(/\x1b(?:\[[\d;]*)?$/, ""));
	if (withoutSgr.includes("\x1b") && !/\x1b(?:\[[\d;]*)?$/.test(withoutSgr)) {
		return false;
	}
	if (plain.length === 0) {
		return true;
	}
	if (
		HOOK_NOTICES.some((prefix) => prefix.startsWith(plain) || plain === `${prefix}\r`) ||
		hookEventNotice(plain, true)
	) {
		return true;
	}
	if (PARSER_WARNING.startsWith(plain) || plain === `${PARSER_WARNING}\r`) {
		return true;
	}
	if (PLUGIN_PREFIX.startsWith(plain) || plain.startsWith(PLUGIN_PREFIX)) {
		return true;
	}
	const timestamp = "00:00:00.000 INFO  ";
	const normalized = plain.replace(/\d/g, "0");
	if (timestamp.startsWith(normalized)) {
		return true;
	}
	if (!normalized.startsWith(timestamp)) {
		return false;
	}
	const message = plain.slice(timestamp.length);
	return CURSOR_SDK_STARTUP_NOISE_PATTERNS.some(
		(prefix) => prefix.startsWith(message) || message === prefix || message.startsWith(`${prefix} `),
	);
}

/**
 * @param {OutputClassification | null} kind
 * @param {CursorSdkOutputNoticeHandler | undefined} owner
 * @param {boolean} suppressed
 * @returns {boolean}
 */
function shouldSuppress(kind, owner, suppressed) {
	if (kind === null) {
		return suppressed;
	}
	if (kind === "noise") {
		return true;
	}
	if (owner === undefined) {
		return false;
	}
	// Report outside both scopes: a reporter may echo the original warning.
	// A failed native notice must not turn a capability warning into silence.
	try {
		return (
			cursorSdkOutputSuppression.run(false, () =>
				noticeOwner.run(undefined, () => owner(kind, CURSOR_SDK_CAPABILITY_NOTICES[kind])),
			) !== false
		);
	} catch {
		return false;
	}
}

// A sink is empty between frames, buffers one candidate frame, or delegates
// transparently after restoration. A candidate keeps its original bytes, the
// notice owner and creation mute from its start, and its own StringDecoder,
// which alone holds a split UTF-8 tail.
/** @type {EmptyParserState} */
const EMPTY = { kind: "empty" };
/** @type {TransparentParserState} */
const TRANSPARENT = { kind: "transparent" };

/**
 * @param {string | Uint8Array} chunk
 * @param {BufferEncoding | WriteCallback} [encodingOrCallback]
 * @returns {Buffer}
 */
function toBufferChunk(chunk, encodingOrCallback) {
	if (typeof chunk === "string") {
		const encoding = typeof encodingOrCallback === "string" ? encodingOrCallback : "utf8";
		return Buffer.from(chunk, encoding);
	}
	return Buffer.from(chunk);
}

/** @returns {CandidateParserState} */
function createCandidateFrame() {
	return {
		kind: "candidate",
		chunks: [],
		size: 0,
		text: "",
		decoder: new StringDecoder("utf8"),
		owner: noticeOwner.getStore(),
		suppressed: isCursorSdkOutputSuppressed(),
	};
}

/**
 * @param {ProcessWrite} write
 * @param {NodeJS.WriteStream} stream
 * @param {string | Uint8Array} chunk
 * @param {BufferEncoding | WriteCallback} [encodingOrCallback]
 * @param {WriteCallback} [callback]
 * @returns {boolean}
 */
function forwardWrite(write, stream, chunk, encodingOrCallback, callback) {
	if (typeof encodingOrCallback === "function") {
		if (typeof chunk === "string") {
			return write.call(stream, chunk, undefined, encodingOrCallback);
		}
		return write.call(stream, chunk, undefined, encodingOrCallback);
	}
	if (typeof chunk === "string") {
		return write.call(stream, chunk, encodingOrCallback, callback);
	}
	return write.call(stream, chunk, undefined, callback);
}

/**
 * @param {ProcessWrite} write
 * @param {NodeJS.WriteStream} stream
 * @returns {OutputFilterSink}
 */
function createFilteredProcessWrite(write, stream) {
	/** @type {ParserState} */
	let parser = EMPTY;

	/**
	 * Callers detach the frame first: a notice handler may write to this sink.
	 * @param {CandidateParserState} frame
	 * @param {Buffer[]} output
	 */
	function finish(frame, output) {
		const original = Buffer.concat(frame.chunks);
		const kind = isUtf8(original) ? classify(frame.text + frame.decoder.end()) : null;
		if (!shouldSuppress(kind, frame.owner, frame.suppressed)) {
			output.push(original);
		}
	}

	/**
	 * @param {Buffer} bytes
	 * @param {Buffer[]} output
	 */
	function consumeBytes(bytes, output) {
		for (let offset = 0; offset < bytes.length;) {
			// Restoration is terminal even if a notice handler restores mid-write.
			if (parser.kind === "transparent") {
				output.push(bytes.subarray(offset));
				break;
			}
			const newline = bytes.indexOf(10, offset);
			const end = newline < 0 ? bytes.length : newline + 1;
			const part = bytes.subarray(offset, end);
			// A write invocation is also a frame boundary after unknown bytes have
			// forwarded: Pi's native footer/prompt need not end with a newline.
			const frame = parser.kind === "empty" ? createCandidateFrame() : parser;
			parser = frame;
			frame.chunks.push(part);
			frame.size += part.length;
			if (frame.size <= MAX_CANDIDATE_BYTES) {
				frame.text += frame.decoder.write(part);
			}
			if (
				frame.size > MAX_CANDIDATE_BYTES ||
				frame.text.length === 0 ||
				(newline < 0 && !possibleDiagnostic(frame.text))
			) {
				parser = EMPTY;
				if (!frame.suppressed) {
					output.push(...frame.chunks);
				}
			} else if (newline >= 0) {
				parser = EMPTY;
				finish(frame, output);
			}
			offset = end;
		}
	}

	/**
	 * @param {string | Uint8Array} chunk
	 * @param {BufferEncoding | WriteCallback} [encodingOrCallback]
	 * @param {WriteCallback} [callback]
	 * @returns {boolean}
	 */
	const filteredWrite = (chunk, encodingOrCallback, callback) => {
		if (parser.kind === "transparent") {
			return forwardWrite(write, stream, chunk, encodingOrCallback, callback);
		}
		if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) {
			return forwardWrite(write, stream, chunk, encodingOrCallback, callback);
		}
		/** @type {Buffer[]} */
		const output = [];
		consumeBytes(toBufferChunk(chunk, encodingOrCallback), output);
		const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
		if (output.length > 0) {
			if (done) {
				return write.call(stream, Buffer.concat(output), undefined, done);
			}
			return write.call(stream, Buffer.concat(output));
		}
		if (done) {
			process.nextTick(done);
		}
		return true;
	};

	/**
	 * Settle a pending candidate on flush (keep filtering) or restore (terminal).
	 * @param {EmptyParserState | TransparentParserState} next
	 */
	function settle(next) {
		const frame = parser;
		if (frame.kind === "transparent") {
			return;
		}
		parser = next;
		/** @type {Buffer[]} */
		const output = [];
		if (frame.kind === "candidate") {
			finish(frame, output);
		}
		if (output.length > 0) {
			write.call(stream, Buffer.concat(output));
		}
	}

	return {
		write: filteredWrite,
		flush: () => settle(EMPTY),
		restore: () => settle(TRANSPARENT),
	};
}

/**
 * @param {OutputFilterSink} sink
 * @param {readonly ("log" | "info" | "warn" | "error")[]} methods
 */
function patchBunConsoleSink(sink, methods) {
	if (sink.console) {
		return;
	}
	sink.console = console;
	const unpatch = methods.map((method) => {
		const original = console[method];
		/**
		 * @this {unknown}
		 * @param {...unknown} args
		 */
		function filtered(...args) {
			sink.flush();
			if (sink.console) {
				// The SDK prints one formatted string. Count the console newline
				// against the frame limit; classify accepts a trailing newline too.
				const message = args[0];
				const kind =
					args.length === 1 && typeof message === "string" && Buffer.byteLength(message) < MAX_CANDIDATE_BYTES
						? classify(message)
						: null;
				if (shouldSuppress(kind, noticeOwner.getStore(), isCursorSdkOutputSuppressed())) {
					return;
				}
			}
			Reflect.apply(original, this, args);
		}
		console[method] = filtered;
		return () => {
			if (console[method] === filtered) {
				console[method] = original;
			}
		};
	});
	const restore = sink.restore;
	sink.restore = () => {
		sink.console = undefined;
		for (const undo of unpatch) {
			undo();
		}
		restore();
	};
}

// Bun bypasses process writes. Attach to the active v1 sinks, even when an
// older copy created them: every v1 owner calls sink.restore() on last release.
function installBunConsole() {
	if (typeof process.versions["bun"] !== "string" || !state.sinks) {
		return;
	}
	const [stdout, stderr] = state.sinks;
	patchBunConsoleSink(stdout, ["log", "info"]);
	patchBunConsoleSink(stderr, ["warn", "error"]);
}

/**
 * @param {{ write: ProcessWrite }} stream
 * @returns {ProcessWrite}
 */
function readWritePropertyValue(stream) {
	const write = stream.write;
	if (typeof write !== "function") {
		throw new TypeError("Process write stream write property is not callable.");
	}
	return write;
}

/**
 * @param {NodeJS.WriteStream} stream
 * @param {PropertyDescriptor | undefined} savedDescriptor
 * @param {boolean} hasSavedDescriptors
 * @param {ProcessWrite} fallbackValue
 */
function restoreStreamWrite(stream, savedDescriptor, hasSavedDescriptors, fallbackValue) {
	if (hasSavedDescriptors && savedDescriptor === undefined && Object.hasOwn(stream, "write")) {
		// Installation shadowed an inherited method.
		Reflect.deleteProperty(stream, "write");
	} else if (savedDescriptor === undefined || savedDescriptor.set !== undefined) {
		// A setter holds the actual value. Legacy installs also restore by assignment.
		stream.write = fallbackValue;
	} else {
		Object.defineProperty(stream, "write", savedDescriptor);
	}
}

/** @returns {() => void} */
export function installCursorSdkOutputFilter() {
	if (state.installs === 0) {
		state.savedOwnWriteDescriptors = [
			Object.getOwnPropertyDescriptor(process.stdout, "write"),
			Object.getOwnPropertyDescriptor(process.stderr, "write"),
		];
		const originals = {
			stdoutWrite: readWritePropertyValue(process.stdout),
			stderrWrite: readWritePropertyValue(process.stderr),
		};
		/** @type {[OutputFilterSink, OutputFilterSink]} */
		const sinks = [
			createFilteredProcessWrite(originals.stdoutWrite, process.stdout),
			createFilteredProcessWrite(originals.stderrWrite, process.stderr),
		];
		state.originals = originals;
		state.sinks = sinks;
		process.stdout.write = sinks[0].write;
		process.stderr.write = sinks[1].write;
	}
	installBunConsole();
	state.installs += 1;
	let restored = false;
	return () => {
		if (restored) {
			return;
		}
		restored = true;
		state.installs -= 1;
		if (state.installs > 0 || !state.sinks || !state.originals) {
			return;
		}
		const saved = state.savedOwnWriteDescriptors;
		state.savedOwnWriteDescriptors = undefined;
		// A later owner may wrap our methods. Keep its wrappers installed;
		// retained filter methods become transparent delegates on restoration.
		if (process.stdout.write === state.sinks[0].write) {
			restoreStreamWrite(process.stdout, saved?.[0], saved !== undefined, state.originals.stdoutWrite);
		}
		if (process.stderr.write === state.sinks[1].write) {
			restoreStreamWrite(process.stderr, saved?.[1], saved !== undefined, state.originals.stderrWrite);
		}
		const finishing = state.sinks;
		state.sinks = undefined;
		state.originals = undefined;
		for (const sink of finishing) {
			sink.restore();
		}
	};
}

/** One narrow, process-lifetime lease survives reload, removal and failed reload. */
export function installCursorSdkProcessOutputFilter() {
	if (state.processCleanup) {
		installBunConsole();
		return;
	}
	const restore = installCursorSdkOutputFilter();
	const flush = () => {
		for (const sink of state.sinks ?? []) {
			sink.flush();
		}
	};
	const cleanup = () => {
		if (state.processCleanup !== cleanup) {
			return;
		}
		state.processCleanup = undefined;
		process.off("beforeExit", flush);
		process.off("exit", onExit);
		restore();
	};
	const onExit = () => {
		flush();
		cleanup();
	};
	state.processCleanup = cleanup;
	// beforeExit may schedule more work: keep filtering until actual exit,
	// which flushes even when temporary owners still retain their leases.
	process.on("beforeExit", flush);
	process.once("exit", onExit);
}

// Canonical harness cleanup only; production owns this lease until process exit.
export const __testUtils = {
	resetProcessOutputFilter() {
		state.processCleanup?.();
	},
};

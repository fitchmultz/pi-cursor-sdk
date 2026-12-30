import type { RunError, RunResult } from "@cursor/sdk";
import { isContextOverflow, isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";
import type { CursorRuntime } from "./cursor-config.js";
import { asRecord } from "./cursor-record-utils.js";
import { scrubSensitiveText } from "./cursor-sensitive-text.js";

export const MISSING_CURSOR_API_KEY_MESSAGE =
	"Cursor SDK runs require a Cursor SDK API key. Cursor Agent CLI/Desktop login is not reused. Run /login -> Use an API key -> Cursor, set CURSOR_API_KEY before starting pi, or restart pi with --api-key.";
const GENERIC_CURSOR_SDK_ERROR_MESSAGE = "Cursor SDK request failed without further error details.";
const AUTH_CURSOR_SDK_ERROR_MESSAGE =
	"Cursor SDK request failed because the Cursor SDK API key may be invalid or unauthorized. Cursor Agent CLI/Desktop login is not reused. Run /login -> Use an API key -> Cursor, verify CURSOR_API_KEY, or pass --api-key, then retry.";
const CLOUD_AUTH_CURSOR_SDK_ERROR_MESSAGE =
	"Cursor Cloud Agents request failed because Cloud API authentication rejected the API key. Use a user API key from Cursor Dashboard -> API Keys or a service account API key from Team settings; Team Admin API keys are not supported as Cursor Cloud Agents credentials. Configure the key with /login -> Use an API key -> Cursor, CURSOR_API_KEY, or --api-key, then retry.";
// Keep "Network error" aligned with pi's agent-level retry classifier.
const NETWORK_CURSOR_SDK_ERROR_MESSAGE =
	"Network error: Cursor SDK request failed during network or service I/O. Check your connection.";
const INTERRUPTED_CURSOR_SDK_RUN_MESSAGE =
	"Cursor SDK run interrupted. Cursor may already have received the prompt or performed work. Check the run before resending.";

// Keep this phrase aligned with pi's agent-level retry classifier (`provider.?returned.?error`).
const RETRYABLE_CURSOR_RUN_FAILURE_PREFIX = "Provider returned error: Cursor SDK run failed";

export type CursorSdkRunFailureSource = Pick<
	RunResult,
	"id" | "requestId" | "status" | "durationMs" | "model" | "result" | "error"
>;

function isGenericErrorMessage(message: string): boolean {
	const normalized = message.trim().toLowerCase();
	return normalized === "" || normalized === "error" || normalized === "unknown error";
}

function isGenericCursorRunFailureMessage(message: string): boolean {
	return /^cursor sdk run failed\.?$/i.test(message.trim());
}

function isKnownGenericRunFailureText(message: string): boolean {
	const normalized = message.trim().toLowerCase();
	return normalized === "" || isGenericCursorRunFailureMessage(message) || isGenericErrorMessage(normalized);
}

function isLikelyAuthError(message: string): boolean {
	return /\b(unauthenticated|unauthorized|unauthorised|forbidden|invalid api key|invalid key|authentication|auth|401|403)\b/i.test(
		message,
	);
}

function getErrorStringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = record?.[key];
	return typeof value === "string" ? value : undefined;
}

function getErrorName(error: unknown, record: Record<string, unknown> | undefined): string | undefined {
	return error instanceof Error ? error.name : getErrorStringField(record, "name");
}

function scrubHttpsHelpUrl(helpUrl: string | undefined, apiKey: string | undefined): string | undefined {
	if (helpUrl === undefined || helpUrl.length === 0) {
		return undefined;
	}
	try {
		const url = new URL(helpUrl);
		if (url.protocol !== "https:") {
			return undefined;
		}
		url.username = "";
		url.password = "";
		url.pathname = url.pathname
			.split("/")
			.map((segment) => {
				const decoded = decodeURIComponent(segment);
				const scrubbed = scrubSensitiveText(decoded, apiKey);
				return scrubbed === decoded ? segment : encodeURIComponent(scrubbed);
			})
			.join("/");
		const scrubbedParams = new URLSearchParams();
		for (const [name, value] of url.searchParams) {
			const scrubbedName = scrubSensitiveText(name, apiKey);
			const scrubbedPair = scrubSensitiveText(`${name}=${value}`, apiKey);
			scrubbedParams.append(scrubbedName, scrubbedPair === `${name}=${value}` ? value : "[redacted]");
		}
		url.search = scrubbedParams.toString();
		if (url.hash.length > 0) {
			const decoded = decodeURIComponent(url.hash.slice(1));
			const scrubbed = scrubSensitiveText(decoded, apiKey);
			if (scrubbed !== decoded) {
				url.hash = encodeURIComponent(scrubbed);
			}
		}
		const scrubbedHref = scrubSensitiveText(url.href, apiKey).trim();
		return scrubbedHref.length > 0 ? scrubbedHref : undefined;
	} catch {
		return undefined;
	}
}

function formatIntegrationNotConnectedError(
	error: unknown,
	record: Record<string, unknown> | undefined,
	scrubbedMessage: string,
	apiKey: string | undefined,
): string | undefined {
	if (getErrorName(error, record) !== "IntegrationNotConnectedError") {
		return undefined;
	}
	const provider = scrubSensitiveText(getErrorStringField(record, "provider") ?? "", apiKey).trim();
	if (provider.length === 0) {
		return undefined;
	}
	const message = scrubbedMessage.length > 0 ? scrubbedMessage : "Cursor Cloud integration is not connected.";
	const punctuation = /[.!?]$/.test(message) ? "" : ".";
	const helpUrl = scrubHttpsHelpUrl(getErrorStringField(record, "helpUrl"), apiKey);
	return `${message}${punctuation} Connect the ${provider} integration${helpUrl !== undefined ? `: ${helpUrl}` : "."}`;
}

function getErrorStack(error: unknown, record: Record<string, unknown> | undefined): string {
	return error instanceof Error ? (error.stack ?? "") : (getErrorStringField(record, "stack") ?? "");
}

const CONNECT_ERROR_EVIDENCE_KEYS = ["name", "message", "rawMessage", "code", "syscall"] as const;

function getErrorEvidenceField(
	value: unknown,
	record: Record<string, unknown> | undefined,
	key: (typeof CONNECT_ERROR_EVIDENCE_KEYS)[number],
): string | undefined {
	if (value instanceof Error && (key === "name" || key === "message")) {
		return value[key].length > 0 ? value[key] : undefined;
	}
	const field = record?.[key];
	if (typeof field === "string") {
		return field;
	}
	if (typeof field === "number") {
		return String(field);
	}
	return undefined;
}

function collectConnectErrorEvidence(error: unknown, record: Record<string, unknown> | undefined): string {
	const evidence: string[] = [];
	let value = error;
	let currentRecord = record;
	for (let depth = 0; depth < 3 && currentRecord; depth += 1) {
		for (const key of CONNECT_ERROR_EVIDENCE_KEYS) {
			const field = getErrorEvidenceField(value, currentRecord, key)?.trim();
			if (field !== undefined && field.length > 0) {
				evidence.push(field);
			}
		}
		value = currentRecord["cause"];
		currentRecord = asRecord(value);
	}
	return evidence.join("\n");
}

function collectConnectErrorStacks(error: unknown, record: Record<string, unknown> | undefined): string {
	const stacks: string[] = [];
	let value = error;
	let currentRecord = record;
	for (let depth = 0; depth < 3 && currentRecord; depth += 1) {
		const stack = getErrorStack(value, currentRecord).trim();
		if (stack.length > 0) {
			stacks.push(stack);
		}
		value = currentRecord["cause"];
		currentRecord = asRecord(value);
	}
	return stacks.join("\n");
}

function isConnectError(error: unknown, record: Record<string, unknown> | undefined): boolean {
	const name = error instanceof Error ? error.name : getErrorStringField(record, "name");
	if (name === "ConnectError") {
		return true;
	}
	// @cursor/sdk convertConnectError re-wraps backend ConnectErrors (name -> NetworkError,
	// code -> "unavailable") and leaves the original ConnectError on `.cause` without outer details.
	return getErrorStringField(asRecord(record?.["cause"]), "name") === "ConnectError";
}

function isUnauthenticatedConnectCode(code: unknown): boolean {
	return code === 16 || (typeof code === "string" && /^(?:16|unauthenticated)$/i.test(code));
}

function isUnavailableConnectCode(code: unknown): boolean {
	return code === 14 || (typeof code === "string" && /^(?:14|unavailable)$/i.test(code));
}

function hasCursorStallCutCause(error: unknown): boolean {
	const seen = new Set<object>();
	for (let node = asRecord(error); node && !seen.has(node); node = asRecord(node["cause"])) {
		if (node["cursorStallCut"] === true) {
			return true;
		}
		seen.add(node);
	}
	return false;
}

const cursorSdkPackageSegments = String.raw`@cursor[\\/]sdk`;
const cursorSdkStackPath = new RegExp(String.raw`(?:^|[\\/])${cursorSdkPackageSegments}(?:[\\/]|$)`);
const cursorSdkInstalledDistPath = new RegExp(
	String.raw`(?:^|[\\/])node_modules[\\/]${cursorSdkPackageSegments}[\\/]dist[\\/]`,
);

export function hasCursorSdkStackFrame(stack: string, scope: "package" | "installed-dist" = "package"): boolean {
	return (scope === "installed-dist" ? cursorSdkInstalledDistPath : cursorSdkStackPath).test(stack);
}

function isCursorSdkStallCut(error: unknown): boolean {
	return hasCursorStallCutCause(error) && hasCursorSdkStackFrame(collectConnectErrorStacks(error, asRecord(error)));
}

/**
 * The SDK throws internal RetriableError (name/kind "RetriableError") with message
 * "Connection stalled" or "Connection stalled repeatedly" after fetchWithRetry exhausts stalls.
 * The ConnectError is only the cause; the top-level error is not a ConnectError.
 */
export function isCursorSdkConnectionStalledError(error: unknown): boolean {
	const record = asRecord(error);
	if (!record) {
		return false;
	}
	const name = getErrorName(error, record) ?? getErrorStringField(record, "kind");
	if (name !== "RetriableError") {
		return false;
	}
	const message = (error instanceof Error ? error.message : (getErrorStringField(record, "message") ?? "")).trim();
	if (!/^Connection stalled(?: repeatedly)?$/i.test(message)) {
		return false;
	}
	const stack = getErrorStack(error, record);
	return hasCursorSdkStackFrame(stack);
}

function getCursorConnectSource(error: unknown, record: Record<string, unknown> | undefined): CursorConnectErrorSource {
	const stack = collectConnectErrorStacks(error, record);
	// Node/Bun use the SDK's vendored transport; Deno uses connect-web.
	if (hasCursorSdkStackFrame(stack)) {
		return "cursor-sdk-stack";
	}
	let current = record;
	for (let depth = 0; depth < 3 && current; depth += 1) {
		const details = Array.isArray(current["details"]) ? current["details"] : [];
		const hasCursorBackendDetails = details.some((detail) => {
			const type = getErrorStringField(asRecord(detail), "type");
			return typeof type === "string" && type.startsWith("aiserver.");
		});
		if (hasCursorBackendDetails) {
			return "cursor-backend-details";
		}
		current = asRecord(current["cause"]);
	}
	return "generic-connect";
}

export type CursorConnectErrorSource = "cursor-sdk-stack" | "cursor-backend-details" | "generic-connect";

export type CursorConnectErrorClassification =
	| { kind: "abort"; source: "cursor-sdk-stack" }
	| { kind: "unauthenticated"; source: CursorConnectErrorSource }
	| { kind: "network"; source: CursorConnectErrorSource };

function isWrappedAbortConnectError(
	code: unknown,
	cause: Record<string, unknown> | undefined,
	causeName: string | undefined,
): boolean {
	return (
		(code === 2 || code === "unknown") &&
		causeName === "ConnectError" &&
		(cause?.["code"] === 1 || cause?.["code"] === "canceled") &&
		asRecord(cause["cause"])?.["name"] === "AbortError"
	);
}

function isAbortConnectError(
	code: unknown,
	cause: Record<string, unknown> | undefined,
	causeName: string | undefined,
	stack: string,
	rawMessage: string,
): boolean {
	const directAbort = (code === 1 || code === "canceled") && (causeName === "AbortError" || /AbortError/.test(stack));
	// The vendored SDK transport can wrap a canceled ConnectError as Unknown.
	// Require the observed canceled -> AbortError cause chain, not generic text.
	const wrappedAbort = isWrappedAbortConnectError(code, cause, causeName);
	return (
		(directAbort || wrappedAbort) &&
		rawMessage.length > 0 &&
		/(?:operation was aborted|canceled)/i.test(rawMessage) &&
		hasCursorSdkStackFrame(stack)
	);
}

export function classifyCursorConnectError(error: unknown): CursorConnectErrorClassification | undefined {
	const record = asRecord(error);
	if (!isConnectError(error, record)) {
		return undefined;
	}
	if (isCursorSdkStallCut(error)) {
		return { kind: "network", source: "cursor-sdk-stack" };
	}
	const message = error instanceof Error ? error.message : (getErrorStringField(record, "message") ?? "");
	const rawMessage = getErrorStringField(record, "rawMessage") ?? message;
	const code = record?.["code"];
	const cause = asRecord(record?.["cause"]);
	const causeName = getErrorStringField(cause, "name");
	const stack = getErrorStack(error, record);
	if (isAbortConnectError(code, cause, causeName, stack, rawMessage)) {
		return { kind: "abort", source: "cursor-sdk-stack" };
	}
	const evidence = collectConnectErrorEvidence(error, record);
	if (isUnauthenticatedConnectCode(code) || isLikelyAuthError(evidence)) {
		return { kind: "unauthenticated", source: getCursorConnectSource(error, record) };
	}
	if (isUnavailableConnectCode(code) || isLikelyNetworkTimeout(evidence)) {
		return { kind: "network", source: getCursorConnectSource(error, record) };
	}
	return undefined;
}

function isLikelyNetworkTimeout(message: string): boolean {
	return (
		/\b(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|EAI_AGAIN|NGHTTP2_ENHANCE_YOUR_CALM|ERR_HTTP2_STREAM_ERROR|ERR_HTTP2_SESSION_ERROR)\b/i.test(
			message,
		) ||
		/\bConnectError\b.*\b(unavailable|deadline|timeout|timed out)\b/i.test(message) ||
		/\b(?:stream|session) closed with error code\b/i.test(message) ||
		/\bread ETIMEDOUT\b/i.test(message)
	);
}

function shortRunId(runId: string): string {
	const trimmed = runId.trim();
	if (trimmed.length <= 12) {
		return trimmed;
	}
	return `${trimmed.slice(0, 8)}…`;
}

function runErrorCode(error: RunError | undefined): string | undefined {
	const code = error?.code?.trim();
	return code !== undefined && code.length > 0 ? code : undefined;
}

function nonGenericRunErrorMessage(error: RunError | undefined): string | undefined {
	const message = typeof error?.message === "string" ? error.message.trim() : undefined;
	return message !== undefined && message.length > 0 && !isKnownGenericRunFailureText(message) ? message : undefined;
}

function withRunErrorCode(message: string, code: string | undefined): string {
	return code !== undefined && code.length > 0 ? `${message} (code: ${code})` : message;
}

function resolveRunFailureMessage(
	result: CursorSdkRunFailureSource,
	runResult: string | undefined,
	runError: RunError | undefined,
	errorCode: string | undefined,
): string | undefined {
	const fromWaitError = nonGenericRunErrorMessage(result.error);
	if (fromWaitError !== undefined) {
		return withRunErrorCode(fromWaitError, errorCode);
	}
	const fromWait = result.result?.trim();
	if (fromWait !== undefined && fromWait.length > 0 && !isKnownGenericRunFailureText(fromWait)) {
		return withRunErrorCode(fromWait, errorCode);
	}
	const fromRunError = nonGenericRunErrorMessage(runError);
	if (fromRunError !== undefined) {
		return withRunErrorCode(fromRunError, errorCode);
	}
	const fromRun = runResult?.trim();
	if (fromRun !== undefined && fromRun.length > 0 && !isKnownGenericRunFailureText(fromRun)) {
		return withRunErrorCode(fromRun, errorCode);
	}
	return undefined;
}

export function formatCursorSdkRunFailureDetail(
	result: CursorSdkRunFailureSource,
	runResult?: string,
	runError?: RunError,
): string {
	const errorCode = runErrorCode(result.error) ?? runErrorCode(runError);
	const message = resolveRunFailureMessage(result, runResult, runError, errorCode);
	if (message !== undefined) {
		return message;
	}
	const parts = ["Cursor SDK run failed"];
	if (errorCode !== undefined) {
		parts.push(`code ${errorCode}`);
	}
	if (result.model?.id !== undefined && result.model.id.length > 0) {
		parts.push(`model ${result.model.id}`);
	}
	parts.push(`run ${shortRunId(result.id)}`);
	if (result.requestId !== undefined && result.requestId.length > 0) {
		parts.push(`request ${shortRunId(result.requestId)}`);
	}
	if (typeof result.durationMs === "number") {
		parts.push(`${result.durationMs}ms`);
	}
	return parts.join(" · ");
}

export type CursorSdkAbortCause = "user_interrupt" | "sdk_cancelled" | "live_run_disposed" | "unknown";

export function formatCursorSdkAbortMessage(cause: CursorSdkAbortCause): string {
	switch (cause) {
		case "user_interrupt":
			return "Cancelled: prompt interrupted.";
		case "sdk_cancelled":
			return "Cancelled: Cursor SDK run was cancelled.";
		case "live_run_disposed":
			return "Cancelled: Cursor SDK live run ended before completion.";
		case "unknown":
			return "Cancelled: Cursor SDK run aborted.";
	}
}

export function resolveCursorSdkAbortCause(options: {
	signalAborted?: boolean | undefined;
	sdkStatusCancelled?: boolean;
	liveRunDisposed?: boolean;
}): CursorSdkAbortCause {
	if (options.signalAborted === true) {
		return "user_interrupt";
	}
	if (options.sdkStatusCancelled === true) {
		return "sdk_cancelled";
	}
	if (options.liveRunDisposed === true) {
		return "live_run_disposed";
	}
	return "unknown";
}

function formatErrorDetail(error: unknown, apiKey: string | undefined, depth = 0): string {
	if (depth >= 3) {
		return "";
	}
	const record = asRecord(error);
	const message = typeof error === "string" ? error : (getErrorStringField(record, "message") ?? "");
	const name = getErrorStringField(record, "name");
	const code = getErrorEvidenceField(error, record, "code");
	const scrub = (text: string, limit: number) => scrubSensitiveText(text, apiKey).trim().slice(0, limit);
	const scrubbed = [
		name !== undefined && name.length > 0 && name !== "Error" ? `${scrub(name, 120)}:` : "",
		code !== undefined && code.length > 0 ? `(code: ${scrub(code, 120)})` : "",
		scrub(message, 1600),
	]
		.filter(Boolean)
		.join(" ");
	const cause = record?.["cause"] === undefined ? "" : formatErrorDetail(record["cause"], apiKey, depth + 1);
	return cause.length > 0 ? `${scrubbed}\nCaused by: ${cause}` : scrubbed;
}

export function sanitizeCursorProviderError(
	error: unknown,
	apiKey?: string,
	runtimeTarget?: CursorRuntime,
	dispatch: "not-sent" | "possibly-sent" = "not-sent",
): string {
	const message = formatCursorProviderError(error, apiKey, runtimeTarget);
	// Pi's classifier reads only these two fields. Do not pass through arbitrary
	// SDK details that can independently trigger Pi's retry policy.
	if (dispatch === "possibly-sent") {
		const failure: AssistantMessage = {
			role: "assistant",
			content: [],
			api: "cursor-sdk",
			provider: "cursor",
			model: "",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "error",
			errorMessage: message,
			timestamp: 0,
		};
		if (!isContextOverflow(failure) && isRetryableAssistantError(failure)) {
			return INTERRUPTED_CURSOR_SDK_RUN_MESSAGE;
		}
	}
	return message;
}

function isNetworkCursorProviderError(
	error: unknown,
	connectClassification: CursorConnectErrorClassification | undefined,
	scrubbed: string,
	message: string,
): boolean {
	return (
		connectClassification?.kind === "network" ||
		isCursorSdkStallCut(error) ||
		isCursorSdkConnectionStalledError(error) ||
		isLikelyNetworkTimeout(scrubbed) ||
		/^(?:\[connection_stalled\] )?Connection stalled(?: repeatedly)?(?: \(code: [^)]+\))?$/i.test(message.trim())
	);
}

function isExplicitAuthMessageError(
	error: unknown,
	record: Record<string, unknown> | undefined,
	scrubbed: string,
	runtimeTarget: CursorRuntime | undefined,
): boolean {
	return (
		(runtimeTarget === "cloud" && getErrorName(error, record) === "AuthenticationError") ||
		/\b(?:invalid|revoked|expired|missing) (?:user )?api key\b|\bapi key (?:is )?(?:invalid|revoked|expired|missing)\b/i.test(
			scrubbed,
		)
	);
}

function isLoaderFailureMessage(scrubbed: string): boolean {
	return /\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ResolveMessage)\b|Cannot find (?:module|package)|does not provide an export named/i.test(
		scrubbed,
	);
}

function formatGenericOrFallbackError(scrubbed: string): string {
	if (isGenericCursorRunFailureMessage(scrubbed)) {
		return RETRYABLE_CURSOR_RUN_FAILURE_PREFIX;
	}
	if (isGenericErrorMessage(scrubbed)) {
		return GENERIC_CURSOR_SDK_ERROR_MESSAGE;
	}
	return scrubbed.length > 0 ? scrubbed : GENERIC_CURSOR_SDK_ERROR_MESSAGE;
}

function formatCursorProviderError(
	error: unknown,
	apiKey: string | undefined,
	runtimeTarget: CursorRuntime | undefined,
): string {
	const record = asRecord(error);
	const message = typeof error === "string" ? error : (getErrorStringField(record, "message") ?? "");
	if (message === MISSING_CURSOR_API_KEY_MESSAGE) {
		return MISSING_CURSOR_API_KEY_MESSAGE;
	}
	const scrubbed = formatErrorDetail(error, apiKey);
	// A loader failure is not an auth rejection, even inside an authentication wrapper.
	if (isLoaderFailureMessage(scrubbed)) {
		return scrubbed;
	}
	const integrationMessage =
		runtimeTarget === "cloud"
			? formatIntegrationNotConnectedError(error, record, scrubSensitiveText(message, apiKey).trim(), apiKey)
			: undefined;
	if (integrationMessage !== undefined) {
		return integrationMessage;
	}
	const connectClassification = classifyCursorConnectError(error);
	if (isExplicitAuthMessageError(error, record, scrubbed, runtimeTarget)) {
		return runtimeTarget === "cloud" ? CLOUD_AUTH_CURSOR_SDK_ERROR_MESSAGE : AUTH_CURSOR_SDK_ERROR_MESSAGE;
	}
	if (connectClassification?.kind === "unauthenticated" || isLikelyAuthError(scrubbed)) {
		return `Cursor SDK authentication failed. ${scrubbed}`;
	}
	if (isNetworkCursorProviderError(error, connectClassification, scrubbed, message)) {
		return NETWORK_CURSOR_SDK_ERROR_MESSAGE;
	}
	return formatGenericOrFallbackError(scrubbed);
}

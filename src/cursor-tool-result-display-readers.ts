import { asRecord, getArray, getNumber, getRecord, getString, stringifyUnknown } from "./cursor-record-utils.js";
import { summarizeCursorCompactConversationToolCall } from "./cursor-compact-tool-summary.js";
import { scrubSensitiveText } from "./cursor-sensitive-text.js";
import { firstNonEmptyLine, formatDisplayPath, truncateArg } from "./cursor-transcript-utils.js";

export interface CursorToolResultLike {
	status: string | undefined;
	value: unknown;
}

export interface CursorToolResultReaderOptions {
	cwd?: string;
}

export interface CursorTodoItem {
	content: string;
	status?: string;
}

export function getReadLintPaths(
	args: Record<string, unknown>,
	result: CursorToolResultLike,
	options: CursorToolResultReaderOptions,
): string[] {
	let explicitPaths: string[] = [];
	if (Array.isArray(args["paths"])) {
		explicitPaths = args["paths"].filter((entry): entry is string => typeof entry === "string");
	} else if (typeof args["path"] === "string") {
		explicitPaths = [args["path"]];
	}
	const resultPaths = (getArray(asRecord(result.value), "fileDiagnostics") ?? [])
		.map((file) => getString(asRecord(file), "path"))
		.filter((entry): entry is string => Boolean(entry));
	return [...new Set([...explicitPaths, ...resultPaths].map((entry) => formatDisplayPath(entry, options.cwd)))];
}

export function getReadLintDiagnostics(result: CursorToolResultLike, options: CursorToolResultReaderOptions): string[] {
	const value = asRecord(result.value);
	const files = getArray(value, "fileDiagnostics") ?? [];
	const lines: string[] = [];
	for (const file of files) {
		const fileRecord = asRecord(file);
		const pathValue = getString(fileRecord, "path");
		const path =
			pathValue !== undefined && pathValue.length > 0 ? formatDisplayPath(pathValue, options.cwd) : "unknown";
		const diagnostics = getArray(fileRecord, "diagnostics") ?? [];
		for (const diagnostic of diagnostics) {
			const diagnosticRecord = asRecord(diagnostic);
			const severity = getString(diagnosticRecord, "severity") ?? "diagnostic";
			const message = getString(diagnosticRecord, "message") ?? "";
			const source = getString(diagnosticRecord, "source");
			lines.push(`${path}: ${severity}${source !== undefined && source.length > 0 ? ` ${source}` : ""}: ${message}`);
		}
	}
	return lines;
}

export function getTodoItems(args: Record<string, unknown>, result: CursorToolResultLike): CursorTodoItem[] {
	const value = asRecord(result.value);
	const rawTodos = getArray(value, "todos") ?? getArray(args, "todos") ?? [];
	const todos: CursorTodoItem[] = [];
	for (const todo of rawTodos) {
		const record = asRecord(todo);
		const content = getString(record, "content");
		if (content === undefined || content.length === 0) {
			continue;
		}
		const status = getString(record, "status");
		todos.push(status !== undefined && status.length > 0 ? { content, status } : { content });
	}
	return todos;
}

export function getTodoTotalCount(
	args: Record<string, unknown>,
	result: CursorToolResultLike,
	todos: CursorTodoItem[],
): number {
	return getNumber(asRecord(result.value), "totalCount") ?? getNumber(args, "totalCount") ?? todos.length;
}

function getNestedRecord(
	record: Record<string, unknown> | undefined,
	...keys: string[]
): Record<string, unknown> | undefined {
	let current = record;
	for (const key of keys) {
		current = getRecord(current, key);
		if (!current) {
			return undefined;
		}
	}
	return current;
}

function readConversationStepAssistantText(step: unknown): string | undefined {
	const record = asRecord(step);
	const legacyText = getString(getRecord(record, "assistantMessage"), "text");
	if (legacyText !== undefined && legacyText.length > 0) {
		return legacyText;
	}
	if (getString(record, "type") !== "assistantMessage") {
		return undefined;
	}
	return getString(getRecord(record, "message"), "text");
}

export function collectTaskText(result: CursorToolResultLike, options: CursorToolResultReaderOptions = {}): string {
	const value = asRecord(result.value);
	const success = getNestedRecord(value, "result", "success");
	const command = getString(success, "command");
	const stdout = getString(success, "stdout");
	const interleavedOutput = getString(success, "interleavedOutput");
	const conversationParts = (getArray(value, "conversationSteps") ?? [])
		.map((step) => summarizeCursorCompactConversationToolCall(step, options) ?? readConversationStepAssistantText(step))
		.filter((entry): entry is string => Boolean(entry));
	const resolvedStdout = stdout !== undefined && stdout.length > 0 ? stdout : interleavedOutput;
	const parts = [
		command !== undefined && command.length > 0 ? `$ ${command}` : undefined,
		resolvedStdout,
		...conversationParts,
	].filter((part): part is string => Boolean(part));
	return parts.join("\n");
}

export function getGenerateImagePath(args: Record<string, unknown>, result: CursorToolResultLike): string | undefined {
	const value = asRecord(result.value);
	return getString(value, "filePath") ?? getString(args, "filePath") ?? getString(args, "path");
}

export function getGenerateImageDisplayPath(
	args: Record<string, unknown>,
	result: CursorToolResultLike,
	options: CursorToolResultReaderOptions,
): string | undefined {
	const path = getGenerateImagePath(args, result);
	return path !== undefined && path.length > 0 ? formatDisplayPath(path, options.cwd) : undefined;
}

export function inferImageMimeType(path: string | undefined): string | undefined {
	const lower = path?.toLowerCase();
	if (lower === undefined || lower.length === 0) {
		return undefined;
	}
	if (lower.endsWith(".png")) {
		return "image/png";
	}
	if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
		return "image/jpeg";
	}
	if (lower.endsWith(".gif")) {
		return "image/gif";
	}
	if (lower.endsWith(".webp")) {
		return "image/webp";
	}
	return undefined;
}

function getMcpContentText(entry: unknown): string | undefined {
	const record = asRecord(entry);
	const directText = getString(record, "text");
	if (directText !== undefined && directText.length > 0) {
		return directText;
	}
	const nestedText = getRecord(record, "text");
	return getString(nestedText, "text");
}

function describeNonTextMcpContent(entry: unknown): string {
	const record = asRecord(entry);
	const type = getString(record, "type") ?? "content";
	if (type === "image") {
		const mimeType = getString(record, "mimeType") ?? getString(record, "mime") ?? getString(record, "mediaType");
		return `[image${mimeType !== undefined && mimeType.length > 0 ? ` ${mimeType}` : ""} omitted]`;
	}
	if (type === "audio") {
		return "[audio omitted]";
	}
	if (type === "resource") {
		return "[resource omitted]";
	}
	return `[${type} omitted]`;
}

export interface McpDisplayResult {
	isToolError: boolean;
	text: string;
	nonTextSummary: string;
	body: string;
	preview?: string;
}

function collectMcpDisplayParts(content: readonly unknown[]): {
	textParts: string[];
	nonTextParts: string[];
	preview: string | undefined;
} {
	const textParts: string[] = [];
	const nonTextParts: string[] = [];
	let preview: string | undefined;
	for (const entry of content) {
		const text = getMcpContentText(entry);
		if (text !== undefined && text.length > 0) {
			textParts.push(text);
			const line = firstNonEmptyLine(text);
			if (preview === undefined && line !== undefined && line.length > 0) {
				preview = truncateArg(scrubSensitiveText(line), 120);
			}
			continue;
		}
		nonTextParts.push(describeNonTextMcpContent(entry));
	}
	return { textParts, nonTextParts, preview: preview ?? nonTextParts[0] };
}

export function readMcpDisplayResult(result: CursorToolResultLike): McpDisplayResult {
	if (result.status === "error") {
		return { isToolError: false, text: "", nonTextSummary: "", body: "" };
	}

	const value = asRecord(result.value);
	const isToolError = value?.["isError"] === true;
	const { textParts, nonTextParts, preview } = collectMcpDisplayParts(getArray(value, "content") ?? []);
	const text = textParts.join("\n");
	const nonTextSummary = nonTextParts.join("\n");
	let body = text;
	if (body.length === 0) {
		body = nonTextSummary.length > 0 ? nonTextSummary : scrubSensitiveText(stringifyUnknown(result.value), undefined);
	}
	return {
		isToolError,
		text,
		nonTextSummary,
		body: `${isToolError ? "[tool error]\n" : ""}${body}`.trim(),
		...(preview !== undefined && preview.length > 0 ? { preview } : {}),
	};
}

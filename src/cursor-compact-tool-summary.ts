import { isAbsolute, relative, sep } from "node:path";
import { asRecord, firstNonEmptyString, getRecord, getString } from "./cursor-record-utils.js";
import { formatDisplayPath } from "./cursor-transcript-utils.js";

export interface CursorCompactToolSummaryOptions {
	cwd?: string;
}

const WINDOWS_VOLUME_PATH = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+)/;

export function formatCursorCompactToolPath(
	path: string | undefined,
	options: CursorCompactToolSummaryOptions,
): string | undefined {
	const trimmed = path?.trim();
	if (trimmed === undefined || trimmed === "") {
		return undefined;
	}
	// Treat backslashes as separators only when checking rejected path forms.
	const normalized = trimmed.replace(/\\/g, "/");
	if (normalized.startsWith("~")) {
		return undefined;
	}
	if (normalized.split("/").includes("..")) {
		return undefined;
	}
	const absolute = isAbsolute(trimmed);
	if (process.platform === "win32" && absolute) {
		if (
			!WINDOWS_VOLUME_PATH.test(normalized) ||
			options.cwd === undefined ||
			!WINDOWS_VOLUME_PATH.test(options.cwd.replaceAll("\\", "/"))
		) {
			return undefined;
		}
	} else if (trimmed.startsWith("\\\\") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(normalized)) {
		return undefined;
	}
	return absolute ? relativeToolPath(trimmed, options.cwd) : formatDisplayPath(trimmed, options.cwd);
}

function relativeToolPath(trimmed: string, cwd: string | undefined): string | undefined {
	if (cwd === undefined || cwd === "") {
		return undefined;
	}
	const relativePath = relative(cwd, trimmed);
	if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) {
		return undefined;
	}
	return relativePath.replaceAll(sep, "/");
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

function summarizeShellTool(
	args: Record<string, unknown> | undefined,
	resultValue: Record<string, unknown> | undefined,
): string {
	const command = getString(args, "command");
	const stdout = getString(resultValue, "stdout");
	const stderr = getString(resultValue, "stderr");
	return [command !== undefined && command !== "" ? `$ ${command}` : "shell", stdout, stderr]
		.filter((part): part is string => Boolean(part))
		.join("\n");
}

export function summarizeCursorCompactToolCall(
	toolName: string | undefined,
	args: Record<string, unknown> | undefined,
	result: Record<string, unknown> | undefined,
	options: CursorCompactToolSummaryOptions,
): string | undefined {
	if (toolName === undefined || toolName === "") {
		return undefined;
	}
	const compactName = firstNonEmptyString(toolName.replace(/\s+/g, " ")) ?? "unknown";
	if (compactName === "shell") {
		return summarizeShellTool(args, getNestedRecord(result, "value"));
	}

	const path = formatCursorCompactToolPath(getString(args, "path"), options);
	if (path !== undefined && path !== "") {
		return `${compactName} ${path}`;
	}
	const query = getString(args, "query") ?? getString(args, "pattern");
	if (query !== undefined && query !== "") {
		return `${compactName} ${query}`;
	}
	return compactName;
}

export function summarizeCursorCompactConversationToolCall(
	step: unknown,
	options: CursorCompactToolSummaryOptions,
): string | undefined {
	const record = asRecord(step);
	if (getString(record, "type") !== "toolCall") {
		return undefined;
	}
	const message = getRecord(record, "message");
	return summarizeCursorCompactToolCall(
		getString(message, "type"),
		getRecord(message, "args"),
		getRecord(message, "result"),
		options,
	);
}

export function isErrnoException(error: unknown, code: string): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error && error.code === code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return isRecord(value) ? value : undefined;
}

export function getField(value: unknown, field: string): unknown {
	return asRecord(value)?.[field];
}

export function hasUsableText(value: string | undefined): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

export function getString(record: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = record?.[key];
	return typeof value === "string" ? value : undefined;
}

export function getNumber(record: Record<string, unknown> | undefined, key: string): number | undefined {
	const value = record?.[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function getBoolean(record: Record<string, unknown> | undefined, key: string): boolean | undefined {
	const value = record?.[key];
	return typeof value === "boolean" ? value : undefined;
}

export function getRecord(
	record: Record<string, unknown> | undefined,
	key: string,
): Record<string, unknown> | undefined {
	return asRecord(record?.[key]);
}

export function getArray(record: Record<string, unknown> | undefined, key: string): unknown[] | undefined {
	const value = record?.[key];
	return Array.isArray(value) ? value : undefined;
}

export function firstNonEmptyString(...values: Array<string | undefined>): string | undefined {
	for (const value of values) {
		const trimmed = value?.trim();
		if (trimmed !== undefined && trimmed.length > 0) {
			return trimmed;
		}
	}
	return undefined;
}

function formatPrimitiveValue(value: unknown): string | undefined {
	if (typeof value === "string") {
		return value;
	}
	if (
		typeof value === "number" ||
		typeof value === "boolean" ||
		typeof value === "bigint" ||
		typeof value === "symbol" ||
		value === null ||
		value === undefined
	) {
		return String(value);
	}
	return undefined;
}

function tryCallStringMethod(value: object, key: string | symbol, args: readonly unknown[]): string | undefined {
	try {
		const fn: unknown = Reflect.get(value, key);
		if (typeof fn !== "function" || (key === "toString" && fn === Object.prototype.toString)) {
			return undefined;
		}
		return formatPrimitiveValue(Reflect.apply(fn, value, [...args]));
	} catch {
		return undefined;
	}
}

function formatErrorFallback(value: Error): string {
	const custom =
		tryCallStringMethod(value, Symbol.toPrimitive, ["string"]) ?? tryCallStringMethod(value, "toString", []);
	if (custom !== undefined) {
		return custom;
	}
	return value.message.length > 0 ? `${value.name}: ${value.message}` : value.name;
}

function formatCustomObjectToString(value: object): string | undefined {
	return (
		tryCallStringMethod(value, Symbol.toPrimitive, ["string"]) ??
		tryCallStringMethod(value, "toString", []) ??
		tryCallStringMethod(value, "valueOf", [])
	);
}

function formatFallbackValue(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}
	if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
		return `${value}`;
	}
	if (typeof value === "symbol") {
		return value.toString();
	}
	if (value === null || value === undefined) {
		return value === null ? "null" : "undefined";
	}
	if (typeof value === "function") {
		return tryCallStringMethod(value, Symbol.toPrimitive, ["string"]) ?? value.toString();
	}
	if (value instanceof Error) {
		return formatErrorFallback(value);
	}
	if (typeof value === "object") {
		const custom = formatCustomObjectToString(value);
		if (custom !== undefined) {
			return custom;
		}
	}
	return Object.prototype.toString.call(value);
}

export function stringifyUnknown(value: unknown, options: { pretty?: boolean } = {}): string {
	if (value === undefined) {
		return "";
	}
	if (typeof value === "string") {
		return value;
	}
	try {
		const serialized: unknown = JSON.stringify(value, null, options.pretty === true ? 2 : undefined);
		return typeof serialized === "string" ? serialized : formatFallbackValue(value);
	} catch {
		return formatFallbackValue(value);
	}
}

export function getFirstStringByKeys(
	record: Record<string, unknown> | undefined,
	keys: readonly string[],
	options?: { nonEmpty?: boolean },
): string | undefined {
	if (!record) {
		return undefined;
	}
	for (const key of keys) {
		const value = record[key];
		if (typeof value !== "string") {
			continue;
		}
		if (options?.nonEmpty === true && value.length === 0) {
			continue;
		}
		return value;
	}
	return undefined;
}

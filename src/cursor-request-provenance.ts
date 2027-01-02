import { createHash } from "node:crypto";
import { convertToLlm, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { normalizeContext, type Api, type Context, type Model } from "@earendil-works/pi-ai";
import { serializeMessageForFingerprint, type CursorHistoryContext } from "./context.js";
import { getCursorConversationMessages } from "./cursor-pi-context.js";

interface ToolBoundary {
	readonly toolCallId: string;
	readonly index: number;
}

interface BackgroundInput extends ToolBoundary {
	/** Conversation length before request-only overlays. */
	readonly persistedLength: number;
}

export interface CursorRequestProvenance {
	readonly purpose: "normal" | "compaction" | "tree";
	/**
	 * Set for a call served without a native session receipt (Pi compaction, or another
	 * extension's side call). It carries no tool surface and no pooled agent, so the turn
	 * must not be prepared as a conversation turn.
	 */
	readonly receiptless?: true;
	readonly occupancyFloor?: number;
	/** Canonical native source roles in converted conversation order, only for an equivalent request. */
	readonly nativeSourceRoles?: readonly string[];
	readonly background?: BackgroundInput;
	readonly canonicalCustomHashes?: Readonly<Record<number, string>>;
}

interface Measurement {
	readonly api: string;
	readonly provider: string;
	readonly model: string;
	readonly tokens: number;
}

/** Receipt data contains hashes and source-role/accounting scalars only, never conversation text. */
export interface CursorRequestProjectionSnapshot {
	readonly digest: string;
	readonly measurements: readonly Measurement[];
	readonly nativeSourceRoles: readonly string[];
	readonly toolBoundary?: ToolBoundary | undefined;
	readonly customAfterTools: Readonly<Record<string, readonly string[]>>;
}

function projectionDigest(messages: readonly unknown[]): string {
	const hash = createHash("sha256");
	for (const message of messages) {
		// Stable value equivalence survives Pi's cloning and property insertion order.
		hash.update(
			JSON.stringify(message, (_key, value: unknown) => {
				if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
					return value;
				}
				return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
			}),
		);
		hash.update("\n");
	}
	return hash.digest("hex");
}

function collectCustomAfterTools(
	messages: Context["messages"],
	nativeSourceRoles: readonly string[],
): Readonly<Record<string, readonly string[]>> {
	const customAfterTools: Record<string, readonly string[]> = {};
	for (const [msgIndex, message] of messages.entries()) {
		if (message.role !== "toolResult" || nativeSourceRoles[msgIndex + 1] !== "custom") {
			continue;
		}
		const hashes: string[] = [];
		for (let i = msgIndex + 1; nativeSourceRoles[i] === "custom"; i++) {
			const custom = messages[i];
			if (!custom) {
				break;
			}
			hashes.push(serializeMessageForFingerprint(custom, i));
		}
		Object.defineProperty(customAfterTools, message.toolCallId, {
			value: Object.freeze(hashes),
			enumerable: true,
			writable: false,
			configurable: true,
		});
	}
	return Object.freeze(customAfterTools);
}

function collectBranchMeasurements(
	branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>,
	projection: ReturnType<ExtensionContext["sessionManager"]["buildSessionProjection"]>,
): Measurement[] {
	const order = new Map(branch.map((entry, entryIndex) => [entry.id, entryIndex]));
	const boundary = branch.findLastIndex((entry) => entry.type === "compaction" || entry.type === "context_edit");
	const measurements: Measurement[] = [];
	// Raw branch chronology, not projected order or clocks, determines freshness.
	for (const entry of [...projection.entries].sort(
		(a, b) => (order.get(a.sourceEntry.id) ?? -1) - (order.get(b.sourceEntry.id) ?? -1),
	)) {
		if ((order.get(entry.sourceEntry.id) ?? -1) <= boundary) {
			continue;
		}
		for (const message of entry.messages) {
			if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") {
				continue;
			}
			const tokens = message.usage.totalTokens;
			if (!Number.isFinite(tokens) || tokens <= 0) {
				continue;
			}
			measurements.push(Object.freeze({ api: message.api, provider: message.provider, model: message.model, tokens }));
		}
	}
	return measurements;
}

export function captureCursorRequestProjection(
	manager: ExtensionContext["sessionManager"],
): CursorRequestProjectionSnapshot {
	const branch = manager.getBranch();
	const projection = manager.buildSessionProjection();
	const measurements = collectBranchMeasurements(branch, projection);
	const converted = normalizeContext({ messages: convertToLlm(projection.messages) }).messages;
	const messages = getCursorConversationMessages({ messages: converted });
	const nativeSourceRoles = projection.messages.flatMap((message) =>
		message.role === "system" ? [] : convertToLlm([message]).map(() => message.role),
	);
	const index = messages.findLastIndex((message) => message.role !== "user");
	const boundaryMessage = messages[index];
	const customAfterTools = collectCustomAfterTools(messages, nativeSourceRoles);
	return Object.freeze({
		digest: projectionDigest(converted),
		measurements: Object.freeze(measurements),
		nativeSourceRoles: Object.freeze(nativeSourceRoles),
		customAfterTools,
		toolBoundary:
			boundaryMessage?.role === "toolResult"
				? Object.freeze({ index, toolCallId: boundaryMessage.toolCallId })
				: undefined,
	});
}

/** Use persisted content for the history anchor, never a hook's temporary wrapper or suffix. */
export function cursorHistoryContext(
	context: Context,
	request: CursorRequestProvenance,
): CursorHistoryContext & Context {
	if (!request.background && !request.canonicalCustomHashes) {
		return context;
	}
	let index = 0;
	const length = request.background?.persistedLength;
	return {
		...context,
		messages:
			length === undefined
				? context.messages
				: context.messages.filter((message) => message.role === "system" || index++ < length),
		canonicalCustomHashes: request.canonicalCustomHashes,
	};
}

function collectCanonicalCustomHashes(
	snapshot: CursorRequestProjectionSnapshot,
	messages: ReturnType<typeof getCursorConversationMessages>,
): Record<number, string> {
	const hashes: Record<number, string> = {};
	for (const [index, message] of messages.entries()) {
		if (message.role !== "toolResult" || !Object.hasOwn(snapshot.customAfterTools, message.toolCallId)) {
			continue;
		}
		const custom = snapshot.customAfterTools[message.toolCallId];
		if (!custom) {
			continue;
		}
		for (const [offset, hash] of custom.entries()) {
			const position = index + 1 + offset;
			if (messages[position]?.role !== "user") {
				break;
			}
			hashes[position] = hash;
		}
	}
	return hashes;
}

function resolveBackgroundInput(snapshot: CursorRequestProjectionSnapshot, context: Context) {
	const messages = getCursorConversationMessages(context);
	const hashes = collectCanonicalCustomHashes(snapshot, messages);
	const origin = Object.keys(hashes).length > 0 ? { canonicalCustomHashes: Object.freeze(hashes) } : {};
	const boundary = snapshot.toolBoundary;
	if (!boundary) {
		return origin;
	}
	const index = messages.findLastIndex((message) => message.role !== "user");
	const result = messages[index];
	const roles = snapshot.nativeSourceRoles.slice(boundary.index + 1);
	const persistedLength = index + 1 + roles.length;
	// A real user anywhere in the persisted suffix supersedes this run, even
	// when a hook also changes the text or adds another request-local message.
	if (
		result?.role !== "toolResult" ||
		result.toolCallId !== boundary.toolCallId ||
		messages.length <= index + 1 ||
		messages.length < persistedLength ||
		!roles.every((role) => role === "custom")
	) {
		return origin;
	}
	return { ...origin, background: Object.freeze({ index, toolCallId: result.toolCallId, persistedLength }) };
}

export function resolveCursorRequestProvenance(
	snapshot: CursorRequestProjectionSnapshot,
	model: Model<Api>,
	context: Context,
	purpose: CursorRequestProvenance["purpose"],
): CursorRequestProvenance {
	if (purpose !== "normal") {
		return Object.freeze({ purpose });
	}
	const origin = resolveBackgroundInput(snapshot, context);
	if (snapshot.digest !== projectionDigest(context.messages)) {
		return Object.freeze({ purpose, ...origin });
	}
	const measurement = snapshot.measurements.findLast(
		(item) =>
			item.api === model.api &&
			item.provider === model.provider &&
			item.model === model.id &&
			item.tokens <= model.contextWindow,
	);
	return Object.freeze({
		purpose,
		...origin,
		nativeSourceRoles: snapshot.nativeSourceRoles,
		...(measurement ? { occupancyFloor: measurement.tokens } : {}),
	});
}

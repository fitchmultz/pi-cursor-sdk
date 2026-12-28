import { hash } from "node:crypto";
import { addAbortListener } from "node:events";
import type { Context, UserMessage } from "@earendil-works/pi-ai";
import type { Run } from "@cursor/sdk";
import { buildCursorBackgroundPrompt, type CursorHistoryContext } from "./context.js";
import { getCursorConversationMessages } from "./cursor-pi-context.js";
import { cursorHistoryContext, type CursorRequestProvenance } from "./cursor-request-provenance.js";

export interface CursorBackgroundFollowUp {
	messages: UserMessage[];
	persistedIndexes: Set<number>;
	/** Request-local overlays may be re-applied to the follow-up's own tool results. */
	seen: ReadonlySet<string>;
}

async function deliverSteer(run: Pick<Run, "steer">, text: string): Promise<boolean> {
	try {
		const ack: unknown = await run.steer?.(text);
		return (
			ack === "complete_delivered" ||
			(typeof ack === "object" && ack !== null && "outcome" in ack && ack.outcome === "queued")
		);
	} catch {
		// Unsupported injection leaves delivery with the caller.
		return false;
	}
}

/** Owned by a single SDK run. Never block the delivery of a tool result on a steer
 * acknowledgement: the SDK may need that result (or another tool batch) first. */
export class CursorLiveRunSteering {
	private readonly seen: Set<string>;
	private pending?: Promise<void>;
	private readonly released = Promise.withResolvers<undefined>();
	private closed = false;
	private history?: CursorHistoryContext & Context;
	followUp?: CursorBackgroundFollowUp;

	constructor(previous?: ReadonlySet<string>) {
		this.seen = new Set(previous);
	}

	enqueue(run: Pick<Run, "steer"> | undefined, context: Context, request: CursorRequestProvenance): void {
		const boundary = request.background;
		if (!boundary) {
			return;
		}
		const messages: UserMessage[] = [];
		const persistedIndexes: number[] = [];
		const conversation = getCursorConversationMessages(context);
		const occurrences = new Map<string, number>();
		for (let index = boundary.index + 1; index < conversation.length; index++) {
			const message = conversation[index];
			if (message?.role !== "user") {
				continue;
			}
			const persisted = index < boundary.persistedLength;
			// Hooks can recreate an overlay with a fresh timestamp every turn.
			const key = persisted
				? `entry:${boundary.toolCallId}:${index - boundary.index}`
				: hash("sha256", JSON.stringify(message.content));
			const occurrence = (occurrences.get(key) ?? 0) + 1;
			occurrences.set(key, occurrence);
			const id = `${key}:${occurrence}`;
			if (this.seen.has(id)) {
				continue;
			}
			this.seen.add(id);
			messages.push(message);
			if (persisted) {
				persistedIndexes.push(index);
			}
		}
		if (messages.length === 0) {
			return;
		}
		const deliver = async () => {
			const prompt = buildCursorBackgroundPrompt(messages);
			// A media-only notice can leave nothing Cursor accepts. Keep the history anchor without an empty turn.
			if (prompt.text === "" && prompt.images.length === 0) {
				if (persistedIndexes.length > 0) {
					this.history = cursorHistoryContext(context, request);
				}
				return;
			}
			if (
				!this.closed &&
				!this.followUp &&
				run?.steer &&
				prompt.images.length === 0 &&
				(await deliverSteer(run, prompt.text))
			) {
				if (persistedIndexes.length > 0) {
					this.history = cursorHistoryContext(context, request);
				}
				return;
			}
			this.followUp ??= { messages: [], persistedIndexes: new Set(), seen: this.seen };
			this.followUp.messages.push(...messages);
			for (const index of persistedIndexes) {
				this.followUp.persistedIndexes.add(index);
			}
		};
		this.pending = this.pending ? this.pending.then(deliver) : deliver();
	}

	release(): void {
		this.closed = true;
		this.released.resolve(undefined);
	}

	/** The drain rechecks its signal and run ownership after waking. Releasing
	 * a run must also unblock the SDK finalizer if the acknowledgement never arrives. */
	async waitForIdle(signal?: AbortSignal): Promise<void> {
		if (!this.pending || signal?.aborted === true) {
			return;
		}
		const aborted = Promise.withResolvers<undefined>();
		const listener = signal && addAbortListener(signal, () => aborted.resolve(undefined));
		try {
			await Promise.race([this.pending, this.released.promise, aborted.promise]);
		} finally {
			listener?.[Symbol.dispose]();
		}
	}

	async finish(): Promise<(CursorHistoryContext & Context) | undefined> {
		this.closed = true;
		await this.waitForIdle();
		return this.history;
	}
}

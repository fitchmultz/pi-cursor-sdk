import { isAbsolute } from "node:path";
import type { AgentUsage, TokenUsage, UsageCost } from "@cursor/sdk";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { readCursorBilledSnapshot, readCursorUsageTokens } from "./cursor-sdk-billed-usage.js";

const TextOptions = { minLength: 1, maxLength: 4096, pattern: "^[^\\x00-\\x1f]*$" };
const TextSchema = Type.String(TextOptions);
const OriginSchema = Type.Object(
	{
		sessionId: TextSchema,
		// In-memory origins retain this key for ephemeral sessions; JSON omits it.
		sessionFile: Type.Optional(Type.Union([TextSchema, Type.Undefined()])),
		anchorId: Type.Union([TextSchema, Type.Null()]),
	},
	{ additionalProperties: false },
);
export const ClaimSchema = Type.Object(
	{
		version: Type.Literal(1),
		turnId: TextSchema,
		origin: OriginSchema,
	},
	{ additionalProperties: false },
);

const ModelSelectionSchema = Type.Object(
	{
		id: TextSchema,
		params: Type.Optional(
			Type.Array(Type.Object({ id: TextSchema, value: TextSchema }, { additionalProperties: false })),
		),
	},
	{ additionalProperties: false },
);
const RateSchema = Type.Number({ minimum: 0 });
const RateFields = { input: RateSchema, output: RateSchema, cacheRead: RateSchema, cacheWrite: RateSchema };
const ModelSchema = Type.Object(
	{
		id: TextSchema,
		provider: TextSchema,
		cost: Type.Object(
			{
				...RateFields,
				imageOutput: Type.Optional(RateSchema),
				tiers: Type.Optional(
					Type.Array(
						Type.Object(
							{
								...RateFields,
								inputTokensAbove: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
							},
							{ additionalProperties: false },
						),
					),
				),
			},
			{ additionalProperties: false },
		),
	},
	{ additionalProperties: false },
);
const TeamIdSchema = Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
const StartSchema = Type.Object(
	{
		agentId: TextSchema,
		teamId: TeamIdSchema,
		runtime: Type.Union([Type.Literal("local"), Type.Literal("cloud")]),
		model: ModelSchema,
		modelSelection: ModelSelectionSchema,
		purpose: Type.Union([Type.Literal("normal"), Type.Literal("compaction"), Type.Literal("tree")]),
		storeIdentity: Type.Optional(TextSchema),
		resumed: Type.Boolean(),
		newlyCreated: Type.Boolean(),
	},
	{ additionalProperties: false },
);
const BillingRevisionSchema = Type.Union([
	Type.Object(
		{
			status: Type.Literal("unavailable"),
			reason: Type.Union([
				Type.Literal("timeout"),
				Type.Literal("unsupported"),
				Type.Literal("request-failed"),
				Type.Literal("invalid-response"),
			]),
		},
		{ additionalProperties: false },
	),
	Type.Object(
		{
			status: Type.Literal("observed-pending-settlement"),
			usage: Type.Unknown(),
			cost: Type.Optional(Type.Unknown()),
			upsertRuns: Type.Array(Type.Unknown()),
			deletedRunIds: Type.Array(Type.String({ ...TextOptions, maxLength: 256 }), { uniqueItems: true }),
		},
		{ additionalProperties: false },
	),
]);
const RecordFields = {
	version: Type.Literal(1),
	id: TextSchema,
	turnId: TextSchema,
	timestamp: Type.String({ format: "date-time" }),
	origin: OriginSchema,
};
const RecordSchema = Type.Union([
	Type.Object({ ...RecordFields, kind: Type.Literal("start"), data: StartSchema }, { additionalProperties: false }),
	Type.Object(
		{
			...RecordFields,
			kind: Type.Literal("raw"),
			reported: Type.Unknown(),
			reportedTotalSource: Type.Union([Type.Literal("sdk"), Type.Literal("derived-additive")]),
			normalization: Type.Union([
				Type.Literal("local-full-prompt"),
				Type.Literal("invalid-local-partition"),
				Type.Literal("cloud-unqualified"),
			]),
			corrected: Type.Optional(Type.Unknown()),
		},
		{ additionalProperties: false },
	),
	Type.Object(
		{
			...RecordFields,
			kind: Type.Literal("run"),
			runId: Type.Optional(TextSchema),
			requestId: Type.Optional(TextSchema),
		},
		{ additionalProperties: false },
	),
	Type.Object(
		{
			...RecordFields,
			kind: Type.Literal("terminal"),
			status: Type.Union([
				Type.Literal("success"),
				Type.Literal("error"),
				Type.Literal("abort"),
				Type.Literal("abandon"),
			]),
			waitUsage: Type.Optional(Type.Unknown()),
			handleUsage: Type.Optional(Type.Unknown()),
			invalidReportedUsage: Type.Optional(Type.Boolean()),
		},
		{ additionalProperties: false },
	),
	Type.Object(
		{ ...RecordFields, kind: Type.Literal("billing"), observation: BillingRevisionSchema },
		{ additionalProperties: false },
	),
	Type.Object(
		{
			...RecordFields,
			kind: Type.Literal("refresh"),
			agentId: TextSchema,
			teamId: TeamIdSchema,
			sourceOrigin: OriginSchema,
			observation: BillingRevisionSchema,
		},
		{ additionalProperties: false },
	),
]);

export type CursorUsageOrigin = Static<typeof OriginSchema>;
export type CursorUsageStartData = Static<typeof StartSchema>;

// Unknown SDK fields are validated and normalized separately from the journal envelope.
type WithNormalizedFields<T, Fields> = { [Key in keyof T]: Key extends keyof Fields ? Fields[Key] : T[Key] };
export type CursorBillingRevision = WithNormalizedFields<
	Static<typeof BillingRevisionSchema>,
	{
		usage: TokenUsage;
		cost: UsageCost | undefined;
		upsertRuns: AgentUsage["runs"];
	}
>;
export type CursorUsageRecord = WithNormalizedFields<
	Static<typeof RecordSchema>,
	{
		reported: TokenUsage;
		corrected: TokenUsage | undefined;
		waitUsage: TokenUsage | undefined;
		handleUsage: TokenUsage | undefined;
		observation: CursorBillingRevision;
	}
>;
export type CursorUsageEvent = {
	[Kind in CursorUsageRecord["kind"]]: Omit<Extract<CursorUsageRecord, { kind: Kind }>, keyof typeof RecordFields>;
}[CursorUsageRecord["kind"]];

function validateOriginPath(origin: CursorUsageOrigin): void {
	if (origin.sessionFile !== undefined && !isAbsolute(origin.sessionFile)) {
		throw new Error("invalid Cursor usage origin");
	}
}

export function cleanSelection(value: unknown): CursorUsageStartData["modelSelection"] {
	if (!Value.Check(ModelSelectionSchema, value)) {
		throw new Error("invalid Cursor model selection");
	}
	return { id: value.id, ...(value.params === undefined ? {} : { params: structuredClone(value.params) }) };
}

export function cleanModel(value: unknown): CursorUsageStartData["model"] {
	if (!Value.Check(ModelSchema, value)) {
		throw new Error("invalid Cursor model pricing");
	}
	return structuredClone(value);
}

function validateBillingRecord(
	value: Extract<Static<typeof RecordSchema>, { kind: "billing" | "refresh" }>,
): CursorUsageRecord | undefined {
	if (value.kind === "refresh") {
		validateOriginPath(value.sourceOrigin);
	}
	const observation = value.observation;
	if (observation.status === "unavailable") {
		return structuredClone({ ...value, observation });
	}
	const snapshot = readCursorBilledSnapshot({
		usage: observation.usage,
		cost: observation.cost,
		runs: observation.upsertRuns,
	});
	const deletedRunIds = new Set(observation.deletedRunIds);
	if (!snapshot || snapshot.runs.some((row) => deletedRunIds.has(row.runId))) {
		return undefined;
	}
	return structuredClone({
		...value,
		observation: { ...observation, usage: snapshot.usage, cost: snapshot.cost, upsertRuns: snapshot.runs },
	});
}

function validateRawRecord(
	value: Extract<Static<typeof RecordSchema>, { kind: "raw" }>,
): CursorUsageRecord | undefined {
	const reported = readCursorUsageTokens(value.reported);
	const corrected = readCursorUsageTokens(value.corrected);
	if (!reported || (value.normalization === "local-full-prompt" ? !corrected : value.corrected !== undefined)) {
		return undefined;
	}
	return structuredClone({ ...value, reported, corrected });
}

function validateTerminalRecord(
	value: Extract<Static<typeof RecordSchema>, { kind: "terminal" }>,
): CursorUsageRecord | undefined {
	const waitUsage = readCursorUsageTokens(value.waitUsage);
	const handleUsage = readCursorUsageTokens(value.handleUsage);
	if ((value.waitUsage !== undefined && !waitUsage) || (value.handleUsage !== undefined && !handleUsage)) {
		return undefined;
	}
	return structuredClone({ ...value, waitUsage, handleUsage });
}

export function validateRecord(value: unknown): CursorUsageRecord {
	if (!Value.Check(RecordSchema, value)) {
		throw new Error("invalid Cursor usage journal record");
	}
	validateOriginPath(value.origin);
	let validated: CursorUsageRecord | undefined;
	switch (value.kind) {
		case "start":
			validated = value.data.resumed && value.data.newlyCreated ? undefined : structuredClone(value);
			break;
		case "run":
			validated = structuredClone(value);
			break;
		case "raw":
			validated = validateRawRecord(value);
			break;
		case "terminal":
			validated = validateTerminalRecord(value);
			break;
		case "refresh":
		case "billing":
			validated = validateBillingRecord(value);
			break;
	}
	if (!validated) {
		throw new Error("invalid Cursor usage journal payload");
	}
	return validated;
}

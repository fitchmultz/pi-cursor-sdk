import type {
	CloudSmokeCleanupEvidence,
	CloudSmokeThrowawayRepositoryEvidence,
} from "./cloud-smoke-cleanup-evidence.mjs";
import type { CloudSmokeOwnedRepository } from "./cloud-smoke-github.mjs";

/** The release gate validates independent HTTP proof before publishing the cleanup receipt. */
type RepositoryCleanupReceipt = { deleted: boolean; httpStatus?: number };

export type CloudSmokeReleaseGateState = {
	lanes: unknown[];
	/** Assign from `createThrowawayRepository()`'s `onOwned`, which fires once create ownership is established, before seeding. */
	repository?: CloudSmokeOwnedRepository;
};

export function isAgentNotFound(error: unknown): boolean;

export function listCloudAgentIds(
	Agent: {
		list: (options: Record<string, unknown>) => Promise<{ items: Array<{ agentId: string }>; nextCursor?: string }>;
	},
	options?: { apiKey?: string },
): Promise<Set<string>>;

export function assertAgentListExcludes(
	Agent: {
		list: (options: Record<string, unknown>) => Promise<{ items: Array<{ agentId: string }>; nextCursor?: string }>;
	},
	agentId: string,
	options?: { apiKey?: string },
): Promise<void>;

export function assertAgentDeleted(
	Agent: {
		get: (agentId: string, options: Record<string, unknown>) => Promise<unknown>;
		list: (options: Record<string, unknown>) => Promise<{ items: Array<{ agentId: string }>; nextCursor?: string }>;
	},
	agentId: string,
	options?: { apiKey?: string },
): Promise<void>;

export function cleanupCloudAgent(
	Agent: {
		get: (agentId: string, options: Record<string, unknown>) => Promise<{ archived?: boolean }>;
		archive: (agentId: string, options: Record<string, unknown>) => Promise<unknown>;
		delete: (agentId: string, options: Record<string, unknown>) => Promise<unknown>;
		list: (options: Record<string, unknown>) => Promise<{ items: Array<{ agentId: string }>; nextCursor?: string }>;
	},
	agentId: string,
	options?: { apiKey?: string },
): Promise<CloudSmokeCleanupEvidence>;

export function coordinateCloudSmokeReleaseGate(callbacks: {
	throwIfInterrupted?: () => void;
	run: (state: CloudSmokeReleaseGateState) => void | Promise<void>;
	harvestAgentIds: (state: CloudSmokeReleaseGateState) => Iterable<string> | Promise<Iterable<string>>;
	cleanupAgent: (agentId: string) => CloudSmokeCleanupEvidence | Promise<CloudSmokeCleanupEvidence>;
	cleanupRepository?: (
		repository: CloudSmokeOwnedRepository,
	) => RepositoryCleanupReceipt | Promise<RepositoryCleanupReceipt>;
	writeEvidence: (input: {
		lanes: unknown[];
		cleanup: CloudSmokeCleanupEvidence[];
		throwawayRepository?: CloudSmokeThrowawayRepositoryEvidence;
	}) => void | Promise<void>;
	onAgentCleanupError?: (error: unknown, agentId: string) => void;
	/** Receives the exact residual repository when deletion fails or is not proven. */
	onRepositoryCleanupError?: (error: unknown, repository: CloudSmokeOwnedRepository) => void;
}): Promise<{
	lanes: unknown[];
	cleanup: CloudSmokeCleanupEvidence[];
	throwawayRepository?: CloudSmokeThrowawayRepositoryEvidence;
}>;

export type CloudSmokeLaneName =
	| "cancel"
	| "explicit-https-repo-starting-ref-branch-pr-reporting"
	| "lifecycle-delete"
	| "direct-push-opt-in"
	| "missing-branch-failure"
	| "passive-artifacts-and-raw-usage";

export type CloudSmokeEvidenceBranch = {
	branch: string | null;
	prUrl: string | null;
};

export type CloudSmokeCancelLaneEvidence = {
	name: "cancel";
	status: "passed";
	agentId: string;
	runId: string;
	runIdSource: "metadata" | "agent-list-runs";
	terminalStatus: "cancelled";
	idsCapturedBeforeAbort: true;
};

export type CloudSmokeBranchLaneEvidence = {
	name: "explicit-https-repo-starting-ref-branch-pr-reporting";
	status: "passed";
	agentId: string;
	runId: string;
	branchReportObserved: boolean;
	startingRefAncestryVerified: true;
	remoteContentVerified: true;
	prUrlReturned: boolean;
	branches: CloudSmokeEvidenceBranch[];
	artifactsObserved: boolean;
	rawUsageObserved: boolean;
};

export type CloudSmokeLifecycleDeleteLaneEvidence = {
	name: "lifecycle-delete";
	status: "passed";
	agentId: string;
	runId: string;
	lifecycleDeleteVerified: true;
};

export type CloudSmokeDirectPushLaneEvidence = {
	name: "direct-push-opt-in";
	status: "passed";
	agentId: string;
	runId: string;
	remoteContentChanged: true;
	branches: CloudSmokeEvidenceBranch[];
	artifactsObserved: boolean;
	rawUsageObserved: boolean;
};

export type CloudSmokeMissingBranchLaneEvidence = {
	name: "missing-branch-failure";
	status: "passed";
	expectedFailureObserved: true;
	agentIds: string[];
};

export type CloudSmokePassiveArtifactsLaneEvidence = {
	name: "passive-artifacts-and-raw-usage";
	status: "passed";
	artifactsObserved: boolean;
	rawUsageObserved: boolean;
	observationsValidated: true;
};

export type CloudSmokeLaneEvidence =
	| CloudSmokeCancelLaneEvidence
	| CloudSmokeBranchLaneEvidence
	| CloudSmokeLifecycleDeleteLaneEvidence
	| CloudSmokeDirectPushLaneEvidence
	| CloudSmokeMissingBranchLaneEvidence
	| CloudSmokePassiveArtifactsLaneEvidence;

export type CloudSmokeCleanupEvidence =
	| { agentId: string; alreadyDeleted: true; archiveRequired: false; deleted: true; listExcluded: true }
	| { agentId: string; archived: true; deleted: true; listExcluded: true };

export type CloudSmokeThrowawayRepositoryEvidence = {
	name: string;
	deleted: true;
	httpStatus: 404;
};

export type CloudSmokeEvidenceProvenance = {
	extensionVersion: string;
	cursorSdkVersion: string;
	gitRevision: string;
	packageSourceSha256: string;
};

export type CloudSmokeMatrixEvidence = {
	schemaVersion: 1;
	timestamp: string;
	model: string;
	provenance: CloudSmokeEvidenceProvenance;
	lanes: CloudSmokeLaneEvidence[];
	cleanup: CloudSmokeCleanupEvidence[];
	throwawayRepository: CloudSmokeThrowawayRepositoryEvidence;
};

export function assertCloudSmokeEvidenceSafe(summary: unknown, apiKey?: string): string;

export function projectThrowawayRepository(value: unknown): CloudSmokeThrowawayRepositoryEvidence;

export function projectCloudSmokeMatrixEvidence(input?: {
	model?: string;
	lanes?: unknown[];
	cleanup?: unknown[];
	throwawayRepository?: unknown;
	provenance?: unknown;
	timestamp?: string;
	schemaVersion?: number;
}): CloudSmokeMatrixEvidence;

export function validateCloudSmokeMatrixEvidence(input: unknown): CloudSmokeMatrixEvidence;

import { processState } from "../shared/cursor-process-state.mjs";
import type { CursorSessionStoreIdentity } from "./cursor-session-store.js";

// ponytail: process-wide claims shared across extension copies protect owned handles and cleanup.
// Cross-process SDK ownership requires an upstream store/agent lease contract.
// Unproven disposal retains the exact handle claim until process exit.
const claims = processState(
	"pi-cursor-sdk.local-agent-claims.v1",
	() => new Set<string>(),
	(value): value is Set<string> => value instanceof Set,
);

export function claimCursorLocalAgent(identity: CursorSessionStoreIdentity, agentId: string): (() => void) | undefined {
	const key = JSON.stringify([identity.stateRoot, agentId]);
	if (claims.has(key)) {
		return undefined;
	}
	claims.add(key);
	let released = false;
	return () => {
		if (released) {
			return;
		}
		released = true;
		claims.delete(key);
	};
}

import { isCursorModel } from "./cursor-model.js";
import {
	canEditSystemPromptOptions,
	registerCursorModelLifecycle,
	type CursorModelLifecycleExtensionApi,
} from "./cursor-model-lifecycle.js";
import { resolveEffectiveCursorConfigForContext } from "./cursor-runtime-state.js";
import { filterCursorAgentsContextFiles, resolveCursorFacingSystemPrompt } from "./cursor-agents-context.js";

export type CursorAgentsContextExtensionApi = CursorModelLifecycleExtensionApi;

export function registerCursorAgentsContextDedup(pi: CursorAgentsContextExtensionApi): void {
	registerCursorModelLifecycle(pi, {
		beforeAgentStart: (event, ctx) => {
			if (!isCursorModel(ctx.model)) {
				return undefined;
			}
			const runtime = resolveEffectiveCursorConfigForContext(ctx).runtime.value;
			const options = event.systemPromptOptions;
			if (canEditSystemPromptOptions(options)) {
				const filtered = filterCursorAgentsContextFiles(
					ctx.model,
					options.contextFiles ?? [],
					ctx.cwd,
					undefined,
					runtime,
				);
				if (filtered) {
					options.contextFiles = filtered;
				}
				return undefined;
			}
			const resolved = resolveCursorFacingSystemPrompt(
				event.systemPrompt,
				ctx.model,
				options,
				undefined,
				runtime,
				ctx.cwd,
			);
			if (resolved === event.systemPrompt) {
				return undefined;
			}
			return { systemPrompt: resolved };
		},
	});
}

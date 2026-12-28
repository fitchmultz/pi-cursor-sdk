import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { BuildSystemPromptOptions, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { parseEnvBoolean } from "./cursor-env-boolean.js";
import { isCursorModel } from "./cursor-model.js";
import {
	cursorSettingSourcesIncludes,
	getEffectiveCursorSettingSources,
	resolveCursorSettingSources,
} from "./cursor-setting-sources.js";
import type { CursorRuntime } from "./cursor-config.js";
import { resolveCursorSessionRepoRoot } from "./cursor-session-agent-resume.js";
export const CURSOR_PRESERVE_PI_AGENTS_MD_ENV = "PI_CURSOR_PRESERVE_PI_AGENTS_MD";

/** Opening tag prefix pi `buildSystemPrompt()` uses for each context file (path attribute only). */
export const PI_PROJECT_INSTRUCTIONS_OPEN_PREFIX = '<project_instructions path="';
const PI_PROJECT_INSTRUCTIONS_CLOSE = "</project_instructions>";

export type PiAgentsContextFile = {
	path: string;
	content: string;
};

const CURSOR_PROJECT_CONTEXT_FILES = new Set(["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md"]);

function isWithin(root: string, path: string): boolean {
	const local = relative(root, path);
	return local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
}

function canonicalPath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		const parent = dirname(path);
		if (parent === path) {
			return path;
		}
		try {
			return join(realpathSync(parent), basename(path));
		} catch {
			return path;
		}
	}
}

/** Exact pi `buildSystemPrompt()` serialization for one context file block. */
export function serializePiProjectInstructionsBlock(file: PiAgentsContextFile): string {
	return `${PI_PROJECT_INSTRUCTIONS_OPEN_PREFIX}${file.path}">\n${file.content}\n${PI_PROJECT_INSTRUCTIONS_CLOSE}`;
}

/** Exact pi `buildSystemPrompt()` serialization for the project_context section. */
export function serializePiProjectContextSection(contextFiles: readonly PiAgentsContextFile[]): string {
	if (contextFiles.length === 0) {
		return "";
	}
	return [
		"<project_context>",
		"Project-specific instructions and guidelines:",
		"",
		contextFiles.map(serializePiProjectInstructionsBlock).join("\n\n"),
		"</project_context>",
	].join("\n");
}

/** Remove pi context blocks that overlap Cursor setting sources. */
function replacePiProjectContextSection(
	systemPrompt: string,
	contextFiles: readonly PiAgentsContextFile[],
	retainedContextFiles: readonly PiAgentsContextFile[],
): string {
	// Match only the exact known files; never strip arbitrary user-authored XML
	// or neighboring custom sections.
	const originalSection = serializePiProjectContextSection(contextFiles);
	const start = systemPrompt.indexOf(originalSection);
	if (start < 0) {
		return systemPrompt;
	}
	const replacementSection = serializePiProjectContextSection(retainedContextFiles);
	return systemPrompt.slice(0, start) + replacementSection + systemPrompt.slice(start + originalSection.length);
}

export function filterCursorAgentsContextFiles(
	model: ExtensionContext["model"],
	contextFiles: readonly PiAgentsContextFile[],
	cwd: string,
	settingSourcesRaw?: string,
	runtime: CursorRuntime = "local",
): PiAgentsContextFile[] | undefined {
	if (runtime === "cloud" || !isCursorModel(model) || contextFiles.length === 0) {
		return undefined;
	}
	if (parseEnvBoolean(process.env[CURSOR_PRESERVE_PI_AGENTS_MD_ENV], false)) {
		return undefined;
	}
	const settingSources =
		settingSourcesRaw === undefined
			? getEffectiveCursorSettingSources()
			: resolveCursorSettingSources(settingSourcesRaw);
	if (!cursorSettingSourcesIncludes(settingSources, "project")) {
		return undefined;
	}
	const candidates = contextFiles.filter(
		({ path }) => isAbsolute(path) && CURSOR_PROJECT_CONTEXT_FILES.has(basename(path)),
	);
	if (candidates.length === 0) {
		return undefined;
	}
	const workspace = resolve(cwd);
	// For single-root agents, the installed SDK chooses the Git root (or cwd if
	// there is no repo), then filters discovered project rules to that root.
	const repoRoot = resolveCursorSessionRepoRoot(workspace);
	const root = repoRoot ?? workspace;
	const realRoot = canonicalPath(root);
	// Preserve the caller's lexical spelling of the Git root (for example macOS /var/folders
	// vs git's /private/var/folders) without accepting external symlink aliases into the workspace.
	const derivedLexicalRoot =
		repoRoot !== undefined ? resolve(workspace, relative(canonicalPath(workspace), realRoot)) : workspace;
	const lexicalRoot = canonicalPath(derivedLexicalRoot) === realRoot ? derivedLexicalRoot : root;
	const home = homedir();
	const scanNested = repoRoot !== undefined && relative(canonicalPath(home), realRoot) !== "";
	const cursorUserRoot = cursorSettingSourcesIncludes(settingSources, "user")
		? canonicalPath(join(home, ".cursor"))
		: undefined;
	const duplicates = new Set(
		candidates.filter(({ path }) => {
			const directory = dirname(resolve(path));
			const matchedRoot = [root, lexicalRoot].find((candidate) => isWithin(candidate, directory));
			if (matchedRoot === undefined) {
				return false;
			}
			const nested = relative(matchedRoot, directory);
			if (nested !== "" && (!scanNested || nested.split(sep).some((part) => part.startsWith(".")))) {
				return false;
			}
			const realPath = canonicalPath(path);
			// User settings don't load standalone AGENTS.md/CLAUDE.md from ~/.cursor.
			if (cursorUserRoot !== undefined && isWithin(cursorUserRoot, realPath)) {
				return false;
			}
			return isWithin(realRoot, realPath);
		}),
	);
	const retained = contextFiles.filter((file) => !duplicates.has(file));
	return retained.length < contextFiles.length ? retained : undefined;
}

export function resolveCursorFacingSystemPrompt(
	systemPrompt: string,
	model: ExtensionContext["model"],
	systemPromptOptions?: BuildSystemPromptOptions,
	settingSourcesRaw?: string,
	runtime: CursorRuntime = "local",
	cwd = systemPromptOptions?.cwd,
): string {
	const contextFiles = systemPromptOptions?.contextFiles ?? [];
	const retained =
		cwd !== undefined && cwd !== ""
			? filterCursorAgentsContextFiles(model, contextFiles, cwd, settingSourcesRaw, runtime)
			: undefined;
	return retained ? replacePiProjectContextSection(systemPrompt, contextFiles, retained) : systemPrompt;
}

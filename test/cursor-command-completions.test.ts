import { expect, it } from "vitest";
import { CombinedAutocompleteProvider, type SlashCommand } from "@earendil-works/pi-tui";
import { required } from "./helpers/required.js";
import { registerOfflineIndex, useOfflineIndexEntrypoint } from "./helpers/index-entrypoint-fixture.js";

useOfflineIndexEntrypoint();

const SAMPLE_CLOUD_AGENT_ID = "bc-00000000-0000-0000-0000-000000000001";
const deletePrefix = `delete ${SAMPLE_CLOUD_AGENT_ID}`;

it.each([
	{
		name: "cursor-http",
		values: ["on", "off", "toggle"],
		fuzzy: "Tg",
		match: "toggle",
		invalid: ["on ", "on off", "maybe"],
	},
	{ name: "cursor-mode", values: ["agent", "plan"], fuzzy: "AE", match: "agent", invalid: ["agent ", "ask"] },
	{
		name: "cursor-local-resume-cleanup",
		values: ["--dry-run", "--yes"],
		fuzzy: "--drn",
		match: "--dry-run",
		invalid: ["--yes ", "--force"],
	},
	{
		name: "cursor-runtime",
		values: ["local", "cloud"],
		fuzzy: "cld",
		match: "cloud",
		invalid: ["remote", "local --force", "invalid --save-", "local --save-user ", "local --save-user --save-project"],
	},
	{
		name: "cursor-cloud",
		values: ["list", "archive ", "delete "],
		fuzzy: "arcv",
		match: "archive ",
		invalid: [
			"archive ",
			"list ",
			"delete ",
			deletePrefix,
			"delete not-an-agent-id --",
			`${deletePrefix} --force`,
			`${deletePrefix} --yes `,
		],
	},
	{
		name: "cursor-usage",
		values: ["refresh", "export ", "help"],
		fuzzy: "xpt",
		match: "export ",
		invalid: ["refresh ", "export ", "export usage.json"],
	},
])("completes the public /$name arguments", async ({ name, values, fuzzy, match, invalid }) => {
	const { _commands } = await registerOfflineIndex();
	const complete = required(_commands.get(name)?.getArgumentCompletions);
	const items = await complete("");
	expect(items?.map(({ value }) => value)).toEqual(values);
	expect(items?.every(({ description }) => Boolean(description))).toBe(true);
	expect((await complete(fuzzy))?.map(({ value }) => value)).toEqual([match]);
	for (const prefix of invalid) {
		expect(await complete(prefix), prefix).toBeNull();
	}
});

it.each([
	{
		command: "cursor-runtime",
		prefix: "local ",
		values: ["local --save-user", "local --save-project"],
		labels: ["--save-user", "--save-project"],
	},
	{ command: "cursor-runtime", prefix: "cloud --svp", values: ["cloud --save-project"], labels: ["--save-project"] },
	{ command: "cursor-cloud", prefix: `${deletePrefix} `, values: [`${deletePrefix} --yes`], labels: ["--yes"] },
	{ command: "cursor-cloud", prefix: `${deletePrefix} --ys`, values: [`${deletePrefix} --yes`], labels: ["--yes"] },
])("preserves earlier /$command arguments while completing $prefix", async ({ command, prefix, values, labels }) => {
	const { _commands } = await registerOfflineIndex();
	const complete = required(_commands.get(command)?.getArgumentCompletions);
	const items = await complete(prefix);
	expect(items?.map(({ value }) => value)).toEqual(values);
	expect(items?.map(({ label }) => label)).toEqual(labels);
});

it("applies completions cleanly through Pi CombinedAutocompleteProvider", async () => {
	const { _commands: commands } = await registerOfflineIndex();
	const slashCommands: SlashCommand[] = Array.from(commands, ([name, cmd]) => {
		const command: SlashCommand = { name };
		if (cmd.description !== undefined) {
			command.description = cmd.description;
		}
		if (cmd.getArgumentCompletions) {
			command.getArgumentCompletions = cmd.getArgumentCompletions;
		}
		return command;
	});
	const provider = new CombinedAutocompleteProvider(slashCommands, process.cwd());
	const signal = new AbortController().signal;

	const cases: Array<{ line: string; expectedLine: string }> = [
		{ line: "/cursor-http o", expectedLine: "/cursor-http on" },
		{ line: "/cursor-runtime local --svu", expectedLine: "/cursor-runtime local --save-user" },
		{ line: "/cursor-cloud arcv", expectedLine: "/cursor-cloud archive " },
		{
			line: `/cursor-cloud delete ${SAMPLE_CLOUD_AGENT_ID} --ys`,
			expectedLine: `/cursor-cloud delete ${SAMPLE_CLOUD_AGENT_ID} --yes`,
		},
		{ line: "/cursor-usage xpt", expectedLine: "/cursor-usage export " },
	];

	for (const testCase of cases) {
		const suggestions = await provider.getSuggestions([testCase.line], 0, testCase.line.length, { signal });
		const applied = provider.applyCompletion(
			[testCase.line],
			0,
			testCase.line.length,
			required(required(suggestions).items[0]),
			required(suggestions).prefix,
		);
		expect(applied.lines[0]).toBe(testCase.expectedLine);
		expect(applied.cursorCol).toBe(testCase.expectedLine.length);
	}
});

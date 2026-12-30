import { asMockCursorRun, asMockSdkAgent } from "./helpers/sdk-fixtures.js";
import usageContractFixture from "./fixtures/cursor-cloud-agent-usage-doc-2026-07-09.json" with { type: "json" };
import { required } from "./helpers/required.js";
import { assert, describe, expect, it, vi } from "vitest";
import type { SDKAgent } from "@cursor/sdk";
import {
	collectCursorCloudRunReport,
	fetchCursorCloudRawUsage,
	formatCursorCloudRunReport,
} from "../src/cursor-cloud-reporting.js";

function cloudRun() {
	return asMockCursorRun({
		id: "run-1",
		agentId: "bc-agent",
		status: "finished",
		wait: vi
			.fn<() => Promise<{ id: string; status: "finished" }>>()
			.mockResolvedValue({ id: "run-1", status: "finished" }),
	});
}
describe("cursor cloud reporting", () => {
	it.each([true, false])(
		"matches the captured official raw usage route and response contract (runId: %s)",
		async (includeRunId) => {
			const previousBackendUrl = process.env["CURSOR_BACKEND_URL"];
			process.env["CURSOR_BACKEND_URL"] = "https://evil.example";
			const fetchImpl = vi
				.fn<typeof fetch>()
				.mockResolvedValue(new Response(JSON.stringify(usageContractFixture.response), { status: 200 }));
			try {
				const agentId = usageContractFixture.request.path.split("/")[3];
				if (agentId === undefined || agentId === "") {
					throw new Error("Missing agent ID in usage fixture");
				}
				const report = await fetchCursorCloudRawUsage({
					agentId,
					...(includeRunId && { runId: usageContractFixture.request.optionalRunId }),
					apiKey: "secret-key",
					fetchImpl,
				});

				expect(usageContractFixture.source).toEqual({
					url: "https://cursor.com/docs/cloud-agent/api/endpoints",
					verified: "2026-07-09",
				});
				expect(usageContractFixture.request.method).toBe("GET");
				expect(required(fetchImpl.mock.calls[0]?.[1]).headers).not.toHaveProperty("x-cursor-team-id");
				const url = required(fetchImpl.mock.calls[0])[0];
				assert.isOk(typeof url === "string" || url instanceof URL);
				expect(url.toString()).toBe(
					`https://api.cursor.com${usageContractFixture.request.path}${includeRunId ? `?runId=${usageContractFixture.request.optionalRunId}` : ""}`,
				);
				expect(report).toEqual({
					totalUsage: usageContractFixture.response.totalUsage,
					...(includeRunId ? { runUsage: usageContractFixture.response.runs[0]?.usage } : {}),
				});
			} finally {
				if (previousBackendUrl === undefined) {
					delete process.env["CURSOR_BACKEND_URL"];
				} else {
					process.env["CURSOR_BACKEND_URL"] = previousBackendUrl;
				}
			}
		},
	);

	it.each(["fetch", "body"])("aborts raw usage %s when the timeout fires", async (stage) => {
		let signal: AbortSignal | undefined;
		const fetchImpl = vi.fn<(_url: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>>(
			(_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
				signal = init?.signal ?? undefined;
				return stage === "fetch"
					? new Promise<Response>(() => {})
					: Promise.resolve(new Response(new ReadableStream()));
			},
		);

		const report = await fetchCursorCloudRawUsage({
			agentId: "bc-agent",
			runId: "run-1",
			apiKey: "secret-key",
			fetchImpl,
			timeoutMs: 1,
		});

		expect(report).toBeUndefined();
		expect(signal?.aborted).toBe(true);
	});

	it("omits malformed optional branches, artifacts, and usage", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					totalUsage: { inputTokens: -1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, totalTokens: 8 },
					runs: [
						{
							id: "run-1",
							usage: {
								inputTokens: 1,
								outputTokens: Number.POSITIVE_INFINITY,
								cacheReadTokens: 3,
								cacheWriteTokens: 4,
								totalTokens: 8,
							},
						},
					],
				}),
				{ status: 200 },
			),
		);
		const originalFetch = globalThis.fetch;
		globalThis.fetch = fetchImpl;
		try {
			const agent = {
				...asMockSdkAgent(),
				listArtifacts: async () => [
					{ path: "valid.txt", sizeBytes: 1, updatedAt: "now" },
					{ path: "missing-size.txt", updatedAt: "now" },
					{ path: "negative.txt", sizeBytes: -1, updatedAt: "now" },
					{ path: "infinite.txt", sizeBytes: Number.POSITIVE_INFINITY, updatedAt: "now" },
					{ path: 7, sizeBytes: 1, updatedAt: "now" },
				],
			};
			const git = {
				branches: [
					null,
					{ repoUrl: 7, branch: "bad" },
					{ repoUrl: "repo", branch: 9 },
					{ repoUrl: "repo", branch: "valid" },
				],
			};
			const report = await collectCursorCloudRunReport({
				agent,
				run: cloudRun(),
				waitResult: { id: "run-1", status: "finished", git },
				apiKey: "key",
			});

			expect(report.branches).toEqual([{ repoUrl: "repo", branch: "valid" }]);
			expect(report.artifacts).toEqual([{ path: "valid.txt", sizeBytes: 1, updatedAt: "now" }]);
			expect(report.usage).toBeUndefined();
			expect(
				formatCursorCloudRunReport({
					agentId: "bc-agent",
					runId: "run-1",
					branches: [],
					usage: {
						runUsage: {
							inputTokens: 1,
							outputTokens: Number.POSITIVE_INFINITY,
							cacheReadTokens: 3,
							cacheWriteTokens: 4,
							totalTokens: 8,
						},
					},
				}),
			).not.toContain("raw usage");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("prefers mapped Agent.getUsage over the REST usage fallback", async () => {
		const fetchImpl = vi.fn<typeof fetch>();
		const originalFetch = globalThis.fetch;
		globalThis.fetch = fetchImpl;
		try {
			const report = await collectCursorCloudRunReport({
				agent: asMockSdkAgent({
					listArtifacts: vi.fn<SDKAgent["listArtifacts"]>().mockResolvedValue([]),
					getUsage: vi.fn<SDKAgent["getUsage"]>().mockResolvedValue({
						usage: { inputTokens: 9, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 12 },
						runs: [
							{
								runId: "run-1",
								usage: { inputTokens: 8, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 11 },
							},
						],
					}),
				}),
				run: cloudRun(),
				waitResult: { id: "run-1", status: "finished" },
				apiKey: "key",
			});
			expect(report.usage).toEqual({
				totalUsage: { inputTokens: 9, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 12 },
				runUsage: { inputTokens: 8, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 11 },
			});
			expect(fetchImpl).not.toHaveBeenCalled();
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("uses a prefetched AgentUsage without calling getUsage again", async () => {
		const getUsage = vi.fn<SDKAgent["getUsage"]>();
		const report = await collectCursorCloudRunReport({
			agent: asMockSdkAgent({ listArtifacts: vi.fn<SDKAgent["listArtifacts"]>().mockResolvedValue([]), getUsage }),
			run: cloudRun(),
			waitResult: { id: "run-1", status: "finished" },
			apiKey: "key",
			agentUsage: {
				usage: { inputTokens: 4, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 5 },
				runs: [],
			},
		});
		expect(getUsage).not.toHaveBeenCalled();
		expect(report.usage).toEqual({
			totalUsage: { inputTokens: 4, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 5 },
		});
	});

	it("bounds, sanitizes, and scrubs all remote display strings", () => {
		const hostile = `prefix\u0085\u2028'secret-key-${"x".repeat(500)}`;
		const report = formatCursorCloudRunReport(
			{
				agentId: `bc-${hostile}`,
				runId: hostile,
				branches: [{ repoUrl: hostile, branch: hostile, prUrl: hostile }],
				artifacts: [{ path: hostile, sizeBytes: 1, updatedAt: hostile }],
			},
			{ apiKey: "secret-key" },
		);

		expect(report).not.toContain("secret-key");
		expect(report.split("\n").every((line) => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(line))).toBe(true);
		expect(report).toContain("[redacted]");
		expect(report).toContain("prefix '[redacted]");
		for (const line of report.trimEnd().split("\n")) {
			expect(line.length).toBeLessThan(600);
		}
	});
});

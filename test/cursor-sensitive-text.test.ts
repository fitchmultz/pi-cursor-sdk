import { describe, expect, it } from "vitest";
import { scrubPiToolDisplay, scrubSensitiveText } from "../src/cursor-sensitive-text.js";

describe("cursor-sensitive-text", () => {
	it.each([
		[
			"MCP connect failed: http://127.0.0.1:54321/cursor-pi-tool-bridge/secret-endpoint-token-abc123/mcp",
			"MCP connect failed: [redacted-bridge-endpoint]",
		],
		[
			"route not found: /cursor-pi-tool-bridge/secret-endpoint-token-path/mcp",
			"route not found: [redacted-bridge-endpoint]",
		],
		[
			"fetch failed for 127.0.0.1:8080/cursor-pi-tool-bridge/secret-endpoint-token-host/mcp",
			"fetch failed for [redacted-bridge-endpoint]",
		],
	])("redacts bridge endpoint references in %s", (input, expected) => {
		expect(scrubSensitiveText(input)).toBe(expected);
	});

	it("redacts a literal API key, a bearer token, and a field-style secret", () => {
		const apiKey = "super-secret-cursor-key-12345";
		expect(scrubSensitiveText(`${apiKey} Bearer separate-bearer12345 api_key=separate-field12345`, apiKey)).toBe(
			"[redacted] Bearer [redacted] api_key=[redacted]",
		);
	});

	it("scrubs bridge endpoint material from nested pi tool display values", () => {
		const endpointToken = "secret-endpoint-token-display";
		const display = scrubPiToolDisplay({
			toolName: "bridge",
			isError: false,
			args: { endpoint: `/cursor-pi-tool-bridge/${endpointToken}/mcp` },
			result: {
				content: [{ type: "text", text: `failed at http://127.0.0.1:9999/cursor-pi-tool-bridge/${endpointToken}/mcp` }],
			},
		});

		expect(display).toEqual({
			toolName: "bridge",
			isError: false,
			args: { endpoint: "[redacted-bridge-endpoint]" },
			result: { content: [{ type: "text", text: "failed at [redacted-bridge-endpoint]" }] },
		});
	});
});

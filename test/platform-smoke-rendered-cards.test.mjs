import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { renderAll } from "../scripts/platform-smoke/render-ansi.mjs";
import { collectVisualEvidence } from "../scripts/platform-smoke/visual-evidence.mjs";
import { assertRequiredCards } from "../scripts/platform-smoke/card-detect.mjs";
import { getScenario } from "../scripts/platform-smoke/scenarios.mjs";

/**
 * @param {string} raw
 * @returns {Array<{ id: string, startLine: number }>}
 */
function parseCardInventory(raw) {
	/** @type {unknown} */
	const parsed = JSON.parse(raw);
	if (!Array.isArray(parsed)) {
		throw new Error("Expected card inventory array");
	}
	return parsed.map((/** @type {unknown} */ entry) => {
		if (
			typeof entry !== "object" ||
			entry === null ||
			!("id" in entry) ||
			typeof entry.id !== "string" ||
			!("startLine" in entry) ||
			typeof entry.startLine !== "number"
		) {
			throw new Error("Invalid card inventory entry");
		}
		return { id: entry.id, startLine: entry.startLine };
	});
}

// Host renderer contract: run with node --test; requires Chromium checked by platform doctor.
await test("rendered xterm cards survive ANSI redraw and reject prompt-only or missing-render evidence", async () => {
	const root = mkdtempSync(join(tmpdir(), "platform-rendered-cards-"));
	const scenario = getScenario("cursor-bridge-visual-matrix");
	const spec = scenario?.visualEvidence?.find((item) => item["id"] === "bridge-shell-success");
	if (!spec) {
		throw new Error("Expected bridge-shell-success visual evidence spec");
	}
	const prompt = "1. call pi__bash with command: node -e \"console.log('bridge visual smoke')\"\r\n";
	try {
		const ansi =
			prompt +
			"\x1b[36m" +
			"rendered padding\r\n".repeat(25) +
			"footer and spinner\r\x1b[2Kbridge visual smoke\x1b[0m\r\n";
		assert(
			!stripVTControlCharacters(ansi)
				.split("\n")
				.some((line) => /^\s*bridge visual smoke\s*$/.test(line)),
		);
		const ansiPath = join(root, "terminal.ansi");
		writeFileSync(ansiPath, ansi);
		const rendered = await renderAll(ansiPath, root);
		const collect = () =>
			collectVisualEvidence({
				htmlPath: rendered.htmlPath,
				pngPath: rendered.fullPNGPath,
				outDir: root,
				specs: [spec],
			});
		const evidence = await collect();
		assert.equal(evidence.ok, true);
		assert.equal(evidence.items[0]?.line, "bridge visual smoke");
		assert.equal(
			evidence.cards.some((card) => card.id === "bridge-shell-success"),
			true,
			"legacy inventory must include the standalone rendered output after redraw",
		);
		const inventory = parseCardInventory(readFileSync(join(root, "cards/cards.json"), "utf8"));
		assert(assertRequiredCards(root, inventory, ["bridge-shell-success"]).every((check) => check.ok));
		assert(readFileSync(join(root, "cards/index.html"), "utf8").includes("bridge-shell-success"));
		const bridgeCard = inventory.find((card) => card.id === "bridge-shell-success");
		const firstItem = evidence.items.at(0);
		assert.ok(firstItem !== undefined);
		assert.equal(bridgeCard?.startLine, firstItem.lineIndex);

		writeFileSync(ansiPath, prompt);
		await renderAll(ansiPath, root);
		const promptOnly = await collect();
		assert.equal(promptOnly.items[0]?.ok, false);
		assert.equal(promptOnly.cards.length, 0);
		assert(assertRequiredCards(root, promptOnly.cards, ["bridge-shell-success"]).every((check) => !check.ok));

		// A ready HTML fallback with matching text is not a rendered xterm buffer.
		writeFileSync(
			rendered.htmlPath,
			'<body data-render-ready="true"><div id="terminal">bridge visual smoke</div></body>',
		);
		const missingRender = await collect();
		assert.equal(missingRender.ok, false);
		assert.equal(missingRender.cards.length, 0);
		assert.deepEqual(JSON.parse(readFileSync(join(root, "cards/cards.json"), "utf8")), []);
		assert(assertRequiredCards(root, missingRender.cards, ["bridge-shell-success"]).every((check) => !check.ok));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renderAll, renderHTML } from "../scripts/platform-smoke/render-ansi.mjs";
import { getScenario } from "../scripts/platform-smoke/scenarios.mjs";
import { collectVisualEvidence } from "../scripts/platform-smoke/visual-evidence.mjs";

// Host renderer contract: run with node --test and the Chromium used by platform smoke.
const cardId = "bridge-shell-success";
const output = "bridge visual smoke";
const prompt = `1. call pi__bash with command: node -e "console.log('${output}')"\r\n`;
const spec = getScenario("cursor-bridge-visual-matrix")?.visualEvidence?.find((item) => item["id"] === cardId);
assert.ok(spec, `Missing visual evidence spec: ${cardId}`);

/** @param {import("node:test").TestContext} t */
function captureFixture(t) {
	const outDir = mkdtempSync(join(tmpdir(), "platform-rendered-cards-"));
	t.after(() => rmSync(outDir, { recursive: true, force: true }));
	return {
		outDir,
		ansiPath: join(outDir, "terminal.ansi"),
		htmlPath: join(outDir, "terminal.html"),
		pngPath: join(outDir, "terminal.full.png"),
		inventory: () => {
			/** @type {unknown} */
			const cards = JSON.parse(readFileSync(join(outDir, "cards", "cards.json"), "utf8"));
			return cards;
		},
	};
}

await test("renders a redrawn xterm line and publishes its card artifacts", async (t) => {
	const { outDir, ansiPath, inventory } = captureFixture(t);
	// The output is a standalone line only after xterm clears and redraws the spinner.
	writeFileSync(
		ansiPath,
		prompt + "\x1b[36m" + "rendered padding\r\n".repeat(25) + `footer and spinner\r\x1b[2K${output}\x1b[0m\r\n`,
	);
	const { htmlPath, fullPNGPath: pngPath } = await renderAll(ansiPath, outDir);
	const evidence = await collectVisualEvidence({ htmlPath, pngPath, outDir, specs: [spec] });
	assert.equal(evidence.ok, true, JSON.stringify(evidence.checks.filter((check) => !check.ok)));
	const [item] = evidence.items;
	assert.ok(item?.lineIndex !== undefined);
	assert.equal(item.line, output);
	assert.partialDeepStrictEqual(inventory(), [{ id: cardId, startLine: item.lineIndex }]);
	assert.ok(readFileSync(join(outDir, "cards", "index.html"), "utf8").includes(cardId));
});

for (const { name, hasXterm } of [
	{ name: "rejects a command mentioned only in the prompt", hasXterm: true },
	{ name: "rejects matching text in ready HTML without an xterm buffer", hasXterm: false },
]) {
	await test(name, async (t) => {
		const { outDir, ansiPath, htmlPath, pngPath, inventory } = captureFixture(t);
		if (hasXterm) {
			writeFileSync(ansiPath, prompt);
			await renderHTML(ansiPath, htmlPath);
		} else {
			writeFileSync(htmlPath, `<body data-render-ready="true"><div id="terminal">${output}</div></body>`);
		}
		const evidence = await collectVisualEvidence({ htmlPath, pngPath, outDir, specs: [spec] });
		assert.equal(evidence.checks.find((check) => check.id === "visual-xterm-buffer")?.ok, hasXterm);
		assert.equal(evidence.items[0]?.ok, false);
		assert.deepEqual(inventory(), []);
	});
}

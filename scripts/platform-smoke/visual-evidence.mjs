/// <reference lib="dom" />
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { matchesWrappedLineAt } from "./wrapped-line-match.mjs";
import { detectCards, writeCardArtifacts } from "./card-detect.mjs";

/** @typedef {Window & {__piVisualSmokeTerminal?:import("@xterm/xterm").Terminal}} TerminalWindow */
/** @typedef {Record<string,unknown>} Spec */
/** @typedef {{id:string,ok:boolean,error?:string|undefined,value?:unknown,lineIndex?:number|undefined,line?:string|undefined,screenshot?:string|undefined,pattern?:unknown}} VisualCheck */
/** @param {string} path */
function pngSize(path) {
	try {
		const buffer = readFileSync(path);
		if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") {
			return;
		}
		return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), bytes: buffer.length };
	} catch {
		return;
	}
}

/** @param {string} id */
function safeFileName(id) {
	return id.replace(/[^A-Za-z0-9_.-]+/g, "-");
}

/**
 * @param {Spec} spec
 * @param {string} [key]
 */
function makeRegex(spec, key = "pattern") {
	const pattern = spec[key];
	if (!(pattern instanceof RegExp) && (typeof pattern !== "string" || pattern.length === 0)) {
		return;
	}
	try {
		return new RegExp(pattern, typeof spec["flags"] === "string" ? spec["flags"] : "i");
	} catch {
		return;
	}
}

/**
 * @param {string[]} lines
 * @param {Spec[]} [specs]
 */
export function findVisualEvidenceItems(lines, specs = []) {
	return specs.map((spec) => {
		const { id } = spec;
		const regex = makeRegex(spec);
		const wrappedRegex = makeRegex(spec, "wrappedPattern");
		if (!regex) {
			return { id, ok: false, error: `invalid regex: ${String(spec["pattern"])}` };
		}
		const lineIndex = lines.findIndex((_line, index) => matchesWrappedLineAt(lines, index, regex, wrappedRegex));
		if (lineIndex === -1) {
			return { id, ok: false, pattern: spec["pattern"] };
		}
		return { id, ok: true, pattern: spec["pattern"], lineIndex, line: lines[lineIndex] };
	});
}

function terminalStyleSnapshot() {
	/** @param {Element|null} element
	 * @returns {unknown}
	 */
	function rect(element) {
		return element ? element.getBoundingClientRect().toJSON() : null;
	}
	const terminal = document.querySelector("#terminal");
	const screen = document.querySelector(".xterm-screen");
	const rows = Array.from(document.querySelectorAll(".xterm-rows > div"));
	const spans = Array.from(document.querySelectorAll(".xterm-rows span"));
	const terminalStyle = terminal ? getComputedStyle(terminal) : undefined;
	const screenStyle = screen ? getComputedStyle(screen) : undefined;
	const colors = new Set(spans.map((span) => getComputedStyle(span).color));
	const backgrounds = new Set(spans.map((span) => getComputedStyle(span).backgroundColor));
	/** @type {TerminalWindow} */
	const browserWindow = window;
	const term = browserWindow.__piVisualSmokeTerminal;
	return {
		terminalPresent: Boolean(terminal),
		terminalRect: rect(terminal),
		screenRect: rect(screen),
		rowCount: rows.length,
		spanCount: spans.length,
		colorCount: colors.size,
		backgroundCount: backgrounds.size,
		terminalBackground: terminalStyle?.backgroundColor,
		terminalBorderColor: terminalStyle?.borderColor,
		terminalBorderRadius: terminalStyle?.borderRadius,
		screenBackground: screenStyle?.backgroundColor,
		bufferLength: term?.buffer.active.length ?? 0,
	};
}
/**
 * @param {ReturnType<typeof terminalStyleSnapshot>|null} style
 * @param {ReturnType<typeof pngSize>} png
 * @returns {VisualCheck[]}
 */
function styleChecks(style, png) {
	const { bufferLength = 0, rowCount = 0, spanCount = 0 } = style ?? {};
	return [
		{
			id: "visual-png-size",
			ok: Boolean(png && png.width >= 800 && png.height >= 500 && png.bytes > 10_000),
			value: png,
		},
		{ id: "visual-terminal-present", ok: style?.terminalPresent === true },
		{ id: "visual-xterm-buffer", ok: bufferLength >= 10, value: bufferLength },
		{ id: "visual-xterm-rows", ok: rowCount >= 20, value: rowCount },
		{ id: "visual-xterm-styled-spans", ok: spanCount >= 10, value: spanCount },
		{
			id: "visual-terminal-theme",
			ok:
				style?.terminalBackground === "rgb(11, 15, 20)" &&
				style.terminalBorderColor !== "rgba(0, 0, 0, 0)" &&
				style.terminalBorderRadius !== "0px",
			value: style,
		},
	];
}
/** @param {{htmlPath:string,pngPath:string,outDir:string,specs?:Spec[]}} options */
export async function collectVisualEvidence({ htmlPath, pngPath, outDir, specs = [] }) {
	mkdirSync(outDir, { recursive: true });
	/** @type {ReturnType<typeof detectCards>} */
	let cards = [];
	/** @type {{ok:boolean,htmlPath:string,pngPath:string,png:ReturnType<typeof pngSize>,style:ReturnType<typeof terminalStyleSnapshot>|null,items:Array<Omit<VisualCheck,"id">&{id:unknown}>,checks:VisualCheck[],writtenAt:string}} */
	const evidence = {
		ok: false,
		htmlPath,
		pngPath,
		png: pngSize(pngPath),
		style: null,
		items: [],
		checks: [],
		writtenAt: new Date().toISOString(),
	};

	if (!existsSync(htmlPath)) {
		evidence.checks.push({ id: "visual-html-present", ok: false, error: "terminal.html missing" });
		writeCardArtifacts(outDir, cards);
		writeFileSync(resolve(outDir, "visual-evidence.json"), JSON.stringify(evidence, null, 2));
		return { ...evidence, cards };
	}

	/** @type {import("playwright").Browser|undefined} */
	let browser;
	try {
		const { chromium } = await import("playwright");
		browser = await chromium.launch();
		const page = await browser.newPage({ viewport: { width: 1_400, height: 1_000 }, deviceScaleFactor: 1 });
		await page.goto(pathToFileURL(htmlPath).href);
		await page.waitForSelector('body[data-render-ready="true"]', { timeout: 30_000 });
		evidence.style = await page.evaluate(terminalStyleSnapshot);

		const lines = await page.evaluate(() => {
			/** @type {TerminalWindow} */
			const browserWindow = window;
			const term = browserWindow.__piVisualSmokeTerminal;
			const buffer = term?.buffer.active;
			if (!buffer) {
				return [];
			}
			/** @type {string[]} */
			const out = [];
			for (let index = 0; index < buffer.length; index++) {
				out.push(buffer.getLine(index)?.translateToString(true) ?? "");
			}
			return out;
		});
		cards = detectCards(lines);

		for (const item of findVisualEvidenceItems(lines, specs)) {
			if (item.lineIndex !== undefined) {
				const screenshot = `cards/${safeFileName(String(item.id))}.png`;
				await page.evaluate((targetLine) => {
					/** @type {TerminalWindow} */
					const browserWindow = window;
					browserWindow.__piVisualSmokeTerminal?.scrollToLine(Math.max(0, targetLine - 4));
				}, item.lineIndex);
				await page.waitForTimeout(100);
				await page.locator("#terminal").screenshot({ path: resolve(outDir, screenshot) });
				evidence.items.push({ ...item, screenshot });
			} else {
				evidence.items.push(item);
			}
		}
	} catch (error) {
		evidence.checks.push({
			id: "visual-playwright",
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		});
	} finally {
		if (browser) {
			await browser.close();
		}
	}

	evidence.checks.push(...styleChecks(evidence.style, evidence.png));
	for (const item of evidence.items) {
		evidence.checks.push({
			id: `visual-evidence-${String(item.id)}`,
			ok: item.ok,
			line: item.line,
			screenshot: item.screenshot,
			pattern: item.pattern,
			error: item.error,
		});
	}
	evidence.ok = evidence.checks.every((check) => check.ok);
	writeCardArtifacts(outDir, cards);
	writeFileSync(resolve(outDir, "visual-evidence.json"), JSON.stringify(evidence, null, 2));
	return { ...evidence, cards };
}

if (process.env["TSC_STUB_FAIL"] === "1") {
	console.error("stub-tsc: induced failure");
	process.exit(1);
}

const fs = require("node:fs");
const path = require("node:path");
const outDir = process.argv[process.argv.indexOf("--outDir") + 1];
if (outDir === undefined || outDir === "") {
	throw new Error("Missing --outDir argument");
}
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "index.js"), "export const built = true;\n");

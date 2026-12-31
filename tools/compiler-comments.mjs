import { definePlugin } from "@oxlint/plugins";

const negativeTest = /\.(?:test|spec)-d\.[cm]?tsx?$/u;
// TS uses an ASCII boundary after nocheck (Unicode folding would turn K into k).
const pragma =
	/(?:^|[\r\n\u2028\u2029])[^\S\r\n\u2028\u2029]*[/*]*[^\S\r\n\u2028\u2029]*@ts-(?:nocheck(?![a-z-])|ignore)/i;
const expectation = /(?:^|[\r\n\u2028\u2029])[^\S\r\n\u2028\u2029]*[/*]*[^\S\r\n\u2028\u2029]*@ts-expect-error/iu;

/** @param {import("@oxlint/plugins").Context} context */
function checkCompilerComments(context) {
	// Use the parser's comments, not raw file text: tests contain literal directives.
	// The native rule owns description length for dedicated negative tests. Retain
	// our wider ban in JS, JSDoc, and case, triple-slash, or whitespace variants.
	const isNegativeTest = negativeTest.test(context.filename);
	for (const comment of context.sourceCode.getAllComments()) {
		if (pragma.test(comment.value)) {
			context.report({ node: comment, message: "TypeScript ignore and nocheck comments are prohibited." });
		}
		const prefix = expectation.exec(comment.value)?.[0];
		if (prefix !== undefined && (!isNegativeTest || /[\r\u2028\u2029\ufeff]/u.test(prefix))) {
			context.report({ node: comment, message: "Use a described expect-error only in a negative type test." });
		}
		if (/\beslint-disable\b/iu.test(comment.value)) {
			context.report({ node: comment, message: "Legacy ESLint disables are prohibited." });
		}
	}
}

/** @param {import("@oxlint/plugins").Context} context */
function checkDisables(context) {
	for (const directive of context.sourceCode.getDisableDirectives().directives) {
		if (!/^\s*oxlint-/u.test(directive.node.value)) {
			continue;
		}
		const rules = directive.value.split(/[,\s]+/u).filter(Boolean);
		if (rules.length === 0 || rules.some((rule) => /(?:^|\/)ban-ts-comment$/u.test(rule))) {
			// A normal diagnostic here could be suppressed by the directive itself.
			throw new Error(`Disabling ${context.id} is prohibited in ${context.filename}.`);
		}
		if (
			directive.type !== "disable-next-line" ||
			directive.justification.length === 0 ||
			!directive.node.value.includes(" -- ")
		) {
			context.report({
				node: directive.node,
				message: "Use oxlint-disable-next-line with named rules and a -- reason.",
			});
		}
	}
}

export default definePlugin({
	meta: { name: "compiler-comments" },
	rules: {
		"ban-ts-comment": {
			meta: { type: "problem", docs: { description: "Reject compiler comments and disables missed by native rules." } },
			create(context) {
				return {
					Program() {
						checkDisables(context);
						checkCompilerComments(context);
					},
				};
			},
		},
	},
});
